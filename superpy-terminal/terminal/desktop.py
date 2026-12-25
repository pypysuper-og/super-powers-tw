"""Windows process owner. The native child is the only desktop login UI.

The child is launched by us and returns one response per prompt on its own
anonymous stdout pipe. No credentials from Python stdin, URLs, CLI or storage.
"""

import argparse
from concurrent.futures import Future
from dataclasses import dataclass, field
import json
from collections import deque
from queue import Empty, SimpleQueue
import secrets
import subprocess
import tempfile
import sys
from threading import Lock, Thread
from pathlib import Path

from .__main__ import choose_symbols
from .accounts import ENTRY_SOURCES, LoginError, connect_account
from .agent_service import AgentHub
from .engine import Engine
from .instance import Instance
from .market_clock import MarketClock
from .server import LocalServer
from .scenes import Scenes, SCENE_ACTIONS
from .superpy import SuperPyFeed
from .workspace import ROOT, Store, Conflict

PROGRAM = ROOT / "dist" / "super-powers" / "SuperPowers.exe"


class WindowClosed(Exception):
    pass


class WindowError(Exception):
    pass


class Window:
    def __init__(self, smoke=False):
        self.child = subprocess.Popen(
            [str(PROGRAM), "--host"],
            cwd=ROOT,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )
        self.smoke = smoke
        self.login_lines = deque(maxlen=400)
        self._writes = Lock()

    def send(self, stage, **data):
        try:
            with self._writes:
                if stage in ("progress", "console"):
                    self.login_lines.append((data.get("stream", "stage"), data["message"]))
                self.child.stdin.write(json.dumps(dict(stage=stage, **data), ensure_ascii=False) + "\n")
                self.child.stdin.flush()
        except (BrokenPipeError, OSError, ValueError):
            raise WindowClosed from None

    def receive(self, expected):
        line = self.child.stdout.readline(16384)
        if not line:
            raise WindowClosed
        try:
            msg = json.loads(line)
        except ValueError:
            raise WindowError from None
        if not isinstance(msg, dict):
            raise WindowError
        if self.smoke and sys.stdout is not None:
            print(
                "Offline host",
                self.child.pid,
                "event",
                msg.get("action"),
                msg.get("diagnostic", ""),
                flush=True,
            )
        if msg.get("action") == "closed":
            raise WindowClosed
        if msg.get("action") not in (expected if type(expected) is tuple else (expected,)):
            raise WindowError
        return msg

    def credentials(self):
        self.send("credentials")
        data = self.receive("credentials")
        return data.pop("uid"), data.pop("password")

    def choose(self, labels):
        self.send("accounts", labels=labels)
        return self.receive("select")["index"]

    def console(self, stream, message):
        self.send("console", stream=stream, message=message)

    def progress(self, message):
        self.send("progress", message=message)

    def close(self):
        if self.child.stdout.closed:
            return self.child.returncode
        try:
            self.send("close")
        except WindowClosed:
            pass
        try:
            self.child.stdin.close()
        except OSError:
            pass
        try:
            code = self.child.wait(timeout=8)
        except subprocess.TimeoutExpired:
            self.child.terminate()
            code = self.child.wait()
        self.child.stdout.close()
        return code


@dataclass
class View:
    window: Window
    server: LocalServer
    thread: Thread
    capture: tuple | None = None
    # A retired slot can immediately be reused. Never switch by slot number.
    key: str = field(default_factory=lambda: secrets.token_hex(12))
    caption: dict | None = None

    def stop(self):
        self.server.retired.set()
        if self.thread.is_alive():
            self.server.shutdown()
            self.thread.join()
        self.server.server_close()
        if isinstance(self.window, Window):
            return self.window.close()
        try:
            self.window.send("close")
        except WindowClosed:
            pass
        return 0


