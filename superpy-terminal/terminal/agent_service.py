"""On-demand, display-only MCP transport shared by the windows of one desktop."""

import http.client
import json
import os
import secrets
import shlex
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from multiprocessing.shared_memory import SharedMemory
from pathlib import Path
from threading import BoundedSemaphore, Lock, Thread
from time import monotonic, time

from . import __version__, agent_client, data_check, indicators
from .agent import MAX_INPUT, VERSIONS, DisplayMCP
from .library import Conflict, strict_json, validate_definition
from .loopback import finish_denied_post
from .workspace import KINDS, PANEL_RECIPES


class WindowPanels:
    """One target, one pending request or receipt, and at most one short-lived grant."""

    def __init__(self, store, profile, slot, retired, *, observer=None, activate=None, alert_status=None,
                 group_symbols=None):
        self.store, self.profile, self.retired = store, profile, retired
        self.slot, self.window_id = slot, secrets.token_hex(4)
        self.lock = Lock()
        self.latest = self.grant = None
        self.observer, self.checks = observer, {}
        self.group_symbols = group_symbols
        self.activate, self.alert_status = activate, alert_status
        self.grant_for = None
        self.indicator_checks = {}
        self.indicator_change = self.indicator_request = self.indicator_after = None

    def capabilities(self, alerts):
        return dict(id=self.window_id, slot=self.slot, version=__version__, contract=1,
                    panelOpen=True, threeLineBreak=True, chartRecipes=1, heatmap=True,
                    dataCheck=bool(self.observer), steamerAlerts=alerts, indicatorEditing=1,
                    directAlerts=bool(alerts and self.activate), separateReplayConsent=True)

    def check_data(self, args, *, alerts=True):
        with self.lock:
            state = self._current(args["revision"], layout=False)
            if "target" in args:
                if args["scope"] != "symbol":
                    raise ValueError("指定圖表時請使用 symbol 範圍")
                _, state = self._chart_state(state, args["target"])
            result = data_check.inspect(state, args, self.observer)
            result["windowId"] = self.window_id
            if args["scope"] == "alerts" and not alerts:
                return dict(result, status="unsupported", reasons=["本窗沒有載入 Steamer 標準卡。"])
            if result["status"] == "ready":
                now = monotonic()
                self.checks = {k: v for k, v in self.checks.items() if now < v[0]}
                if len(self.checks) >= 32:
                    del self.checks[next(iter(self.checks))]
                key = secrets.token_hex(12)
                self.checks[key] = (now + 300, args)
                result["checkId"] = key
            return result

    def _require_data(self, state, needs, check_id):
        checked = self.checks.get(check_id) if type(check_id) is str else None
        if not checked or monotonic() >= checked[0]:
            raise Conflict("請先用 check_data_requirements 核對 SuperPy 與本窗資料，再帶入有效的 checkId。")
        request = checked[1]
        if ("target" in request or request["revision"] != state["revision"] or request["scope"] != needs["scope"] or
                request.get("interval", 1) != needs.get("interval", 1) or
                set(request["fields"]) != set(needs["fields"]) or
                sorted(request.get("symbols", [])) != needs.get("symbols", [])):
            raise Conflict("資料檢查與本窗版本、來源範圍、商品、週期或需求欄位不符。請重新核對。")
        actual = dict(request, minBars=max(request.get("minBars", 1), needs.get("minBars", 1)))
        report = data_check.inspect(state, actual, self.observer)
        if report["status"] != "ready":
            raise Conflict(" ".join(report["reasons"]) + " 請重新檢查。")

    def prepare_panel(self, spec, check_id, preview):
        with self.lock:
            state = self.store.read(self.profile)
            needs = data_check.panel_needs(spec)
            if not preview:
                self._require_data(state, needs, check_id)
            return data_check.inspect(state, dict(needs, source=state["source"]), self.observer)

    def check_layout(self, plan):
        """Check new recipe tiles in the proposed layout, not a different focus or watchlist."""
        def key(tile):
            return tile["kind"], tile.get("symbol"), tile.get("group")

        previous = [key(p) for p in plan["before"]["panels"]]
        groups = self.group_symbols() if self.group_symbols else {}
        reports = []
        state = None
        after = plan["after"]
        for tile in after["panels"]:
            kind, pin, group = key(tile)
            recipe = KINDS.get(kind, {}).get("recipe")
            if not recipe:
                continue
            if key(tile) in previous:
                previous.remove(key(tile))  # moving/resizing existing tiles needs no new data
                continue
            if state is None:
                state = self._current(plan["revision"], layout=False)
            target = groups.get(group) if group else pin or after["symbol"]
            if not target:
                raise Conflict("目前無法確認連動群組的商品，請回原視窗核對。")
            needs = data_check.panel_needs(PANEL_RECIPES[recipe])
            result = data_check.inspect(dict(state, current=dict(after, symbol=target)),
                                        dict(needs, source=state["source"]), self.observer)
            reports.append(dict(result, kind=kind))
        return reports

    def indicator_targets(self, state):
        targets = self.store.charts(state["current"])
        groups = self.group_symbols() if self.group_symbols else {}
        for info in targets.values():
            info["symbol"] = (groups.get(info["group"]) if info.get("group") else
                              info.get("symbol", state["current"]["symbol"]))
        return targets

    def _chart_state(self, state, target):
        if type(target) is not str:
            raise ValueError("請指定 indicatorTargets 中的圖表")
        info = self.indicator_targets(state).get(target)
        if not info or not info.get("symbol"):
            raise Conflict("找不到這張 K 線圖或無法確認連動商品，請重新核對視窗。")
        return info, dict(state, current=dict(state["current"], symbol=info["symbol"]))

    def indicator_receipt(self, state):
        with self.lock:
            return self._indicator_receipt(state)

    def _indicator_receipt(self, state):
        item = self.indicator_change
        if not item:
            return None
        if (state["pending"] or {}).get("id") == item["id"]:
            return dict(item, status="pending")
        if state["revision"] != item["revision"] or state["current"] != self.indicator_after:
            return None
        info = self.indicator_targets(state).get(item["target"])
        if not info or info["symbol"] != item["symbol"]:
            return dict(item, status="applied", displayed=None)
        return dict(item, status="applied")

    def change_indicators(self, args, *, preview):
        """Validate, preview and edit one chart. No layout, library or signal grant is interchangeable."""
        key, revision = args["target"], args["revision"]
        with self.lock:
            if args["profile"] != self.profile or type(revision) is not int or type(key) is not str:
                raise ValueError("請核對本窗、版面版本與指定圖表")
            request = {k: args[k] for k in ("profile", "revision", "source", "target", "edits")}
            if not preview and request == self.indicator_request:
                state = self.store.read(self.profile)
                receipt = self._indicator_receipt(state)
                if receipt:
                    return receipt
            state = self._current(revision)
            info, scoped = self._chart_state(state, key)
            items = indicators.edited(info["items"], args["edits"])
            changes = self.store.chart_edit(state["current"], key, items)
            draft = self.store.propose(self.profile, revision, changes, preview=True)
            next_info = self.store.charts(draft["after"], render=True)[key]
            after = next_info["items"]
            if after == info["items"]:
                raise ValueError("指標沒有變更")
            # Removing, hiding or rearranging an existing plot needs no additional quote data.
            old = {x["id"]: x for x in info["items"]}
            needs_bars = any(x["visible"] and x != old.get(x["id"]) for x in after)
            need = dict(source=args["source"], scope="symbol", fields=["ohlcv"], interval=info["interval"],
                        minBars=data_check.warmup(next_info["recipe"]))
            if needs_bars or args["source"] != state["source"]:
                check = data_check.inspect(scoped, need, self.observer)
            else:
                check = dict(status="ready", note="未新增行情需求。", source=state["source"])
            now = monotonic()
            self.indicator_checks = {k: v for k, v in self.indicator_checks.items() if now < v[0]}
            if preview:
                result = dict(target=key, revision=revision, symbol=info["symbol"], before=info["items"],
                              after=after, requirements=need, dataCheck=check, view=draft["after"]["view"])
                if check["status"] == "ready":
                    if len(self.indicator_checks) >= 32:
                        del self.indicator_checks[next(iter(self.indicator_checks))]
                    token = secrets.token_hex(12)
                    self.indicator_checks[token] = (now + 300, request, info["symbol"])
                    result["checkId"] = token
                return result
            ticket = args.get("checkId")
            checked = self.indicator_checks.get(ticket) if type(ticket) is str else None
            if not checked or checked[1:] != (request, info["symbol"]):
                raise Conflict("預覽已失效或圖表、商品、操作不同，請重新 preview_indicators。")
            if check["status"] != "ready":
                raise Conflict(" ".join(check["reasons"]) + " 請先確認資料。")
            if "grant" in args:
                if (not self.grant or self.grant_for != "grantIndicators" or type(args["grant"]) is not str
                        or self.grant[:2] != (args["grant"], revision) or now >= self.grant[2]):
                    raise Conflict("本次指標授權無效或已到期，請核對目前設定。")
                self.store.edit(self.profile, dict(op="edit", revision=revision, changes=changes), direct=True)
                self.grant = None
                identifier = secrets.token_hex(12)
            else:
                identifier = self.store.propose(self.profile, revision, changes)["id"]
            self.indicator_change = dict(id=identifier, target=key, revision=revision + 1, symbol=info["symbol"],
                                         interval=info["interval"], displayed=None)
            self.indicator_after = draft["after"]
            self.indicator_request = request
            self.indicator_checks.clear()
            return dict(self.indicator_change, status="applied" if "grant" in args else "pending")

    def _display_indicators(self, obj):
        state = self.store.read(self.profile)
        change = self._indicator_receipt(state)
        if (not change or change["status"] != "applied" or
                set(obj) != {"op", "id", "revision", "symbol", "target", "interval", "chartReady"} or
                type(obj["chartReady"]) is not bool or type(obj["revision"]) is not int or
                type(obj["interval"]) is not int or
                any(obj[k] != change[k] for k in ("id", "revision", "symbol", "target", "interval")) or
                self._chart_state(state, change["target"])[0]["symbol"] != obj["symbol"]):
            raise Conflict("圖表或顯示版本不符")
        self.indicator_change["displayed"] = dict(reportedAt=int(time() * 1000),
                                                  **{k: obj[k] for k in ("target", "revision", "symbol",
                                                                         "interval", "chartReady")})
        return {}

    def propose_alerts(self, alerts, args):
        """One grant is good for one operation type. A retry only returns the existing receipt."""
        with self.lock:
            # A version by itself is an optimistic concurrency guard, never consent.
            guard_only = "revision" in args and "grant" not in args
            state = self._current(args["revision"], layout=False) if guard_only else self.store.read(self.profile)
            watch = state["current"]["watchlist"]
            cards = alerts.prepare(args["cards"], watch, preview=True)["cards"]
            last = alerts.read()
            repeat = args.get("repeatAfter")
            if (last and cards == last["cards"] and last["status"] in ("accepted", "unknown", "applying")
                    and (repeat is None or repeat == last.get("repeatAfter"))):
                return last
            direct = None
            if "grant" in args:
                rev = args.get("revision")
                if (self.retired.is_set() or not self.activate or not self.grant or self.grant_for != "grantAlerts"
                        or type(rev) is not int or rev != state["revision"] or type(args["grant"]) is not str
                        or self.grant[:2] != (args["grant"], rev) or monotonic() >= self.grant[2]):
                    raise Conflict("本次監控授權無效或已到期。請核對結果，或不帶 grant 送回原窗確認。")
                if last and last["status"] in ("pending", "applying"):
                    raise Conflict("請先處理本窗監控提案。")
                direct = self.retired, self.activate
            if direct or guard_only or "checkId" in args or any(c["card"] == "TW-C23" for c in cards):
                self._require_data(state, data_check.alert_needs(cards), args.get("checkId"))
            if direct:
                self.grant = None
            return alerts.prepare(cards, watch, preview=False, repeat_after=repeat, direct=direct)

    def can_revoke(self):
        with self.lock:
            return bool(self.grant and monotonic() < self.grant[2])

    def receipt(self, revision=None):
        with self.lock:
            item = self.latest
            if item and item.get("displayed") and item["displayed"]["revision"] != revision:
                return dict(item, displayed=None)
            return item

    def _current(self, revision, *, layout=True):
        if self.retired.is_set():
            raise Conflict("視窗已關閉")
        state = self.store.read(self.profile)
        if type(revision) is not int or revision != state["revision"]:
            raise Conflict("版面已變更，請先核對目前視窗與版本。")
        if layout and state["pending"]:
            raise Conflict("已有待審版面，請先在工作台處理。")
        return state

    def _apply(self, draft):
        result = self.store.create_and_open(self.profile, draft["revision"], draft["definition"])
        self.grant = None
        self.latest = dict(draft, **result, status="applied", displayed=None)
        return self.latest

    def propose(self, args):
        if args["profile"] != self.profile or type(args["definition"]) is not dict:
            raise ValueError("請核對目標工作區及面板規格")
        spec = validate_definition(args["definition"])
        revision = args["revision"]
        if type(revision) is not int or revision < 0:
            raise ValueError("請指定工作區版本")
        with self.lock:
            old = self.latest
            if (old and old["status"] in ("pending", "applied") and
                    old["definition"] == spec and old["revision"] == revision):
                # A receipt describes the original operation. The latest display
                # acknowledgement is valid only for the current workspace revision.
                return dict(old, displayed=None) if old.get("displayed") else old
            if old and old["status"] == "pending":
                raise Conflict("本窗已有待開啟面板，請先檢視或捨棄。")
            state = self._current(revision)
            if self.observer or "checkId" in args or any(b["type"] in ("chart", "heatmap") for b in spec["blocks"]):
                self._require_data(state, data_check.panel_needs(spec), args.get("checkId"))
            plan = self.store.library.propose({"definition": spec}, preview=True)
            draft = dict(plan, id=secrets.token_hex(12), revision=revision, status="pending")
            if "grant" in args:
                if (not self.grant or self.grant_for != "grantPanel" or type(args["grant"]) is not str or
                        self.grant[:2] != (args["grant"], revision) or monotonic() >= self.grant[2]):
                    raise Conflict("本次授權無效或已到期，請核對結果，或不帶 grant 送本窗預覽。")
                return self._apply(draft)
            self.latest = draft
            return draft

    def ui(self, obj):
        """Called only by the authenticated workspace. Never exposed as MCP tools."""
        op = obj["op"]
        with self.lock:
            if self.retired.is_set():
                raise Conflict("視窗已關閉")
            if op == "displayIndicators":
                return self._display_indicators(obj)
            if op in ("grantPanel", "grantAlerts", "grantIndicators") and set(obj) == {"op", "revision"}:
                if op == "grantAlerts" and not self.activate:
                    raise Conflict("本窗未提供直接啟用訊號")
                if op == "grantPanel" and self.latest and self.latest["status"] == "pending":
                    raise Conflict("請先處理本窗的面板提案。")
                self._current(obj["revision"], layout=op != "grantAlerts")
                self.grant_for = op
                self.grant = (secrets.token_urlsafe(24), obj["revision"], monotonic() + 300)
                return dict(grant=self.grant[0])
            if obj == {"op": "revokePanel"}:
                self.grant = None
                return {}
            item = self.latest
            if not item or item["id"] != obj.get("id"):
                raise Conflict("本窗提案已變更，請重新檢視。")
            if op == "displayPanel" and item["status"] == "applied":
                if (set(obj) != {"op", "id", "revision", "panelId", "version", "symbol", "chartReady"} or
                        type(obj["chartReady"]) not in (bool, type(None)) or
                        type(obj["version"]) is not int or type(obj["revision"]) is not int or
                        obj["panelId"] != item["panelId"] or obj["version"] != item["version"]):
                    raise Conflict("顯示版本不符")
                state = self.store.read(self.profile)
                current = state["current"]
                if (state["revision"] != obj["revision"] or current["view"] != "studio" or
                        obj["symbol"] != current["symbol"] or not any(
                            p.get("panelId") == item["panelId"] and p.get("version") == item["version"]
                            for p in current["panels"])):
                    raise Conflict("目前版面已變更")
                displayed = {k: obj[k] for k in ("panelId", "version", "revision", "symbol", "chartReady")}
                displayed["reportedAt"] = int(time() * 1000)
                self.latest = dict(item, displayed=displayed)
                return {}
            if (op not in ("acceptOpen", "discardOpen") or set(obj) != {"op", "id", "digest"} or
                    obj["digest"] != item["digest"] or item["status"] != "pending"):
                raise Conflict("提案失效或已處理，請重新檢視。")
            if op == "acceptOpen":
                if self.observer:
                    state = self._current(item["revision"])
                    needs = data_check.panel_needs(item["definition"])
                    current = data_check.inspect(state, dict(needs, source=state["source"]), self.observer)
                    if current["status"] != "ready":
                        raise Conflict("資料狀態已變更。請確認本窗資料再開啟。")
                return self._apply(item)
            self.grant = None
            self.latest = dict(item, status="discarded")
            return self.latest


