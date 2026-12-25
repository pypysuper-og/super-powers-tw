"""One writer orders market events and user commands; readers see immutable projections."""

import json
import secrets
import sqlite3
import sys
from collections import deque
from concurrent.futures import Future, TimeoutError
from dataclasses import dataclass
from datetime import datetime
from threading import Condition, Event, Lock, Thread
from time import perf_counter_ns, time

from .appearance import Appearance
from .demo import CLOSE, DAY, OPEN, DemoFeed
from .flash import FlashAction, FlashHub, INTERVAL_NS
from .limits import preferences, scope_key
from .instruments import MAX_QUOTES, directory, etf, listed, tradable, used_symbols
from .history import History
from .links import Links
from .market import STOCKS, Market, Notice, Tick, price_limits
from .paper import ACTIVE, Paper, check
from .recording import Recorder
from .steamer import ApprovedAlerts, Steamer
from .superpy import SuperPyFeed, TAIPEI

FRAME_NS = 50_000_000
STATS_NS = 1_000_000_000


def _prefer_market_worker():
    """Give the short FIFO consumer one level over busy renderers, if supported."""
    if sys.platform != "win32":
        return False
    try:
        import ctypes

        kernel = ctypes.WinDLL("kernel32")
        kernel.GetCurrentThread.restype = ctypes.c_void_p
        kernel.GetThreadPriority.argtypes = (ctypes.c_void_p,)
        kernel.SetThreadPriority.argtypes = (ctypes.c_void_p, ctypes.c_int)
        thread = kernel.GetCurrentThread()
        # Only this dedicated thread, only from NORMAL to ABOVE_NORMAL.
        # Do not change process priority, user overrides or system policy.
        return kernel.GetThreadPriority(thread) == 0 and bool(kernel.SetThreadPriority(thread, 1))
    except (AttributeError, ImportError, OSError):
        return False


def encode(data):
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()