class Desktop:
    """Only this event loop assigns slots, retires windows or authorizes exit."""

    limit = 10

    def __init__(self, engine, first, label, store, gate=None, factory=Window):
        self.engine = engine
        self.first = first
        self.label = label
        self.store = store
        self.agent_hub = AgentHub(store)
        self.factory = factory
        self.gate = gate
        self.views = {}
        self.events = SimpleQueue()
        self.challenge = None
        self.assets = None
        self.probe = 0
        self.flash_verified = set()
        self.exiting = False
        self.scenes = Scenes(self)

    def request(self, server, obj):
        if not (
            obj == {"op": "open"}
            or obj == {"op": "loginLog"}
            or (set(obj) == {"op", "symbols"} and obj["op"] == "flash")
            or obj.get("op") in SCENE_ACTIONS
            or (
                set(obj) == {"op", "index", "revision"}
                and obj["op"] == "detach"
                and type(obj["index"]) is int
                and type(obj["revision"]) is int
            )
        ):
            raise ValueError("新視窗只能使用現有工作區或面板")
        answer = Future()
        self.events.put((server, obj, answer))
        try:
            return answer.result(timeout=15 if obj["op"] in (*SCENE_ACTIONS, "flash") else 4)
        except TimeoutError:
            answer.cancel()
            raise ValueError("無法確認視窗操作結果，請先檢查目前畫面") from None

    def close_request(self, server):
        self.events.put((server, {"action": "close_request"}, None))

    def _read(self, view):
        try:
            while True:
                msg = view.window.receive(
                    (
                        "close_request",
                        "exit_choice",
                        "verified",
                        "resumed",
                        "failed",
                        "acknowledged",
                        "placement",
                        "caption",
                        "switch",
                    )
                )
                if msg["action"] == "placement":
                    pending = view.capture
                    if pending and msg.get("nonce") == pending[0] and not pending[1].done():
                        pending[1].set_result(msg.get("placement"))
                    continue
                self.events.put((view.server, msg, None))
                if msg["action"] == "failed":
                    return
        except (WindowClosed, WindowError, OSError, ValueError):
            self.events.put((view.server, {"action": "gone"}, None))

    def _open(self, origin=None, obj=None):
        if self.challenge or self.exiting:
            raise Conflict("請先處理退出確認")
        if len(self.views) >= self.limit:
            raise ValueError(f"已開啟 {self.limit} 個視窗")
        slot = next(i for i in range(1, self.limit + 1) if i not in self.views)
        primary = origin is None
        seed = None
        detached = False
        if origin and not origin.flash:
            state = self.store.read(origin.profile)
            seed = state["current"].copy()
            if obj["op"] == "detach":
                i = obj["index"]
                if state["revision"] != obj["revision"] or not 0 <= i < len(seed["panels"]):
                    raise Conflict("來源版面已更新，請重新選擇面板")
                seed["panels"] = [dict(seed["panels"][i], width=12, height=3)]
                seed["view"] = "studio"
                detached = True
        view = self.prepare(slot, primary=primary, seed=seed, detached=detached)
        self.present(view)
        return dict(slot=slot, profile=view.server.profile)

    def _to_host(self, view, stage, **fields):
        try:
            view.window.send(stage, **fields)
        except WindowClosed:
            self.events.put((view.server, {"action": "gone"}, None))

    def _windows(self):
        # Only native, registered hosts receive this. No handles, account
        # labels, URL, access token or market tick crosses the switcher.
        peers = [v for _, v in sorted(self.views.items()) if v.caption is not None]
        items = [v.caption for v in peers]
        for view in peers:
            self._to_host(view, "windows", items=items, theme=self.engine.appearance.current["name"])

    def _caption(self, view, msg):
        server = view.server
        pages = {"desk": "交易台", "studio": "工作區", "radar": "訂閱股排行", "cards": "Steamer"}
        symbol, page = msg.get("symbol"), msg.get("page")
        if type(symbol) is not str or type(page) is not str or type(msg.get("minimized")) is not bool:
            return
        if page not in (("flash",) if server.flash else pages):
            return
        if not symbol and server.flash:
            symbol = server.flash
        if symbol and symbol not in self.engine.symbols:
            return
        title = "閃電" if server.flash else pages[page]
        if page == "studio" and server.config["desktop"]["detached"]:
            title = "獨立面板"
        caption = dict(
            slot=server.slot, key=view.key, page=title, symbol=symbol,
            name=self.engine.symbols[symbol][0] if symbol else "",
            minimized=msg["minimized"], pid=getattr(getattr(view.window, "child", None), "pid", 0),
            number=server.slot - self.limit if server.flash else server.slot,
        )
        if view.caption != caption:
            view.caption = caption
            self._windows()

    def _switch(self, view, key):
        if not view.caption or self.challenge or self.exiting:
            return
        for target in self.views.values():
            if target.caption and target.key == key and target is not view:
                self._to_host(target, "activate")
                return

    def _flash(self, symbols):
        if not (
            type(symbols) is list
            and 1 <= len(symbols) <= self.limit
            and all(type(s) is str and self.engine.orderable(s) for s in symbols)
        ):
            raise ValueError("閃電下單僅支援有行情的普通股及支援的台幣 ETF")
        free = self.limit - len(self.views)
        if len(symbols) > free:
            raise ValueError(f"目前還能開 {free} 個視窗，請減少數量或先關閉其他視窗")
        # Keep temporary tickets out of the persisted workspace slot namespace.
        slots = [i for i in range(self.limit + 1, 2 * self.limit + 1) if i not in self.views][
            : len(symbols)
        ]
        staged = {}
        try:
            for slot, symbol in zip(slots, symbols, strict=True):
                staged[slot] = self.prepare(slot, flash=symbol)
            for slot in slots:
                self.present(staged.pop(slot))
        finally:
            for view in staged.values():
                view.stop()
        return dict(slots=slots, symbols=symbols)

    def prepare(self, slot, *, primary=False, seed=None, detached=False, flash=None):
        server = LocalServer(
            self.engine,
            0,
            store=self.store,
            slot=slot,
            desktop=self,
            seed=seed,
            detached=detached,
            assets=self.assets,
            agent_hub=self.agent_hub,
            flash=flash,
        )
        self.assets = server.assets
        worker = Thread(
            target=server.serve_forever,
            kwargs={"poll_interval": 0.05},
            name=f"view-{slot}",
            daemon=True,
        )
        try:
            win = self.first if primary else self.factory(self.first.smoke)
        except Exception:
            server.server_close()
            raise
        view = View(win, server, worker)
        try:
            if not primary:
                # Only the foreground peer can grant this child's first activation.
                # Do it before starting its UI. Nothing from HTTP supplies a PID.
                if isinstance(win, Window) and not win.smoke:
                    for peer in self.views.values():
                        if peer.caption:
                            self._to_host(peer, "grant", pid=win.child.pid)
                win.send(
                    "start",
                    smoke=win.smoke,
                    attached=True,
                    source=self.engine.source,
                    live=bool(self.engine.live),
                    theme=self.engine.appearance.current["name"],
                    flashIndex=slot - self.limit if flash else 0,
                    slot=slot,
                )
            return view
        except Exception:
            view.stop()
            raise

    def present(self, view, placement=None):
        win, server = view.window, view.server
        slot = server.slot
        view.thread.start()
        self.views[slot] = view
        try:
            win.send(
                "ready",
                url=server.origin + "/",
                label=self.label,
                live=bool(self.engine.live),
                access=server.access,
                source=self.engine.source,
                slot=slot,
                placement=placement,
            )
            Thread(target=self._read, args=(view,), name=f"view-pipe-{slot}", daemon=True).start()
        except Exception:
            self._retire(view)
            raise

    def _retire(self, view):
        del self.views[view.server.slot]
        if view.caption and not self.exiting:
            self._windows()
        status = view.stop()
        if self.first.smoke and sys.stdout is not None:
            print("Offline host slot", view.server.slot, "exit", status, flush=True)
        if status and self.first.smoke:
            raise WindowError

    def _launch(self, origin, obj, answer):
        if answer and not answer.set_running_or_notify_cancel():
            return
        try:
            if not origin:
                origin = next(iter(self.views.values())).server
            if not self._active(origin):
                raise Conflict("來源視窗已關閉")
            if self.challenge or self.exiting:
                raise Conflict("請先處理退出確認")
            if obj["op"] == "loginLog":
                lines = getattr(self.first, "login_lines", None)
                if not lines or self.engine.source == "demo" or origin.flash:
                    raise ValueError("這次啟動沒有登入紀錄")
                # Even the masked transcript stays on native pipes, never in an HTTP response.
                self.views[origin.slot].window.send(
                    "login_log", lines=list(lines), theme=self.engine.appearance.current["name"]
                )
                result = dict(opened=True)
            elif obj["op"] == "flash":
                result = self._flash(obj["symbols"])
            elif obj["op"] in SCENE_ACTIONS:
                result = self.scenes.perform(origin, obj)
            else:
                result = self._open(origin, obj)
        except Exception as error:
            if self.first.smoke:
                if sys.stdout is not None:
                    print("Offline open error", type(error).__name__, str(error), flush=True)
                raise
            failure = (
                error
                if isinstance(error, (Conflict, ValueError))
                else ValueError("無法完成視窗操作，請檢查目前畫面後再決定")
            )
            if answer:
                answer.set_exception(failure)
            elif origin and self._active(origin):
                try:
                    self.views[origin.slot].window.send("notice", message=str(failure))
                except WindowClosed:
                    pass
        else:
            if answer:
                answer.set_result(result)

    def _active(self, server):
        return server.slot in self.views and self.views[server.slot].server is server

    def _exercise(self, view, msg):
        # Restore a scene, add two compact tickets and leave one as the last window.
        if msg.get("ok") is not True:
            raise WindowError
        if msg["action"] == "verified" and self.probe == 0:
            self.probe = 1
            if self.gate:
                self.gate.signal()
            else:
                self._open(view.server, {"op": "open"})
        elif msg["action"] == "verified" and self.probe == 1 and len(self.views) == 2:
            before = self.scenes.perform(view.server, {"op": "scenes"})
            saved = self.scenes.perform(
                view.server, {"op": "saveScene", "name": "雙視窗", "stamp": before["stamp"]}
            )
            self._retire(view)
            origin = next(iter(self.views.values())).server
            after = self.scenes.perform(origin, {"op": "scenes"})
            self.probe = 5
            restored = self.scenes.perform(
                origin, {"op": "restoreScene", "id": saved["id"], "stamp": after["stamp"]}
            )
            if restored["windows"] != 2:
                raise WindowError
        elif msg["action"] == "verified" and self.probe == 5 and len(self.views) == 2:
            self.probe = 6
            self._flash(["2330", "2317"])
        elif msg["action"] == "verified" and self.probe == 6 and view.server.flash:
            self.flash_verified.add(view.server.slot)
            if len(self.flash_verified) != 2:
                return
            for peer in list(self.views.values()):
                if not peer.server.flash:
                    self._retire(peer)
            self.probe = 2
            for peer in self.views.values():
                peer.window.send("exercise_close", group=True)
        elif msg["action"] == "resumed" and self.probe == 3 and len(self.views) == 1:
            self.probe = 4
            view.window.send("exercise_close")
        else:
            raise WindowError

    def serve(self):
        try:
            self.engine.appearance.on_change = lambda: self.events.put((None, {"action": "theme"}, None))
            self._open()
            if self.gate:
                self.gate.listen(lambda: self.events.put((None, {"op": "open"}, None)))
            while self.views:
                try:
                    server, msg, answer = self.events.get(timeout=45 if self.first.smoke else None)
                except Empty:
                    raise WindowError("離線視窗測試逾時") from None
                if "op" in msg:
                    self._launch(server, msg, answer)
                    continue
                if server is None and msg.get("action") == "theme":
                    self._windows()
                    continue
                if not self._active(server):
                    continue
                view = self.views[server.slot]
                action = msg["action"]
                if self.exiting:
                    if action in ("gone", "failed", "acknowledged"):
                        raise LoginError("無法確認已完成登出，請核對 SDK 連線。")
                    continue
                if action in ("gone", "failed"):
                    self._retire(view)
                    if self.first.smoke:
                        raise WindowError
                    if not self.views:
                        raise WindowClosed
                    continue
                try:
                    if action == "caption":
                        self._caption(view, msg)
                    elif action == "switch":
                        self._switch(view, msg.get("key"))
                    elif action == "close_request":
                        if len(self.views) > 1:
                            self._retire(view)
                        elif self.challenge is None:
                            self.challenge = secrets.token_hex(16)
                            view.window.send(
                                "confirm_exit",
                                nonce=self.challenge,
                                theme=self.engine.appearance.current["name"],
                                testYes=self.first.smoke and self.probe == 4,
                            )
                    elif action == "exit_choice":
                        if (
                            not self.challenge
                            or len(self.views) != 1
                            or msg.get("nonce") != self.challenge
                        ):
                            continue
                        self.challenge = None
                        if msg.get("accept") is True:
                            if self.first.smoke and self.probe != 4:
                                raise WindowError
                            # No order/position operation is part of teardown.
                            self.exiting = True
                            server.retired.set()
                            view.window.send("exiting")
                            try:
                                self.engine.close()
                            except Exception:
                                view.window.send("logout_warning")
                                continue
                            if self.first.smoke and sys.stdout is not None:
                                print(
                                    "Desktop verified: shared engine, scene restore, two flash tickets, left order, right decrement, cancel, confirm, shutdown"
                                )
                            return
                        if self.first.smoke:
                            if self.probe != 2:
                                raise WindowError
                            self.probe = 3
                        view.window.send("resume")
                    elif self.first.smoke:
                        self._exercise(view, msg)
                except WindowClosed:
                    self.events.put((server, {"action": "gone"}, None))
        finally:
            self.engine.appearance.on_change = None
            for view in list(self.views.values()):
                self._retire(view)