class _Window:
    """A local client can find its own window's display credential while that window is open."""

    def __init__(self, port, store, profile, retired, alerts=None, panels=None):
        self.store, self.profile, self.retired = store, profile, retired
        self.alerts = alerts
        self.panels = panels
        self.last_seen = None
        self.last_read = None
        self.lock = Lock()
        self.closed = False
        self.sessions = {}
        self.secret = secrets.token_bytes(32)
        self.link = SharedMemory(
            name="sp_" + secrets.token_hex(16), create=True, size=agent_client.LINK.size
        )
        agent_client.LINK.pack_into(self.link.buf, 0, port, self.secret)

    def command(self):
        script = Path(agent_client.__file__).resolve()
        # The desktop runs pythonw.exe. A shell Agent needs the console sibling
        # in that very same environment in order to read JSON from stdout.
        python = Path(sys.executable)
        if python.name.lower() == "pythonw.exe":
            python = python.with_name("python.exe")
        if not script.is_file() or not python.is_file():
            raise FileNotFoundError
        parts = [str(python), "-I", "-B", str(script), self.link.name]
        if os.name == "nt":
            # PowerShell literal arguments, including project paths with spaces or apostrophes.
            return "& " + " ".join("'" + p.replace("'", "''") + "'" for p in parts)
        return shlex.join(parts)

    def status(self):
        with self.lock:
            if self.closed or self.retired.is_set():
                raise ConnectionError
            live = any(p.ready and not p.probe and monotonic() - p.seen < 45
                       for p in self.sessions.values())
            return dict(connected=live, lastSeen=self.last_seen, lastRead=self.last_read)

    def close(self):
        with self.lock:
            self.closed = True
            self.sessions.clear()
            self.link.buf[:agent_client.LINK.size] = bytes(agent_client.LINK.size)
            self.link.unlink()
            self.link.close()

    def dispatch(self, session, version, msg):
        with self.lock:
            if self.closed or self.retired.is_set():
                return 404, None, None
            if msg is None:  # DELETE
                removed = self.sessions.pop(session, None)
                return (204 if removed else 404), None, None
            if msg.get("method") == "initialize" and not session:
                peer = DisplayMCP(self.store, profile=self.profile, alerts=self.alerts, panels=self.panels)
                reply = peer.handle(msg)
                if not reply or "result" not in reply:
                    return 400, reply, None
                info = msg.get("params", {}).get("clientInfo")
                peer.probe = isinstance(info, dict) and info.get("name") == "super-powers-probe"
                peer.seen = monotonic()
                if len(self.sessions) >= 32:
                    self.sessions.pop(next(iter(self.sessions)))
                session = secrets.token_urlsafe(24)
                self.sessions[session] = peer
                return 200, reply, session
            if not session:
                return 400, None, None
            peer = self.sessions.get(session)
            if not peer:
                return 404, None, None
            if version and version != peer.version:
                return 400, None, None
            reply = peer.handle(msg)
            if peer.ready and not peer.probe:
                peer.seen = monotonic()
                self.last_seen = int(time() * 1000)
                if (msg["method"] == "tools/call" and reply and "result" in reply
                        and not reply["result"]["isError"] and msg["params"]["name"] == "read_workspace"):
                    self.last_read = self.last_seen
            return (202 if reply is None else 200), reply, None


