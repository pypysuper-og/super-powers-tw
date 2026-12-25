"""Small loopback-only host. No directory serving, external resources or credential API."""

import hmac
import secrets
import socket
import sqlite3
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from threading import BoundedSemaphore, Event, Lock
from urllib.parse import parse_qs, urlsplit

from . import data_check, transfer
from .agent_service import AgentHub, WindowPanels
from .engine import encode
from .flash import FlashAction, symbol_ledger
from .instruments import used_symbols
from .library import strict_json, FORMAT
from .studies import templates
from .links import GROUPS
from .loopback import finish_denied_post
from .instruments import etf, listed
from .market import ETF_BANDS, PRICE_BANDS
from .limits import LOT
from .replay import Archive, SOURCES, analyze
from .steamer import AlertProposals, ApprovedAlerts
from .workspace import Conflict, MAX_PINS, Store, catalog

STATIC = Path(__file__).parent / "web"
MAX_FRAME_AGE_MS = 350
SLOW_INTERVAL = 0.2
ASSETS = {
    "/": ("index.html", "text/html"),
    "/theme.css": ("theme.css", "text/css"),
    "/theme.js": ("theme.js", "text/javascript"),
    "/app.css": ("app.css", "text/css"),
    "/app.js": ("app.js", "text/javascript"),
    "/history.js": ("history.js", "text/javascript"),
    "/watch-groups.js": ("watch-groups.js", "text/javascript"),
    "/products.js": ("products.js", "text/javascript"),
    "/studio.js": ("studio.js", "text/javascript"),
    "/agent.js": ("agent.js", "text/javascript"),
    "/notifications.js": ("notifications.js", "text/javascript"),
    "/notifications.css": ("notifications.css", "text/css"),
    "/tools.js": ("tools.js", "text/javascript"),
    "/tools.css": ("tools.css", "text/css"),
    "/sparks.js": ("sparks.js", "text/javascript"),
    "/panels.js": ("panels.js", "text/javascript"),
    "/studio.css": ("studio.css", "text/css"),
    "/library.js": ("library.js", "text/javascript"),
    "/library.css": ("library.css", "text/css"),
    "/custom.js": ("custom.js", "text/javascript"),
    "/sample.js": ("sample.js", "text/javascript"),
    "/ui.js": ("ui.js", "text/javascript"),
    "/market-view.js": ("market-view.js", "text/javascript"),
    "/transfer.js": ("transfer.js", "text/javascript"),
    "/transfer.css": ("transfer.css", "text/css"),
    "/flash.html": ("flash.html", "text/html"),
    "/flash.js": ("flash.js", "text/javascript"),
    "/depth.js": ("depth.js", "text/javascript"),
    "/flash.css": ("flash.css", "text/css"),
    "/confirmation.js": ("confirmation.js", "text/javascript"),
    "/confirmation.css": ("confirmation.css", "text/css"),
    "/relative.js": ("relative.js", "text/javascript"),
    "/replay.js": ("replay.js", "text/javascript"),
    "/review.css": ("review.css", "text/css"),
    "/chart.js": ("chart.js", "text/javascript"),
    "/studies.js": ("studies.js", "text/javascript"),
    "/indicators.js": ("indicators.js", "text/javascript"),
    "/wordmark.svg": ("wordmark.svg", "image/svg+xml"),
    "/mark.svg": ("mark.svg", "image/svg+xml"),
}