def run(window, gate=None, *, factory=Window, clock_factory=None):
    from .appearance import Appearance

    store = Store()
    appearance = Appearance(store.path)
    window.send("start", smoke=window.smoke, theme=appearance.current["name"])
    options = window.receive("start")
    source = options["source"]
    execution = options.get("execution", "paper")
    if (
        source not in ENTRY_SOURCES
        or (window.smoke and source != "demo")
        or execution not in ("paper", "broker")
        or (
            execution == "broker"
            and (source != "superpy-readonly" or options.get("consent") is not True)
        )
    ):
        raise WindowError
    try:
        # Older native clients can still identify an existing workspace by its original list.
        if source == "demo":
            symbols = choose_symbols(source, None)
        elif options.get("symbols"):
            symbols = choose_symbols(source, options["symbols"])
        else:
            symbols = store.primary_symbols(source)
    except ValueError as exc:
        raise LoginError(str(exc)) from None
    if "theme" in options:
        appearance.select(options["theme"])
    engine = Engine(symbols, source=source, archive=store.path)
    engine.appearance = appearance
    engine.load_directory(store)
    label = ""
    try:
        if source != "demo":
            def verified(*account):
                if clock_factory:
                    engine.sync_clock(clock_factory(), window.progress)
                configure = engine.enable_live if execution == "broker" else engine.configure_paper
                configure(*account)

            api, label = connect_account(
                source,
                window.credentials,
                window.choose,
                window.progress,
                verified=verified,
                screen=getattr(window, "console", None),
            )
            engine.feed = SuperPyFeed(api, engine.quote_symbols, engine.publish, clock=engine.market_clock)
            engine.attach_history(api)
        window.progress("啟動工作台…" if source == "demo" else "正在訂閱加值逐筆與五檔…")
        engine.start()
        Desktop(engine, window, label, store, gate, factory).serve()
    finally:
        try:
            if not engine.closed.is_set():
                engine.close()
        except Exception:
            raise LoginError("無法確認已完成登出，請核對 SDK 連線。") from None