class _Handler(BaseHTTPRequestHandler):
    """Streamable HTTP with JSON responses and no server-initiated SSE."""

    timeout = 3

    def log_message(self, *args):
        pass

    def _reply(self, status, obj=None, session=None):
        data = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode() if obj else b""
        self.send_response(status)
        self.send_header("Cache-Control", "no-store")
        if data:
            self.send_header("Content-Type", "application/json")
        if status != 204:
            self.send_header("Content-Length", str(len(data)))
        if session:
            self.send_header("Mcp-Session-Id", session)
        if status == 405:
            self.send_header("Allow", "POST, DELETE")
        if status == 401:
            self.send_header("WWW-Authenticate", "Bearer")
        self.end_headers()
        if data:
            self.wfile.write(data)
        if status in (401, 403):
            finish_denied_post(self)

    def _request(self):
        h = self.headers
        if (h.get_all("Host") != [self.server.host]
                or h.get_all("Origin", []) not in ([], ["http://" + self.server.host])
                or h.get("Sec-Fetch-Site", "none") not in ("none", "same-origin")):
            return self._reply(403)
        if self.path != "/mcp":
            return self._reply(404)
        if any(len(h.get_all(k, [])) > 1 for k in (
            "Authorization", "Mcp-Session-Id", "MCP-Protocol-Version", "Content-Type", "Content-Length"
        )) or "Transfer-Encoding" in h:
            return self._reply(400)
        window = self.server.authorize(h.get("Authorization", ""))
        if window is None:
            return self._reply(401)
        if self.command == "GET":
            return self._reply(405)
        version = h.get("MCP-Protocol-Version")
        if version is not None and version not in VERSIONS:
            return self._reply(400)
        msg = None
        if self.command == "POST":
            if h.get_content_type() != "application/json":
                return self._reply(415)
            try:
                length = int(h.get("Content-Length", ""))
                if not 0 < length <= MAX_INPUT:
                    return self._reply(413)
                msg = strict_json(self.rfile.read(length).decode())
                if type(msg) is not dict or msg.get("jsonrpc") != "2.0" or type(msg.get("method")) is not str:
                    raise ValueError
            except (ValueError, RecursionError):
                return self._reply(400)
        return self._reply(*window.dispatch(h.get("Mcp-Session-Id"), version, msg))

    do_POST = do_GET = do_DELETE = _request