def distribution(values):
    if not values:
        return {"n": 0, "p50": None, "p95": None, "p99": None, "max": None}
    a = sorted(values)
    return {
        "n": len(a),
        **{f"p{p}": round(a[((len(a) * p + 99) // 100) - 1] / 1000, 1) for p in (50, 95, 99)},
        "max": round(a[-1] / 1000, 1),
    }


@dataclass(frozen=True, slots=True)
class QuoteUse:
    """Internal command. A UI/HTTP payload can never create a lease directly."""
    owner: object
    symbols: tuple


@dataclass(slots=True)
class Command:
    data: dict | FlashAction | QuoteUse
    result: Future


class Inbox:
    """No waiting for space in callbacks. Effects cannot be silently lost on overflow."""

    def __init__(self, capacity):
        self.cv = Condition()
        self.capacity = capacity
        self.items = deque()
        self.closed = False
        self.report_ready = False
        self.dropped = self.highwater = 0

    def offer(self, item):
        with self.cv:
            if self.closed:
                return False
            if len(self.items) >= self.capacity:
                if not isinstance(item, Command):
                    self.dropped += 1
                return False
            self.items.append(item)
            n = len(self.items)
            if n > self.highwater:
                self.highwater = n
            if n == 1:
                self.cv.notify()
            return True

    def report(self):
        # Reports have their own lossless queue. Latch the wakeup across the
        # gap between draining it and waiting for the next market event.
        with self.cv:
            self.report_ready = True
            self.cv.notify()

    def take(self, timeout):
        with self.cv:
            if not self.items and not self.closed and not self.report_ready:
                self.cv.wait(timeout)
            self.report_ready = False
            return [self.items.popleft() for _ in range(min(len(self.items), 128))]

    def close(self):
        with self.cv:
            self.closed = True
            self.cv.notify_all()


class Frame:
    """Mounted once. Multiple readers of the same view reuse a serialized frame."""

    def __init__(self, seq, data, details):
        self.seq, self.data, self.details = seq, data, details
        self.lock = Lock()
        self.cache = {}
        self.trends = {}

    def _sparks(self, prior):
        # A frame may straddle a minute boundary. Correct the previous close
        # once, without resending every symbol's 60 points on every tick.
        initial = prior is None
        if initial not in self.trends:
            rows = {}
            for code, info in self.details.items():
                bars = info["bars"]
                if not initial:
                    old = prior.details[code]["bars"]
                    if not bars or (
                        old
                        and bars[-1][0] == old[-1][0]
                        and self.data["quotes"][code]["day"] == prior.data["quotes"][code]["day"]
                    ):
                        continue
                    if (
                        old
                        and len(bars) > 1
                        and old[-1][0] == bars[-2][0]
                        and self.data["quotes"][code]["day"] == prior.data["quotes"][code]["day"]
                    ):
                        bars = bars[-2:]
                rows[code] = [(r[0], r[4]) for r in bars[-60:]]
            self.trends[initial] = rows
        return self.trends[initial]

    def render(self, symbol, prior=None, pins=(), *, sparks=False):
        full = prior is None or prior.seq != self.seq - 1 or prior.details.keys() != self.details.keys()
        for code in (symbol, *pins):
            if full:
                break
            before, after = prior.data["quotes"][code], self.data["quotes"][code]
            tail = self.details[code]["bars"]
            old = prior.details[code]["bars"]
            full = before["day"] != after["day"] or bool(
                old and len(tail) > 2 and old[-1][0] < tail[-2][0]
            )
        ledger = full or prior.data["paper"]["version"] != self.data["paper"]["version"]
        key = symbol, full, ledger, pins, sparks
        if key in self.cache:
            return self.cache[key]
        with self.lock:
            if key not in self.cache:
                detail = self.details[symbol]
                body = self.data.copy()
                limits = body["paper"].get("personal")
                if limits and "broker" not in body["paper"] and (limits["amount"] or limits["capital"]):
                    if tradable(symbol) and (ref := body["quotes"][symbol].get("ref")):
                        body["paperUpper"] = price_limits(ref, symbol)[1]
                if sparks and (points := self._sparks(None if full else prior)):
                    body["sparks"] = points
                if not full:
                    detail = {**detail, "bars": detail["bars"][-2:]}
                if not ledger:
                    body.pop("paper")
                if pins:
                    body["pinned"] = {
                        code: self.details[code]
                        if full
                        else {**self.details[code], "bars": self.details[code]["bars"][-2:]}
                        for code in pins
                        if full
                        or self.data["quotes"][code]["revision"]
                        != prior.data["quotes"][code]["revision"]
                        or any(
                            self.details[code][k] != prior.details[code][k]
                            for k in ("bids", "asks", "bookSecond")
                        )
                    }
                payload = encode(dict(seq=self.seq, symbol=symbol, full=full, detail=detail, **body))
                if len(self.cache) < 24:
                    self.cache[key] = payload
                return payload
            return self.cache[key]


class Engine:
    def __init__(
        self, symbols=None, *, source="demo", plugin=None, capacity=8192, feed=None, archive=None
    ):
        self.source = source
        self.markets = {sym: Market(sym, synthetic=source == "demo") for sym in (symbols or STOCKS)}
        self.symbols = {
            s: STOCKS[s][:2] if source == "demo" and s in STOCKS else (listed()[1][s][:2] if etf(s) else ("", "未分類"))
            for s in self.markets
        }
        self.anchor = tuple(self.markets)
        self.products = None
        self.unavailable = set()
        self._uses = {}
        self._held = None
        self.workspace = archive
        self.limit_scope = scope_key(source, False)
        self.limit_lock = Lock()
        self.inbox = Inbox(capacity)
        self.paper = Paper()
        self.ledger = self.paper
        self.saved_limits = self.paper.limits
        self.live = None
        self.market_clock = None
        self.history = None
        self._clock_info = None
        self.appearance = Appearance(archive)
        self.steamer = plugin if plugin is not None else Steamer()
        self.recorder = Recorder(archive, source) if archive and self.steamer.evaluate else None
        self.steamer.recorder = self.recorder
        self.feed = feed
        if source == "demo" and not feed:
            self.feed = DemoFeed(self.markets, self.publish)
            self.feed.seed(self.markets)
        self.closed = Event()
        self.readers = Condition()
        self.flash = FlashHub()
        self.links = Links(self.markets, self.readers)
        self.thread = Thread(target=self._worker, name="market-engine", daemon=True)
        self.frame = None
        self.seq = self.received = self.ignored = self.invalid = self.overflow = 0
        self.events = deque(maxlen=30)
        self.latency = deque(maxlen=8192)
        self.stats = {}
        self.last_stats = perf_counter_ns()
        self.last_received = 0
        self.previews = {}
        self.fatal = self.interrupted = ""
        self._ledger = None
        self._ledger_key = None

    def load_directory(self, store):
        """Preload names once. Create quote state only for symbols actually in use."""
        self.products = directory(self.anchor, self.symbols)
        key = store.bind(self.source, self.anchor)
        current = store.read(key)["current"]
        self.retain_missing(store.saved_codes(self.source, self.anchor))
        self._uses[None] = used_symbols(current)
        self.links = Links(self._uses[None], self.readers)
        self.links.symbols = self.symbols
        self._reconcile()

    def retain_missing(self, codes):
        """Register inactive saved references at startup or after an offline import."""
        missing = codes.difference(self.products["items"])
        self.unavailable = self.unavailable.union(missing)
        for s in missing:
            self.symbols[s] = ("商品檔未收錄", "已儲存")
            self.products["items"][s] = ("待確認", "已儲存", "", False, False, True)

    @property
    def quote_symbols(self):
        symbols = tuple(s for s in self.markets if s not in self.unavailable)
        if len(symbols) <= MAX_QUOTES or self.source == "demo":
            return symbols
        # Keep risk-bearing inventory and outstanding orders ahead of display
        # demand. Other names queue in stable insertion order until a slot opens.
        if self.live:
            priority = {p["symbol"] for p in self.live.positions.values()}
            priority.update(p["symbol"] for p in self.live.pending)
            priority.update(o["symbol"] for o in self.live.orders.values() if o["status"] in ACTIVE)
        else:
            priority = set(self.paper.held_symbols())
            priority.update(s for s, orders in self.paper.working.items() if orders)
        return tuple(sorted(symbols, key=lambda s: s not in priority))

    def orderable(self, symbol):
        return (symbol in self.symbols and symbol not in self.unavailable and tradable(symbol)
                and (self.source != "demo" or symbol in self.anchor or etf(symbol)))

    def _sdk_directory(self, api):
        from .superpy import contract_labels

        if self.products is None:
            self.symbols.update(contract_labels(api, self.markets))
            return
        labels = contract_labels(api, None)
        for code, values in labels.items():
            if code in self.symbols and values[0]:
                old = self.symbols[code]
                self.symbols[code] = values[0], old[1] if values[1] == "未分類" else values[1]
        self.products = directory(self.anchor, self.symbols, labels)
        saved, self.unavailable = self.unavailable, set()
        self.retain_missing(saved)
        for code in saved - self.unavailable:
            if code in self.markets:
                self.markets[code].blocked.clear()

    def use_quotes(self, owner, symbols=()):
        if self.products is None or self.closed.is_set():
            return
        use = QuoteUse(owner, tuple(dict.fromkeys(symbols)))
        if self.thread.ident is None:
            self._use(use)
        else:
            self.request(use)

    def _use(self, use):
        check(all(s in self.symbols for s in use.symbols), "商品檔無此代號")
        if self._uses.get(use.owner, ()) == use.symbols:
            return
        if use.symbols:
            self._uses[use.owner] = use.symbols
            self._uses.pop(None, None)  # startup demand is now held by the first view
        else:
            self._uses.pop(use.owner, None)
        self._reconcile()

    def _reconcile(self):
        # Only the engine writer mutates markets. No SDK I/O on this thread.
        required = dict.fromkeys(s for group in self._uses.values() for s in group)
        required.update(dict.fromkeys(self.steamer.subscribed))
        if self.source == "demo":
            required = dict.fromkeys((*self.anchor, *required))
            required.update(dict.fromkeys(self.paper.held_symbols()))
            required.update(dict.fromkeys(s for s, ids in self.paper.working.items() if ids))
        elif self.live:
            required.update(dict.fromkeys(p["symbol"] for p in self.live.positions.values()))
            required.update(dict.fromkeys(p["symbol"] for p in self.live.pending))
            required.update(dict.fromkeys(o["symbol"] for o in self.live.orders.values() if o["status"] in ACTIVE))
        else:
            required.update(dict.fromkeys(self.paper.held_symbols()))
            required.update(dict.fromkeys(s for s, orders in self.paper.working.items() if orders))
        self._held = (self.ledger.version, self.steamer.subscribed)
        if required.keys() == self.markets.keys():
            if self.source != "demo" and self.feed and len(required) > MAX_QUOTES:
                self._replace_quotes()
            return
        # A group switch can reorder the projection. Preserve queue positions
        # across adds/removals while demand exceeds the subscription capacity.
        if self.source != "demo" and max(len(self.markets), len(required)) > MAX_QUOTES:
            retained = dict.fromkeys(code for code in self.markets if code in required)
            retained.update(required)
            required = retained
        markets = {}
        for code in required:
            if code not in self.symbols:
                continue
            market = self.markets.get(code)
            if market is None:
                market = Market(code, synthetic=self.source == "demo")
                if self.source == "demo" and not etf(code):
                    market.blocked.update(tick="離線模式沒有此商品的合成行情", book="離線無五檔")
                elif code in self.unavailable:
                    market.blocked.update(tick="商品檔未收錄，已保留自選", book="尚無五檔")
            markets[code] = market
        if isinstance(self.feed, DemoFeed):
            self.feed.subscribe_funds(markets)
        self.markets = markets
        self._ledger_key = None
        if self.live:
            self.live.broker.track(s for s in markets if self.orderable(s))
        if self.source != "demo" and self.feed:
            self._replace_quotes()

    def _replace_quotes(self):
        symbols = self.quote_symbols
        self.feed.replace(symbols)
        if self.history:
            self.history.track(symbols)

    def attach_history(self, api):
        data = getattr(api, "Data", None)
        if self.source != "demo" and data is not None:
            self.history = History(data, clock=self.market_clock.timestamp if self.market_clock else time)

    def sync_clock(self, clock, progress):
        """Only called on a verified account, before binding the broker's trading day."""
        if self.source == "demo" or self.market_clock is not None:
            return
        self.market_clock = clock
        progress("正在比對公開時間源，僅校正工作台時間…")
        clock.start()
        clock.first_check.wait(2.4)
        info = clock.status()
        if info["offsetMs"] is None:
            progress("尚未取得一致的校時結果，先採電腦時間。")
        else:
            progress(f"已校時（{info['sources']} 個來源），工作台校正 {info['offsetMs'] / 1000:+.3f} 秒。")

    def configure_paper(self, api, sdk, account, label):
        """Only called after the account and branch have been verified at login."""
        self.limit_scope = scope_key(self.source, False, account)
        self._sdk_directory(api)

    def enable_live(self, api, sdk, account, label):
        from .broker import Broker
        from .live import LiveLedger

        check(
            self.source == "superpy-readonly" and not self.thread.is_alive() and self.live is None,
            "實單模式只能在正式行情登入並選帳時啟用",
        )
        if self.products is not None:
            self._sdk_directory(api)
        options = {}
        if self.market_clock:
            options["wall"] = lambda: datetime.fromtimestamp(self.market_clock.timestamp(), TAIPEI)
        broker = Broker(api, sdk, account, [s for s in self.markets if self.orderable(s)],
                        on_report=self.inbox.report, **options)
        if self.products is not None:
            broker.inventory_symbols = frozenset(self.symbols).difference(self.unavailable)
        self.limit_scope = scope_key(self.source, True, account)
        self.live = LiveLedger(broker, label, saved_limits=lambda: self.saved_limits)
        self.ledger = self.live
        self.paper = None

    def publish(self, e):
        return self.inbox.offer(e)

    def start(self):
        self.saved_limits = self.ledger.limits = preferences(self.workspace, self.limit_scope)
        if self.recorder:
            self.recorder.start()
        self.steamer.start()
        if self.live:
            self.live.broker.start()
        self._publish(perf_counter_ns())
        self.thread.start()
        if self.feed:
            self.feed.start()
        if self.history:
            self.history.start(self.quote_symbols)

    def close(self):
        if self.closed.is_set():
            return
        self.closed.set()
        self.inbox.close()
        self.flash.wake()
        with self.readers:
            self.readers.notify_all()
        try:
            if self.history:
                self.history.close()
            if self.live:
                self.live.broker.close()
            if self.feed:
                self.feed.close()
        finally:
            if self.market_clock:
                self.market_clock.close()
            if self.thread.is_alive():
                self.thread.join(3)
            self.steamer.close()
            if self.recorder:
                self.recorder.close()

    def wait_frame(self, last, timeout=2, *, links=None):
        with self.readers:
            self.readers.wait_for(
                lambda: (
                    self.closed.is_set()
                    or self.frame is not last
                    or (links is not None and links is not self.links.current)
                ),
                timeout,
            )
            return self.frame

    def request(self, data, timeout=2):
        command = Command(data, Future())
        if not self.thread.is_alive() or not self.inbox.offer(command):
            raise RuntimeError("工作台忙碌或已停止，指令未排入")
        try:
            result = command.result.result(timeout=timeout)
        except TimeoutError:
            if command.result.cancel():
                raise RuntimeError("指令等待逾時，尚未執行") from None
            raise RuntimeError("指令結果未明，請先核對紀錄，勿重複執行") from None
        # The market writer has already accepted the whole batch. Persist the
        # reusable inputs off that thread, and never retry an active rule on I/O failure.
        if isinstance(data, ApprovedAlerts) or (type(data) is dict and data.get("op") == "add_card"):
            result = dict(result, saved=False)
            if self.recorder:
                try:
                    self.recorder.notices.save_rules(data.cards if isinstance(data, ApprovedAlerts) else (data,))
                    result["saved"] = True
                except (OSError, sqlite3.Error, ValueError):
                    pass
        return result

    def save_limits(self, obj, retired):
        """Serialize saves off the market thread. A published snapshot is immutable."""
        with self.limit_lock:
            check(not retired.is_set() and not self.closed.is_set(), "視窗已關閉")
            update = self.saved_limits.updated(obj, self.live is not None)
            if update is self.saved_limits:
                return update.snapshot()
            self.saved_limits = preferences(self.workspace, self.limit_scope, update)
            self.inbox.report()
            return update.snapshot()

    def _sync_limits(self):
        # The sole ledger owner adopts saved preferences before the next command.
        limits = self.saved_limits
        if self.ledger.limits is limits:
            return False
        self.ledger.limits = limits
        self.ledger.version += 1
        self.previews = {
            k: p for k, p in self.previews.items() if p[1]["op"] not in ("new", "replace")
        }
        return True

    def _record(self, message):
        if not self.events or self.events[0][1] != message:
            self.events.appendleft((int(time() * 1000), message))

    def _notice(self, e):
        if self.history and e.kind == "recover":
            codes = e.affected if e.affected is not None else self.quote_symbols
            self.history.request([s for s in codes if s in self.history.cache], refresh=True)
        if self.history and e.kind == "logout":
            self.history.closed.set()
            self.history.wake.set()
        if e.affected is not None and e.kind in ("disconnect", "recover"):
            self._record(e.message)
            for symbol in e.affected:
                m = self.markets.get(symbol)
                if not m:
                    continue
                if self.recorder:
                    self.recorder.gap(symbol)
                m.break_stream("行情中斷")
                m.blocked.update(tick=e.message, book=e.message)
                self.steamer.gap("行情中斷，請核對後重新建立", symbol)
                if self.paper:
                    self.paper.expire(symbol)
            if self.live:
                self.live.interrupt()
                self.previews.clear()
                self.flash.policy = dict(revision=self.flash.policy["revision"] + 1, confirm=True)
            return
        if e.unconfirmed:
            # A genuine callback may reach the writer before the SDK's subscription list updates.
            market = self.markets.get(e.symbol)
            if market is None or (e.stream not in market.blocked and getattr(market, e.stream, None)):
                return
        if self.recorder:
            if e.kind in ("gap", "logout", "disconnect", "recover"):
                self.recorder.gap()
            elif e.kind in ("hold", "invalid"):
                self.recorder.gap(e.symbol)
        if e.kind in ("hold", "invalid"):
            if e.kind == "invalid":
                self.invalid += 1
            if e.symbol in self.markets:
                self.markets[e.symbol].blocked[e.stream] = e.message
                if e.stream == "tick":
                    self.markets[e.symbol].break_stream("逐筆中斷")
                if e.kind == "invalid" and e.stream == "tick":
                    self.steamer.gap(e.message, e.symbol)
            return
        self._record(e.message)
        if e.kind in ("gap", "logout"):
            self.fatal = e.message + "，請重開工作台"
        if e.kind in ("gap", "logout", "disconnect", "recover"):
            self.interrupted = e.message if e.kind == "disconnect" else ""
            for m in self.markets.values():
                if m.symbol in self.unavailable:
                    continue
                m.break_stream("行情中斷")
                m.blocked.update(tick="等待新逐筆成交", book="等待新五檔")
            self.steamer.gap("行情中斷，請核對後重新建立")
            if self.live:
                self.live.interrupt()
                self.previews.clear()
                self.flash.policy = dict(revision=self.flash.policy["revision"] + 1, confirm=True)
            else:
                # No local orders cross an unobserved period.
                for symbol in self.markets:
                    self.paper.expire(symbol)

    def _apply(self, e):
        if isinstance(e, Notice):
            self._notice(e)
            return
        m = self.markets.get(e.symbol)
        if not m or self.interrupted or e.symbol in self.unavailable:
            self.ignored += 1
            return
        if m.day and e.day > m.day:
            if self.recorder:
                self.recorder.gap(e.symbol)
            if self.paper:
                self.paper.expire(e.symbol)
            else:
                self.live.interrupt()
                self.previews.clear()
            self.steamer.gap("交易日已變更", e.symbol)
        before = m.tick
        if not m.apply(e):
            self.ignored += 1
            return
        trade = isinstance(e, Tick)
        if (self.history and trade and before and e.day == before.day and
                e.total - before.total != e.qty and e.symbol in self.history.cache):
            self.history.request((e.symbol,), refresh=True)
        if not self.fatal:
            mark = (
                self.recorder.observe(m, trade, e.received, e.symbol in self.steamer.recording)
                if self.recorder
                else None
            )
            if trade and self.steamer.subscribed:
                self.steamer.submit(e, mark)
            if self.paper and self.paper.working.get(e.symbol):
                self.paper.advance(m, trade, perf_counter_ns())
        self.received += 1
        self.latency.append(perf_counter_ns() - e.received)

    def _check_overflow(self):
        if self.overflow != self.inbox.dropped:
            if not self.overflow:
                self._notice(Notice("gap", message="本機行情佇列溢位"))
            self.overflow = self.inbox.dropped

    @property
    def blocked(self):
        if self.source == "demo" and self.feed.second >= CLOSE:
            return "模擬行情已收盤，請重新啟動"
        return self.fatal or self.interrupted

    def _check_card(self, data):
        check(not self.blocked, self.blocked)
        check(type(data.get("symbol")) is str and data["symbol"] not in self.unavailable,
              "商品檔未收錄，無法啟用訊號")
        if self.products is not None and self.source == "demo":
            check(data.get("symbol") in self.anchor or etf(data["symbol"]), "此商品未提供合成行情")

    def _command(self, data):
        self._sync_limits()
        if isinstance(data, QuoteUse):
            return self._use(data)
        if isinstance(data, ApprovedAlerts):
            check(not data.retired.is_set(), "視窗已關閉")
            for spec in data.cards:
                self._check_card(spec)
            return self.steamer.add_many(data.cards, self.markets, data.record, data.mcp_read)
        if isinstance(data, FlashAction):
            result = data.run(self.flash, self.ledger, self.markets, perf_counter_ns(), self.blocked)
            if data.data.get("op") == "submit":
                # Capture the committed version on the sole writer. The HTTP
                # reader projects only the ticket's symbol after the wakeup.
                data.snapshot = self._paper()
            return result
        check(type(data) is dict, "需要 JSON 物件")
        op = data.get("op")
        now = perf_counter_ns()
        if op == "refresh_account" and self.live:
            return self.live.refresh()
        if op == "speed":
            speed = data.get("speed")
            check(
                self.source == "demo" and type(speed) is int and speed in (0, 1, 4, 16),
                "僅合成行情支援指定速度",
            )
            check(self.feed.second < CLOSE, "模擬行情已收盤")
            self.feed.speed = speed
            return {"speed": speed}
        if op == "add_card":
            self._check_card(data)
            return self.steamer.add(data, self.markets)
        if op == "remove_card":
            return self.steamer.remove(data.get("id"))
        if op == "preview":
            plan = data.get("intent")
            check(type(plan) is dict, "請提供操作內容")
            plan = self.ledger.prepare(plan, self.markets, now, self.blocked)
            self.previews = {k: p for k, p in self.previews.items() if p[0] > now}
            check(len(self.previews) < 128, "待確認項目過多，請稍後再試")
            token = secrets.token_urlsafe(24)
            self.previews[token] = (now + 30_000_000_000, plan, data.get("_view"))
            return dict(token=token, plan=plan)
        if op == "confirm":
            token = data.get("token")
            check(isinstance(token, str), "缺少確認識別碼")
            item = self.previews.get(token)
            check(item and item[2] == data.get("_view"), "請回到原視窗重新確認")
            del self.previews[token]
            check(item and item[0] > now, "預覽已失效，請重新確認")
            if self.live:
                retired = data.get("_retired")
                check(isinstance(retired, Event), "請從已登入的桌面視窗操作")
                return self.live.commit(
                    item[1],
                    self.markets,
                    now,
                    self.blocked,
                    valid=lambda: not retired.is_set() and not self.closed.is_set(),
                )
            return self.paper.commit(item[1], self.markets, now, self.blocked)
        raise ValueError("未知的操作")

    def _worker(self):
        _prefer_market_worker()
        self._run()

    def _run(self):
        deadline = perf_counter_ns() + FRAME_NS
        compact = 0
        last_policy = None
        last_version = None
        dirty = False
        ended = False
        while not self.closed.is_set():
            wake = min(deadline, compact) if compact and self.flash.channels else deadline
            batch = self.inbox.take(max(0, (wake - perf_counter_ns()) / 1e9))
            self._check_overflow()
            if self._sync_limits():
                dirty = True
            if self.live and self.live.drain():
                dirty = True
            for event in batch:
                if isinstance(event, Command):
                    future = event.result
                    if not future.set_running_or_notify_cancel():
                        continue
                    try:
                        self._check_overflow()
                        future.set_result(self._command(event.data))
                    except ValueError as exc:
                        future.set_exception(exc)
                    except Exception:
                        self._notice(Notice("gap", message="指令處理異常"))
                        future.set_exception(RuntimeError("執行結果未明，請先核對紀錄"))
                else:
                    try:
                        self._apply(event)
                    except Exception:
                        self._notice(Notice("gap", message="資料處理異常"))
                dirty = True
            if self.products is not None and (
                self._held[0] != self.ledger.version or self._held[1] is not self.steamer.subscribed
            ):
                self._reconcile()
                dirty = True
            now = perf_counter_ns()
            if self.source == "demo" and not ended and self.feed.second >= CLOSE:
                ended = True
                self._notice(Notice("gap", message="合成行情已收盤"))
            if self.flash.channels and (
                now >= compact
                or last_version != self.ledger.version
                or self.flash.policy is not last_policy
            ):
                before = self.flash.seq
                last_policy = self.flash.policy
                # A reply can prime _paper() before the feed has sent it.
                last_version = self.ledger.version
                self.flash.publish(
                    self.markets,
                    now,
                    self.blocked,
                    self._paper(),
                    int(time() * 1000),
                    self.appearance.current,
                    self._clock_info,
                )
                # An empty check must not consume a quote slot. When caught up,
                # wait for input or the main heartbeat, never spin on an old deadline.
                compact = now + INTERVAL_NS if before != self.flash.seq else 0
            if now >= deadline:
                if dirty or now - self.last_stats >= STATS_NS:
                    self._publish(now)
                    dirty = False
                deadline = now + FRAME_NS

    def _paper(self):
        if self._ledger_key != self.ledger.version:
            self._ledger = self.ledger.snapshot(self.markets)
            self._ledger_key = self.ledger.version
        return self._ledger

    def _chart_clock(self):
        if self.blocked:
            return None
        if self.source == "demo":
            return DAY, self.feed.second // 60
        instant = self.market_clock.timestamp() if self.market_clock else time()
        local = datetime.fromtimestamp(instant, TAIPEI)
        minute = local.hour * 60 + local.minute
        if minute < OPEN // 60:
            return None
        return local.strftime("%Y%m%d"), min(minute, CLOSE // 60)

    def _publish(self, now):
        self.seq += 1
        span = now - self.last_stats
        if span >= STATS_NS or not self.stats:
            if self.market_clock:
                self._clock_info = self.market_clock.status()
            self.stats = dict(
                latency=distribution(self.latency),
                rate=round((self.received - self.last_received) * 1e9 / max(span, 1)),
            )
            self.last_received, self.last_stats = self.received, now
        metrics = dict(
            self.stats,
            received=self.received,
            ignored=self.ignored,
            invalid=self.invalid,
            backlog=len(self.inbox.items),
            capacity=self.inbox.capacity,
            peak=self.inbox.highwater,
            dropped=self.inbox.dropped,
        )
        if isinstance(self.feed, SuperPyFeed):
            subscriptions = self.feed.status()
            subscriptions.update(
                ticks=sum(m.tick is not None and "tick" not in m.blocked for m in self.markets.values()),
                books=sum(m.book is not None and "book" not in m.blocked for m in self.markets.values()),
            )
            metrics["subscriptions"] = subscriptions
        chart_clock = self._chart_clock()
        quotes = {s: m.summary(now, chart_clock=chart_clock) for s, m in self.markets.items()}
        if self.history:
            if self.history.day and span >= STATS_NS:
                self.history.advance(self.quote_symbols)
            for symbol, snapshot in self.history.snapshots.items():
                q = quotes.get(symbol)
                if q and not q["price"] and (not q["day"] or q["day"] == snapshot["day"]):
                    # Deliberately outside the actual quote, ledger and market object.
                    q["snapshot"] = snapshot
                    if (chart_clock and chart_clock[0] == snapshot["day"] and
                            "tick" not in self.markets[symbol].blocked):
                        q["chartMinute"] = chart_clock[1]
        data = dict(
            quotes=quotes,
            source=self.source,
            speed=self.feed.speed if self.source == "demo" else None,
            issue=self.blocked,
            stats=metrics,
            events=tuple(self.events),
            paper=self._paper(),
            flashPolicy=self.flash.policy,
            theme=self.appearance.current,
            marketClock=self._clock_info,
            steamer=self.steamer.snapshot(),
            sent=int(time() * 1000),
        )
        frame = Frame(self.seq, data, {s: m.detail() for s, m in self.markets.items()})
        with self.readers:
            self.frame = frame
            self.readers.notify_all()