def main():
    parser = argparse.ArgumentParser(description="Super Powers Windows 視窗")
    parser.add_argument("--smoke", action="store_true", help="只用離線資料驗證隱藏視窗")
    args = parser.parse_args()
    if not PROGRAM.is_file():
        print("請先執行 Build-Desktop.cmd 建置視窗。", file=sys.stderr)
        return 1
    if args.smoke:
        import os

        with tempfile.TemporaryDirectory() as tmp:
            os.environ["TERMINAL_WORKSPACE_DB"] = str(Path(tmp) / "probe.sqlite3")
            with Instance(tmp) as gate:
                return launch(True, gate)
    with Instance(ROOT.resolve()) as gate:
        if not gate.owner:
            gate.signal()
            return 0
        return launch(False, gate)


def launch(smoke, gate):
    window = Window(smoke)
    status = 0
    try:
        run(window, gate, clock_factory=MarketClock)
    except WindowClosed:
        status = int(smoke)
    except Exception as exc:
        message = (
            str(exc)
            if isinstance(exc, LoginError)
            else "無法啟動工作台，請檢查 WebView2、SDK 環境和行情權限。"
        )
        status = 1
        if smoke:
            print(type(exc).__name__, message, file=sys.stderr)
        else:
            try:
                window.send("error", message=message)
                window.receive("closed")
            except (WindowClosed, WindowError):
                pass
    finally:
        code = window.close()
    return int(bool(status or code))


if __name__ == "__main__":
    sys.exit(main())