class _Listener(ThreadingHTTPServer):
    allow_reuse_address = False
    daemon_threads = True

    def __init__(self):
        self.lock = Lock()
        self.windows = {}
        self.slots = BoundedSemaphore(16)
        super().__init__(("127.0.0.1", 0), _Handler)
        self.host = f"127.0.0.1:{self.server_port}"
        self.thread = Thread(
            target=self.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True, name="display-mcp"
        )

    def authorize(self, header):
        if not header.isascii():
            return None
        with self.lock:
            for window in self.windows.values():
                if secrets.compare_digest(header, "Bearer " + window.secret.hex()):
                    return window
        return None

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            return self.shutdown_request(request)
        try:
            super().process_request(request, client_address)
        except Exception:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()


class AgentHub:
    """One listener, one grant per window. No trading server, engine or UI tokens here."""

    def __init__(self, store):
        self.store = store
        self.lock = Lock()
        self.listener = None

    def status(self, retired):
        with self.lock:
            if not self.listener or not self.listener.thread.is_alive():
                raise ConnectionError
            window = self.listener.windows.get(retired)
            if not window:
                raise ConnectionError
            return window.status()

    def ensure(self, profile, retired, *, alerts=None, panels=None):
        with self.lock:
            if retired.is_set():
                raise ConnectionError
            if self.listener and not self.listener.thread.is_alive():
                self._stop()
            new_window = False
            try:
                if self.listener is None:
                    self.listener = _Listener()
                    self.listener.thread.start()
                server = self.listener
                with server.lock:
                    if retired not in server.windows:
                        new_window = True
                        server.windows[retired] = _Window(server.server_port, self.store, profile, retired, alerts, panels)
                    window = server.windows[retired]
                # Probe the same transport and grant the copied prompt will use.
                tools = agent_client.request(window.link.name, timeout=1, probe=True)["tools"]
                if retired.is_set() or not any(t["name"] == "read_workspace" for t in tools):
                    raise ConnectionError
                state = self.store.read(profile)
                return dict(ready=True, command=window.command(), profile=profile,
                            source=state["source"], revision=state["revision"],
                            symbol=state["current"]["symbol"], watchlist=state["current"]["watchlist"],
                            window=panels.capabilities(alerts is not None) if panels else None,
                            activity=window.status())
            except (OSError, RuntimeError, ValueError, http.client.HTTPException) as exc:
                # A transient error during a check must not revoke an existing prompt.
                if new_window or (self.listener and not self.listener.windows):
                    self._drop(retired)
                raise ConnectionError("本機 MCP 尚未就緒") from exc

    def detach(self, retired):
        with self.lock:
            self._drop(retired)

    def _drop(self, retired):
        if self.listener is not None:
            with self.listener.lock:
                window = self.listener.windows.pop(retired, None)
            if window:
                window.close()
            if not self.listener.windows:
                self._stop()

    def _stop(self):
        server, self.listener = self.listener, None
        if server.thread.is_alive():
            server.shutdown()
            server.thread.join()
        server.server_close()
        for window in server.windows.values():
            window.close()