class LocalServer(ThreadingHTTPServer):
    request_queue_size = 32
    daemon_threads = True
    allow_reuse_address = False

    def __init__(
        self,
        engine,
        port=0,
        *,
        store=None,
        desktop=None,
        slot=1,
        seed=None,
        detached=False,
        assets=None,
        agent_hub=None,
        flash=None,
    ):
        self.engine = engine
        self.store = store or Store()
        self.agent_hub = agent_hub or AgentHub(self.store)
        self.desktop = desktop
        self.slot = slot
        self.retired = Event()
        self.flash = flash
        self.alerts = AlertProposals() if not flash and engine.steamer.evaluate else None
        self.grants = {}
        self.quote_lock = Lock()
        self.quote_version = -1
        self.quote_owner = object()
        self.watch_symbols = ()
        self.profile = (
            None
            if flash
            else self.store.bind(engine.source, engine.anchor, slot=slot, seed=seed, detached=detached,
                                 available=engine.symbols)
        )
        def activate(batch):
            if (type(batch) is not ApprovedAlerts or batch.record or batch.mcp_read or
                    batch.retired is not self.retired or self.retired.is_set()):
                raise ValueError("只接受本視窗的純訊號監控")
            return engine.request(batch)

        self.panel_opens = None if flash else WindowPanels(
            self.store, self.profile, slot, self.retired,
            observer=lambda codes, fields, step: data_check.observe(engine, codes, fields, step),
            group_symbols=lambda: engine.links.current["groups"],
            activate=activate if self.alerts and engine.recorder else None, alert_status=engine.steamer.status)
        if engine.live and not desktop:
            raise ValueError("券商實單限桌面版使用")
        # Separate, per-native-window capability. Only the private host pipe
        # receives it. Loopback GET /api/config cannot bootstrap a live client.
        self.access = (
            secrets.token_urlsafe(32) if engine.live or (desktop and desktop.first.smoke) else ""
        )
        self.secret = secrets.token_urlsafe(32)
        self.slots = BoundedSemaphore(32)
        self.streams = BoundedSemaphore(12)
        self.assets = assets or {
            url: ((STATIC / name).read_bytes(), mime) for url, (name, mime) in ASSETS.items()
        }
        self.config = dict(
            symbols=engine.symbols,
            order=list(engine.markets),
            maxFrameAge=MAX_FRAME_AGE_MS,
            source=engine.source,
            profile=self.profile,
            panelTemplates=templates(FORMAT) if not flash else {},
            desktop=dict(slot=slot, limit=desktop.limit, detached=detached) if desktop else None,
            flash=flash,
            catalog=None if flash else catalog(list(engine.anchor), engine.symbols),
            token=self.secret,
            lot=LOT,
            execution="broker" if engine.live else "paper",
            account=engine.live.label if engine.live else "",
            bands=PRICE_BANDS,
            etfBands=ETF_BANDS,
            funds={s: True for s in listed()[1] if etf(s)},
        )
        super().__init__(("127.0.0.1", port), Handler)
        self.host = f"127.0.0.1:{self.server_port}"
        self.origin = "http://" + self.host

        try:
            if not flash:
                self.sync_workspace(self.store.read(self.profile))
            elif engine.products is not None:
                engine.use_quotes(self.quote_owner, (flash,))
        except Exception:
            self.server_close()
            raise

    def sync_workspace(self, state):
        state["indicatorTargets"] = self.store.charts(state["current"], render=True)
        state["indicatorChange"] = self.panel_opens.indicator_receipt(state)
        if state["pending"]:
            state["pending"]["indicatorTargets"] = self.store.charts(state["pending"]["after"])
        with self.quote_lock:
            if not self.retired.is_set() and self.quote_version < state["revision"]:
                if self.engine.products is not None:
                    self.engine.use_quotes(self.quote_owner, used_symbols(state["current"]))
                self.watch_symbols = tuple(state["current"]["watchlist"])
                self.quote_version = state["revision"]
        return state

    def release_quotes(self, owner):
        try:
            self.engine.use_quotes(owner)
        except RuntimeError:
            pass  # Engine is already closing.

    def server_close(self):
        with self.quote_lock:
            self.retired.set()
            self.release_quotes(self.quote_owner)
        self.agent_hub.detach(self.retired)
        super().server_close()

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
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


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "SuperPowers"
    sys_version = ""
    timeout = 4
    disable_nagle_algorithm = True

    def log_message(self, *args):
        pass

    def handle(self):
        try:
            super().handle()
        except (ConnectionAbortedError, ConnectionResetError, BrokenPipeError):
            # Navigation may cancel a poll or download as the socket is written.
            # A completed operation must not be submitted a second time.
            self.close_connection = True

    def _trusted(self):
        return (
            self.headers.get_all("Host") == [self.server.host]
            and (
                not self.server.access
                or self.headers.get_all("X-Desktop-Access") == [self.server.access]
            )
            and self.headers.get("Sec-Fetch-Site", "none") in ("same-origin", "none")
            and self.headers.get("Origin", self.server.origin) == self.server.origin
        )

    def _headers(self, status, mime, length=None):
        self.send_response(status)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; style-src 'self' 'unsafe-inline'; "
            "frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
        )
        # Reuse the authenticated loopback connection for preview -> confirm.
        # Never reuse a connection with an error, unknown body length or unread input.
        if (
            self.server.flash
            and self.command == "POST"
            and self.path in ("/api/action", "/api/flash")
            and status == 200
            and length is not None
            and not self.close_connection
        ):
            self.send_header("Connection", "keep-alive")
            self.send_header("Keep-Alive", "timeout=4")
        else:
            self.send_header("Connection", "close")
            self.close_connection = True
        if length is not None:
            self.send_header("Content-Length", str(length))
        self.end_headers()

    def _reply(self, status, data, mime="application/json"):
        # Assemble short replies before touching the socket. Leave SSE and
        # streaming shutdown unbuffered: a disconnected reader must never
        # cause a second flush of a partially written event from finish().
        if self.command == "POST" and 0 < len(data) <= 8192:
            stream, self.wfile = self.wfile, BytesIO()
            try:
                self._headers(status, mime, len(data))
                self.wfile.write(data)
                payload = self.wfile.getvalue()
            finally:
                self.wfile = stream
            stream.write(payload)
            return
        self._headers(status, mime, None if status == 204 else len(data))
        if data:
            self.wfile.write(data)

    def _error(self, status, message):
        self._reply(status, encode({"error": message}))

    def _flash(self, query):
        engine = self.server.engine
        if (
            set(query) != {"symbol"}
            or len(query["symbol"]) != 1
            or not engine.orderable(query["symbol"][0])
        ):
            return self._error(400, "閃電下單僅支援有行情的普通股及支援的台幣 ETF")
        if not self.server.streams.acquire(blocking=False):
            return self._error(503, "行情連線數已滿")
        lease = object()
        try:
            code = query["symbol"][0]
            engine.use_quotes(lease, (code,))
            if self.server.flash:
                with self.server.quote_lock:
                    if not self.server.retired.is_set():
                        engine.use_quotes(self.server.quote_owner, (code,))
            self.connection.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 16384)
            self._headers(200, "text/event-stream")
            self.wfile.write(b"retry: 800\n\n")
            with engine.flash.watch(query["symbol"][0]) as channel:
                prior = None
                while not engine.closed.is_set() and not self.server.retired.is_set():
                    frame = channel.wait(prior, engine.closed)
                    if (
                        self.server.retired.is_set()
                        or engine.closed.is_set()
                        or not engine.thread.is_alive()
                    ):
                        break
                    if frame is prior:
                        self.wfile.write(b": heartbeat\n\n")
                        continue
                    self.wfile.write(b"data:" + frame.render(prior, encode) + b"\n\n")
                    prior = frame
        except (OSError, socket.timeout, RuntimeError):
            pass
        finally:
            self.server.release_quotes(lease)
            self.server.streams.release()

    def do_GET(self):
        if self.server.retired.is_set():
            return self._error(410, "視窗已關閉")
        if not self._trusted():
            return self._error(403, "僅允許本機工作台存取")
        try:
            url = urlsplit(self.path)
            # symbol, pace, fixed pins, link events, groups and watch trends.
            query = parse_qs(url.query, max_num_fields=6 if url.path == "/api/stream" else 4)
        except ValueError:
            return self._error(400, "網址格式不符")
        if url.path in ("/", "/flash.html"):
            # The stylesheet paints before /api/config can arrive. Stamp the current
            # palette on this response only; cached templates are shared by all windows.
            path = "/flash.html" if self.server.flash else url.path
            body, mime = self.server.assets[path]
            if self.server.engine.appearance.current["name"] == "light":
                body = body.replace(b'data-theme="dark"', b'data-theme="light"', 1)
                body = body.replace(b'content="#11161e"', b'content="#fff"', 1)
            return self._reply(200, body, mime)
        if url.path in self.server.assets:
            return self._reply(200, *self.server.assets[url.path])
        if url.path == "/api/config":
            engine = self.server.engine
            cfg = dict(self.server.config, theme=engine.appearance.current,
                       personal=engine.saved_limits.snapshot(),
                       savesLimits=bool(engine.workspace and engine.limit_scope))
            if engine.products is not None:
                cfg["order"] = list(engine.markets)
                if cfg["catalog"]:
                    cfg["products"] = engine.products
                    cfg["synthetic"] = engine.anchor if engine.source == "demo" else ()
                else:
                    cfg["order"] = [s for s in cfg["order"] if engine.orderable(s)]
                    cfg["symbols"] = {s: engine.symbols[s] for s in cfg["order"]}
            if cfg["catalog"]:
                cfg["portable"] = transfer.startup(self.server.store, engine.limit_scope)
                cfg["catalog"] = dict(cfg["catalog"], symbols={s: engine.symbols[s][0] or s for s in cfg["order"]})
            return self._reply(200, encode(cfg))
        if url.path == "/api/flash":
            return self._flash(query)
        if self.server.flash:
            return self._error(404, "小窗只接收單股行情")
        if url.path == "/api/workspace":
            try:
                draft = self.server.alerts.read() if self.server.alerts else None
                if draft and draft["status"] != "pending":
                    draft = None
                change = query.get("alerts", [None])[0] != (draft and draft["id"])
                opening = self.server.panel_opens.receipt()
                marker = opening["id"] + "-" + opening["status"] if opening else None
                panel_change = query.get("opening", [None])[0] != marker
                state = self.server.store.display(
                    self.server.profile,
                    None if change or panel_change else query.get("after", [None])[0],
                    query.get("library", [None])[0],
                    query.get("cue", [None])[0],
                )
                if state is None:
                    return self._reply(204, b"")
                if draft or change:
                    state["alertDraft"] = draft
                if opening or panel_change:
                    state["panelOpen"] = opening
                return self._reply(200, encode(self.server.sync_workspace(state)))
            except (sqlite3.Error, ValueError, RuntimeError):
                return self._error(503, "工作區暫時無法讀取")
        if url.path != "/api/stream":
            return self._error(404, "找不到資源")
        symbol = query.get("symbol", [""])[0]
        slow = query.get("pace") == ["slow"]
        engine = self.server.engine
        if symbol not in engine.symbols:
            return self._error(400, "未知的商品")
        requested = query.get("pins", [])
        follow = query.get("links") == ["1"]
        # Legacy clients only understand the real-time projection in frames.
        spark_history = query.get("sparks") == ["2"]
        sparks = spark_history or query.get("sparks") == ["1"]
        groups = query.get("groups", [])
        if groups and (
            not follow
            or len(groups) != 1
            or any(g not in GROUPS for g in groups[0])
            or len(groups[0]) != len(set(groups[0]))
        ):
            return self._error(400, "連動群組不正確")
        joined = groups[0] if groups else ""
        pins = tuple(sorted(set(requested[0].split(",")))) if requested else ()
        if (
            len(requested) > 1
            or len(pins) > MAX_PINS
            or any(s not in engine.symbols or s == symbol for s in pins)
        ):
            return self._error(400, "固定商品超出範圍")
        if not self.server.streams.acquire(blocking=False):
            return self._error(503, "行情連線數已滿")
        lease = object()
        try:
            engine.use_quotes(lease, (symbol, *pins))
            self.connection.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 32768)
            self._headers(200, "text/event-stream")
            self.wfile.write(b"retry: 1200\n\n")
            prior = None
            links = None
            visible = pins
            requested_history = None
            delivered = {}
            spark_revision = -1
            spark_sent = {}
            watched = ()
            while not engine.closed.is_set() and not self.server.retired.is_set():
                frame = engine.wait_frame(prior, 2, links=links)
                if self.server.retired.is_set() or engine.closed.is_set():
                    break
                if follow and links is not engine.links.current:
                    links = engine.links.current
                    self.wfile.write(b"event: links\ndata:" + encode(links) + b"\n\n")
                    desired = tuple(
                        sorted((set(pins) | {links["groups"][g] for g in joined}) - {symbol})
                    )
                    if visible != desired:
                        visible = desired
                        engine.use_quotes(lease, (symbol, *visible))
                        prior = None
                if symbol not in frame.details or any(s not in frame.details for s in visible):
                    # The engine publishes a new membership at the next frame boundary.
                    prior = frame
                    continue
                # A separate event travels only when a requested series changes.
                # Skipped quote frames and ordinary full refreshes do not resend it.
                history = engine.history
                if history:
                    codes = tuple(s for s in (symbol, *visible) if s in history.active)
                    watch = self.server.watch_symbols if spark_history else ()
                    key = history.day, history.opened, codes, watch, history.active
                    if key != requested_history:
                        watched = tuple(s for s in watch if s in history.active)
                        history.request(codes, sparks=tuple(
                            s for s in watched if len(frame.details.get(s, {}).get("bars", ())) < 60
                        ))
                        if spark_history:
                            spark_revision = -1
                            spark_sent = {s: spark_sent[s] for s in watched if s in spark_sent}
                        requested_history = key
                        delivered = {s: delivered.get(s) for s in codes}
                    for code in codes:
                        series = history.cache.get(code)
                        if series is not None and delivered.get(code) is not series:
                            self.wfile.write(b"event: history\ndata:" + encode(series) + b"\n\n")
                            delivered[code] = series
                    if spark_history and spark_revision != history.revision:
                        reset = spark_revision == -1
                        spark_revision = history.revision
                        updates = {}
                        for code in watched:
                            series = history.cache.get(code)
                            if not series or series["today"] != history.day:
                                continue
                            if spark_sent.get(code) is series:
                                continue
                            spark_sent[code] = series
                            days = series["days"]
                            if days:
                                day = max(days)
                                updates[code] = [day, [(b[0], b[4]) for b in days[day][-60:]]]
                        if updates or reset:
                            payload = dict(today=history.day, updates=updates)
                            if reset:
                                payload["watch"] = watched
                            self.wfile.write(b"event: sparkHistory\ndata:" + encode(payload) + b"\n\n")
                if frame is prior:
                    if not engine.thread.is_alive():
                        break
                    self.wfile.write(b": heartbeat\n\n")
                    continue
                self.wfile.write(
                    b"data:" + frame.render(symbol, prior, visible, sparks=sparks) + b"\n\n"
                )
                prior = frame
                if slow and engine.closed.wait(SLOW_INTERVAL):
                    break
        except (OSError, socket.timeout, RuntimeError):
            pass
        finally:
            self.server.release_quotes(lease)
            self.server.streams.release()

    def _transfer(self):
        server = self.server
        if server.flash:
            return self._error(403, "請從工作台設定管理本機資料")
        if not server.store.transfer_lock.acquire(blocking=False):
            return self._error(409, "另一項本機資料操作進行中，請稍後再試。")
        try:
            try:
                size = int(self.headers["Content-Length"])
                if not 1 <= size <= transfer.MAX_BYTES:
                    return self._error(413, "單次換機資料超出 64 MiB，請分項處理。")
                obj = strict_json(self.rfile.read(size).decode("utf-8"))
                if type(obj) is not dict:
                    raise ValueError
            except (ValueError, RecursionError, OSError):
                return self._error(400, "本機資料格式錯誤")
            if server.retired.is_set():
                return self._error(410, "視窗已關閉")
            try:
                result = encode(transfer.handle(server.store, server.engine, obj, server.retired))
                if len(result) >= transfer.MAX_BYTES:
                    return self._error(413, "單次換機資料超出 64 MiB，請分項匯出。")
            except Conflict as exc:
                return self._error(409, str(exc))
            except (ValueError, RecursionError) as exc:
                return self._error(400, str(exc) or "換機檔格式錯誤")
            except (sqlite3.Error, OSError):
                return self._error(503, "無法存取本機資料，請確認磁碟空間或稍後再試。")
            return self._reply(200, result)
        finally:
            server.store.transfer_lock.release()

    def do_POST(self):
        if self.server.retired.is_set():
            return self._error(410, "視窗已關閉")
        if self.path not in (
            "/api/action",
            "/api/flash",
            "/api/theme",
            "/api/agent",
            "/api/limits",
            "/api/transfer",
            "/api/realized",
            "/api/replay",
            "/api/notifications",
            "/api/workspace",
            "/api/library",
            "/api/windows",
            "/api/links",
        ):
            return self._error(404, "找不到資源")
        token = self.headers.get("X-Terminal-Token", "")
        if (
            not self._trusted()
            or self.headers.get("Origin") != self.server.origin
            or not token.isascii()
            or not hmac.compare_digest(token, self.server.secret)
        ):
            self._error(403, "工作階段不符，請重新整理")
            return finish_denied_post(self)
        if (
            self.headers.get_content_type() != "application/json"
            or self.headers.get("Transfer-Encoding")
            or len(self.headers.get_all("Content-Length", [])) != 1
        ):
            return self._error(415, "僅接受有長度的 JSON")
        if self.path == "/api/transfer":
            return self._transfer()
        try:
            length = int(self.headers["Content-Length"])
            maximum = {"/api/library": 16384, "/api/workspace": 131072}.get(self.path, 8192)
            if not 1 <= length <= maximum:
                return self._error(413, "請求大小超出限制")
            obj = strict_json(self.rfile.read(length).decode("utf-8"))
            if type(obj) is not dict:
                raise ValueError
        except (ValueError, RecursionError, OSError):
            return self._error(400, "請求格式錯誤")
        if self.server.retired.is_set():
            return self._error(410, "視窗已關閉")
        if self.path == "/api/notifications":
            recorder = self.server.engine.recorder
            if self.server.flash or not recorder:
                return self._error(400, "本窗未提供通知匣")
            try:
                return self._reply(200, encode(recorder.notices.handle(obj)))
            except ValueError as exc:
                return self._error(400, str(exc))
            except (sqlite3.Error, OSError):
                return self._error(503, "無法讀寫本機通知匣，請檢查磁碟後再試。")
        if self.path == "/api/agent":
            if self.server.flash:
                return self._error(400, "請從工作台開啟 AI")
            if obj == {"op": "status"}:
                try:
                    activity = self.server.agent_hub.status(self.server.retired)
                    return self._reply(200, encode(dict(activity=activity,
                                                        canRevoke=self.server.panel_opens.can_revoke())))
                except ConnectionError:
                    return self._error(503, "請重新連接此視窗")
            if obj.get("op") in ("grantPanel", "grantAlerts", "grantIndicators", "revokePanel",
                                "acceptOpen", "discardOpen", "displayPanel", "displayIndicators"):
                try:
                    return self._reply(200, encode(self.server.panel_opens.ui(obj)))
                except Conflict as exc:
                    return self._error(409, str(exc))
                except ValueError as exc:
                    return self._error(400, str(exc))
                except sqlite3.Error:
                    return self._error(503, "請先核對本窗最新面板與版面，勿重複送出")
            if self.server.alerts and obj.get("op") in ("acceptAlerts", "discardAlerts"):
                try:
                    watch = self.server.store.read(self.server.profile)["current"]["watchlist"]
                    result = self.server.alerts.review(obj, watch, self.server.retired, self.server.engine.request)
                    return self._reply(200, encode(result))
                except ValueError as exc:
                    return self._error(400, str(exc))
                except RuntimeError as exc:
                    return self._error(503, str(exc))
                except sqlite3.Error:
                    return self._error(503, "無法確認目前自選清單，請重新檢視")
            if obj != {"op": "ensure"}:
                return self._error(400, "請從工作台開啟 AI")
            try:
                status = self.server.agent_hub.ensure(
                    self.server.profile, self.server.retired, alerts=self.server.alerts,
                    panels=self.server.panel_opens,
                )
                if self.server.panel_opens.can_revoke():
                    status["canRevoke"] = True
            except (OSError, RuntimeError, ValueError, sqlite3.Error):
                return self._error(503, "本機 MCP 無法啟動，請重試。")
            return self._reply(200, encode(status))
        if self.path == "/api/theme":
            if set(obj) != {"name"}:
                return self._error(400, "主題設定格式錯誤")
            try:
                return self._reply(200, encode(self.server.engine.appearance.select(obj["name"])))
            except ValueError as exc:
                return self._error(400, str(exc))
            except OSError:
                return self._error(503, "無法儲存主題")
        if self.path == "/api/flash":
            if self.server.desktop and not self.server.flash and obj.get("op") != "all":
                return self._error(403, "請從閃電下單小窗操作")
            try:
                command = FlashAction(
                    self.server.grants, obj, self.server.retired, bool(self.server.flash)
                )
                result = self.server.engine.request(command)
                if command.snapshot is not None:
                    result = dict(result, ledger=symbol_ledger(command.snapshot, obj["symbol"]))
                return self._reply(200, encode(result))
            except ValueError as exc:
                return self._error(400, str(exc))
            except RuntimeError as exc:
                return self._error(503, str(exc))
        if self.server.flash:
            if self.path == "/api/windows" and obj.get("op") not in ("open", "flash"):
                return self._error(400, "請從工作台操作版面")
            if self.path not in ("/api/action", "/api/windows") or (
                self.path == "/api/action" and obj.get("op") not in ("preview", "confirm", "shutdown")
            ):
                return self._error(400, "小窗只支援單筆委託、同格刪減及視窗操作")
            if obj.get("op") == "preview" and (
                type(obj.get("intent")) is not dict
                or obj["intent"].get("op") not in ("new", "cancel", "replace", "reduce")
            ):
                return self._error(400, "請從工作台操作其他項目")
        if self.path == "/api/realized":
            if obj or not self.server.engine.live:
                return self._error(400, "僅供已選帳的券商實單工作台查詢今日損益")
            try:
                result = self.server.engine.live.broker.request_profit(self.server.retired)
            except ValueError as exc:
                return self._error(503, str(exc))
            return self._reply(200, encode(result))
        if self.path == "/api/limits":
            try:
                return self._reply(200, encode(self.server.engine.save_limits(obj, self.server.retired)))
            except ValueError as exc:
                return self._error(400, str(exc))
            except sqlite3.Error:
                return self._error(503, "無法儲存個人限制，原設定未變更")
        if self.path in ("/api/workspace", "/api/library", "/api/windows", "/api/links", "/api/replay"):
            try:
                if self.path == "/api/replay":
                    archive = Archive(self.server.store.path, include_imported=True, include_private=True)
                    source = self.server.engine.source
                    op = obj.pop("op", None)
                    # The offline viewer may explicitly open an existing archive
                    # after logout. A connected workspace stays on its own feed.
                    if op in ("list", "read") and "source" in obj:
                        requested = obj.pop("source")
                        if requested not in SOURCES or (source != "demo" and requested != source):
                            raise ValueError("請從離線模擬選擇其他來源的歷史片段")
                        source = requested
                    if op == "list":
                        return self._reply(200, encode(archive.listing(dict(obj, source=source))))
                    if op == "read" and set(obj) == {"replayId"}:
                        clip = archive.read(obj["replayId"], source)
                        return self._reply(200, encode(dict(clip, analysis=analyze(clip))))
                    if op == "dismiss" and set(obj) == {"cue"}:
                        return self._reply(
                            200, encode(self.server.store.dismiss_cue(self.server.profile, obj["cue"]))
                        )
                    raise ValueError("未知回放操作")
                if self.path == "/api/links":
                    return self._reply(200, encode(self.server.engine.links.select(obj)))
                if self.path == "/api/windows":
                    if not self.server.desktop:
                        raise ValueError("請從 Windows 桌面版開啟新視窗")
                    return self._reply(200, encode(self.server.desktop.request(self.server, obj)))
                if self.path == "/api/library":
                    return self._reply(200, encode(self.server.store.library.edit(obj)))
                state = self.server.store.edit(self.server.profile, obj, available=self.server.engine.symbols)
                return self._reply(200, encode(self.server.sync_workspace(state)))
            except Conflict as exc:
                return self._error(409, str(exc))
            except ValueError as exc:
                return self._error(400, str(exc))
            except RuntimeError:
                return self._error(503, "行情工作台忙碌，請核對自選股")
            except sqlite3.Error:
                if self.path == "/api/replay":
                    return self._error(503, "回放資料暫時無法讀取，請稍後再試。")
                return self._error(503, "無法儲存工作區，請重新讀取後再試。")
        if obj == {"op": "shutdown"}:
            if self.server.desktop:
                self.server.desktop.close_request(self.server)
                return self._reply(202, encode({"requested": True}))
            try:
                self._reply(200, encode({"closing": True}))
            finally:
                self.server.shutdown()
            return
        try:
            self._reply(
                HTTPStatus.OK,
                encode(
                    self.server.engine.request(
                        dict(obj, _view=self.server.secret, _retired=self.server.retired)
                    )
                ),
            )
        except ValueError as exc:
            self._error(400, str(exc))
        except RuntimeError as exc:
            self._error(503, str(exc))
