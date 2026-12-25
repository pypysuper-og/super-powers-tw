"""SuperPy 2.1.4 market data only. No credentials over HTTP and no order API."""

import getpass
import math
import sys
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from threading import Event, Thread
from time import perf_counter_ns, time

from .accounts import connect_account, quiet_sdk
from .instruments import SYMBOL, QUOTE_LINES, QUOTES_PER_LINE, MAX_QUOTES
from .market import Book, Notice, Tick

TAIPEI = timezone(timedelta(hours=8))


@lru_cache(maxsize=32)
def stamp(s):
    if type(s) is not str or len(s) != 14 or not s.isascii() or not s.isdigit():
        raise ValueError
    dt = datetime(
        int(s[:4]), int(s[4:6]), int(s[6:8]), int(s[8:10]), int(s[10:12]), int(s[12:14]), tzinfo=TAIPEI
    )
    return s[:8], dt.hour * 3600 + dt.minute * 60 + dt.second, dt.timestamp()


def cents(x):
    if type(x) not in (float, int) or not math.isfinite(x) or not -(10**6) <= x <= 10**6:
        raise ValueError
    n = round(x * 100)
    if abs(n - x * 100) > 0.00001:
        raise ValueError
    return n


def size(x):
    if type(x) not in (float, int) or not 0 <= x <= 10**12 or int(x) != x:
        raise ValueError
    return int(x)


def levels(px, qty, reverse):
    if not 0 <= len(px) == len(qty) <= 5:
        raise ValueError
    rows = []
    for p, q in zip(px, qty, strict=True):
        price, amount = cents(p), size(q)
        if price < 0 or (not price and amount):
            raise ValueError
        if not amount:
            continue
        if rows and (rows[-1][0] <= price if reverse else rows[-1][0] >= price):
            raise ValueError
        rows.append((price, amount))
    return tuple(rows)


class QuoteBridge:
    """Snapshot SDK values in the callback. Never retain a mutable SDK facade."""

    def __init__(self, symbols, publish, *, wall=time, clock=None):
        self.symbols = frozenset(symbols)
        self.publish = publish
        self.wall = clock.timestamp if clock else wall
        self.clock = clock
        self._skewed = set()
        self.closed = Event()
        self.recover = Event()
        self.wake = Event()
        self.interrupted = Event()
        self.reconnected = Event()
        self.logged_out = Event()
        self.rejected = Event()
        self.draining = Event()

    def on_tick(self, data):
        self._receive(data, "tick")

    def on_book(self, data):
        self._receive(data, "book")

    def _receive(self, data, stream):
        received = perf_counter_ns()
        if self.closed.is_set() or self.logged_out.is_set() or self.interrupted.is_set():
            return
        symbol = ""
        try:
            symbol = data.symbol
            if not isinstance(symbol, str) or symbol not in self.symbols or data.odd_lot != 0:
                return
            if data.simtrade != 0 or data.suspend != 0:
                self.publish(Notice("hold", symbol, "暫停交易" if data.suspend else "試撮中", stream))
                return
            day, second, ts = stamp(data.datetime)
            age = self.wall() - ts
            if not -3 <= age <= 15:
                if self.clock:
                    if symbol in self._skewed:
                        self.clock.request_check()
                    self._skewed.add(symbol)
                self.publish(Notice("hold", symbol, "來源時間偏差，請核對時鐘及行情", stream))
                return
            self._skewed.discard(symbol)
            if stream == "tick":
                p = cents(data.close)
                qty, total = size(data.volume), size(data.total_volume)
                ref = p - cents(data.price_chg)
                opening, high, low = cents(data.open), cents(data.high), cents(data.low)
                if p <= 0 or ref <= 0 or qty <= 0 or qty > total or min(opening, high, low) < 0:
                    raise ValueError
                item = Tick(symbol, day, second, p, qty, total, ref, opening, high, low, received)
            else:
                bids = levels(data.bid_prices, data.bid_volumes, True)
                asks = levels(data.ask_prices, data.ask_volumes, False)
                if (bids and asks and bids[0][0] >= asks[0][0]) or not (bids or asks):
                    raise ValueError
                item = Book(symbol, day, second, bids, asks, received)
        except Exception:
            self.publish(
                Notice("invalid", symbol if isinstance(symbol, str) else "", "行情格式異常", stream)
            )
            return
        self.publish(item)

    def on_event(self, event):
        if self.closed.is_set() or self.logged_out.is_set():
            return
        raw = getattr(event, "event_code", "")
        code = str(getattr(raw, "value", raw)).removeprefix("EVENT_")
        # v2.1.4 also reports DISCONNECTED when we unsubscribe the last
        # topic. An idle slot must not consume an outage recovery attempt.
        if not self.symbols or (self.draining.is_set() and code in ("DISCONNECTED", "MANUAL_DISCONNECT")):
            return
        if code in (
            "DISCONNECTED",
            "MANUAL_DISCONNECT",
            "RECONNECTING",
            "HEARTBEAT_TIMEOUT",
            "WS_ERROR",
            "WS_TIMEOUT",
            "RECONNECT_FAILED",
            "RECONNECT_MAX_REACHED",
        ):
            self.interrupted.set()
            self.publish(Notice("disconnect", message="行情中斷，等待重連與新報價"))
            # 2.1.4 disables automatic reconnect for Quote. Re-subscribe from
            # the control worker only, after SDK websocket cleanup, never here.
            if code == "DISCONNECTED":
                self.recover.set()
                self.wake.set()
        elif code == "RECONNECTED":
            if self.interrupted.is_set():
                self.reconnected.set()
                self.recover.set()
                self.wake.set()
        elif code in ("DROPPED_MESSAGE", "CALLBACK_EXCEPTION", "DATA_ERROR"):
            self.publish(Notice("gap", message="SDK 回報行情缺口"))
        elif code in ("SUBSCRIBE_FAIL", "BACKPRESSURE", "CALLBACK_SLOW", "NO_DATA_TIMEOUT"):
            if code == "SUBSCRIBE_FAIL":
                response = getattr(event, "respond_code", "")
                if getattr(response, "value", response) == "S003":
                    self.rejected.set()  # Do not replay the same over-quota batch.
                info = getattr(event, "info", None)
                label = info.get("subscription_id", "") if isinstance(info, dict) else ""
                if isinstance(label, str):
                    topic, _, symbol = label.rpartition(".TWStock.")
                    stream = {"qtTickv1": "tick", "qtBidAskv1": "book"}.get(topic)
                    if stream and symbol in self.symbols:
                        self.publish(Notice("hold", symbol, "訂閱失敗，請核對權限或額度", stream))
            self.publish(
                Notice(
                    "warning",
                    message={
                        "SUBSCRIBE_FAIL": "部分訂閱失敗，請檢查權限或訂閱額度",
                        "BACKPRESSURE": "SDK 回報資料積壓",
                        "CALLBACK_SLOW": "SDK 回報回呼過慢",
                        "NO_DATA_TIMEOUT": "行情等待逾時",
                    }[code],
                )
            )

    def on_disconnect(self):
        if not self.closed.is_set():
            self.logged_out.set()
            self.publish(Notice("logout", message="登入連線已中斷，請重新啟動並登入"))


class _QuoteLine:
    """One SDK Quote connection. The feed owns the worker and the only login."""

    def __init__(self, api, index, publish, wall, clock):
        self.api, self.index = api, index
        self.quote = None
        self.symbols = ()
        self.requested = set()
        self.attempts = 0
        self.bridge = QuoteBridge((), self._scoped, wall=wall, clock=clock)
        self.publish = publish
        self.submitted = frozenset()
        self.ready = False

    def _scoped(self, item):
        if isinstance(item, Notice) and item.kind in ("disconnect", "recover"):
            if not self.symbols:
                return
            item = replace(item, affected=self.symbols, message=f"行情連線 {self.index + 1} · {item.message}")
        self.publish(item)

    def bind(self):
        if self.quote is None:
            manager = self.api.Quote
            # In 2.1.4 the default manager delegates to [0]. Accessing another
            # index initializes a separate connection under the same login.
            self.quote = manager[self.index] if self.index else manager
        q, b = self.quote, self.bridge
        q.set_cb_event(b.on_event)
        q.set_cb_tick(b.on_tick)
        q.set_cb_bidask(b.on_book)
        self.ready = True

    def _labels(self):
        try:
            rows = self.quote.get_subscriptions()
            if isinstance(rows, (list, tuple, set)) and all(isinstance(s, str) for s in rows):
                return set(rows)
        except Exception:
            pass
        return None

    def _sync(self):
        q, b = self.quote, self.bridge
        desired = self.symbols
        removed = self.requested.difference(desired)
        streams = (("tick", "qtTickv1.TWStock.", q.subscribe_tick),
                   ("book", "qtBidAskv1.TWStock.", q.subscribe_bidask))
        if removed and not self.requested.intersection(desired):
            b.draining.set()
        try:
            self._remove(removed, streams)
        finally:
            b.draining.clear()
        if b.interrupted.is_set() or b.rejected.is_set():
            return
        self._add(desired, streams)

    def _remove(self, removed, streams):
        q, b = self.quote, self.bridge
        if removed:
            known = self._labels()
            for symbol in sorted(removed):
                for _, prefix, _ in streams:
                    if b.closed.is_set() or b.logged_out.is_set() or b.interrupted.is_set():
                        return
                    label = prefix + symbol
                    if known is not None and label not in known:
                        continue
                    try:
                        q.unsubscribe(label)
                    except Exception:
                        b.publish(Notice("warning", message=symbol + " 取消訂閱未確認，請查看行情額度"))
                self.requested.discard(symbol)

    def _add(self, desired, streams):
        b = self.bridge
        added = []
        for symbol in desired:
            if b.rejected.is_set():
                return
            if symbol in self.requested or symbol not in b.symbols:
                continue
            self.requested.add(symbol)
            for stream, prefix, subscribe in streams:
                if (b.closed.is_set() or b.logged_out.is_set() or b.interrupted.is_set()
                        or b.rejected.is_set()):
                    return
                try:
                    subscribe(symbol, odd_lot=False)
                    added.append((symbol, stream, prefix + symbol))
                except Exception:
                    b.publish(Notice("hold", symbol, "訂閱失敗，請核對權限或額度", stream))
                    b.publish(Notice("warning", message=symbol + " 部分訂閱失敗"))
        # v2.1.4 can print a rejection and return None, just as it does on success.
        # Do not treat a submitted request as a quote. A later real callback clears the hold.
        if added and not b.interrupted.is_set():
            known = self._labels()
            if known is not None:
                for symbol, stream, label in added:
                    if label not in known:
                        b.publish(Notice("hold", symbol, "訂閱尚未確認，請核對商品、權限或額度",
                                         stream, unconfirmed=True))

    def update(self):
        b = self.bridge
        if b.closed.is_set() or b.logged_out.is_set():
            return
        if not self.symbols and not self.requested:
            return
        if b.recover.is_set():
            b.reconnected.wait(0.35)
            b.recover.clear()
            b.reconnected.clear()
            if b.closed.is_set() or b.logged_out.is_set():
                return
            if self.attempts >= 2 or b.rejected.is_set():
                b.publish(Notice("disconnect", message="訂閱額度不足或已達重訂上限，請核對行情連線"))
                return
            self.attempts += 1
            self.ready = False
            self.requested.clear()
            self.submitted = frozenset()
            b.publish(Notice("recover", message="重新訂閱中，等待逐筆與五檔"))
            b.interrupted.clear()
        if b.interrupted.is_set():
            return
        try:
            if not self.ready:
                self.bind()
            self._sync()
            self.submitted = frozenset(self.requested)
        except Exception:
            b.interrupted.set()
            b.publish(Notice("disconnect", message="行情連線初始化失敗，請核對權限與可用連線"))


class SuperPyFeed:
    def __init__(self, api, symbols, publish, *, wall=time, clock=None):
        self.api, self.publish = api, publish
        self.lines = [_QuoteLine(api, i, publish, wall, clock) for i in range(QUOTE_LINES)]
        self.bridge = self.lines[0].bridge
        for line in self.lines[1:]:
            line.bridge.closed = self.bridge.closed
            line.bridge.logged_out = self.bridge.logged_out
            line.bridge.wake = self.bridge.wake
        self.thread = Thread(target=self._control, name="superpy-subscriptions", daemon=True)
        self.symbols = ()
        self.waiting = ()
        self.replace(symbols)

    def start(self):
        self.api.set_disconnect_cb(self.bridge.on_disconnect)
        self.bridge.wake.clear()
        for line in self.lines:
            line.update()
        self.thread.start()

    def replace(self, symbols):
        # Preserve assignments when changing list order or removing a single
        # name. Fill free slots before opening an additional SDK connection.
        desired = tuple(dict.fromkeys(symbols))
        if desired == self.symbols:
            return
        self.symbols = desired
        chosen = dict.fromkeys(desired[:MAX_QUOTES])
        plan = [[s for s in line.symbols if s in chosen] for line in self.lines]
        assigned = {s for entry in plan for s in entry}
        for s in chosen:
            if s not in assigned:
                next(entry for entry in plan if len(entry) < QUOTES_PER_LINE).append(s)
        for line, entry in zip(self.lines, plan):
            if line.symbols == tuple(entry):
                continue
            line.symbols = tuple(entry)
            line.bridge.symbols = frozenset(entry)
        previous = set(self.waiting)
        self.waiting = desired[MAX_QUOTES:]
        for s in previous.intersection(chosen):
            self.publish(Notice("hold", s, "等待逐筆成交", "tick", unconfirmed=True))
            self.publish(Notice("hold", s, "等待五檔", "book", unconfirmed=True))
        for s in self.waiting:
            if s in previous:
                continue
            for stream in ("tick", "book"):
                self.publish(Notice("hold", s, f"超過 {MAX_QUOTES} 檔，等待可用訂閱名額", stream))
        self.bridge.wake.set()

    def status(self):
        lines = [len(line.submitted.intersection(line.bridge.symbols))
                 if not line.bridge.interrupted.is_set() else 0 for line in self.lines]
        return dict(requested=sum(lines), lines=lines, waiting=len(self.waiting), capacity=MAX_QUOTES)

    def _control(self):
        b = self.bridge
        while not b.closed.is_set() and not b.logged_out.is_set():
            b.wake.wait()
            b.wake.clear()
            for line in self.lines:
                line.update()

    def close(self):
        if self.bridge.closed.is_set():
            return
        self.bridge.closed.set()
        self.bridge.wake.set()
        for line in self.lines:
            line.bridge.reconnected.set()
        if self.thread.is_alive():
            self.thread.join()
        with quiet_sdk():
            try:
                for line in self.lines:
                    if line.quote is not None:
                        try:
                            line.quote.unsubscribe_all()
                        except Exception:
                            self.publish(Notice("warning", message="部分行情連線取消訂閱未確認"))
            finally:
                self.api.logout()


def contract_labels(api, symbols):
    """Read public instrument metadata only. No price or trading authority is inferred."""
    try:
        with quiet_sdk():
            table = api.Order.contract("dic")
        return instrument_labels(table, symbols)
    except Exception:
        # Unavailable reference data must not mask working quote subscriptions.
        return {}


def instrument_labels(table, symbols):
    result = {}
    if not isinstance(table, dict):
        return result
    for symbol in table if symbols is None else symbols:
        if not isinstance(symbol, str) or not SYMBOL.fullmatch(symbol):
            continue
        item = table.get(symbol)
        if item is None:
            continue

        def field(key):
            value = item.get(key) if isinstance(item, dict) else getattr(item, key, None)
            if not isinstance(value, str):
                return ""
            # Taiwan security names sometimes contain an ideographic space for alignment.
            value = value.replace("\u3000", " ").strip()
            if (not value.isprintable() or len(value) > 64 or value.lower() in ("nan", "none", "null")
                    or any(c in value for c in "<>&\"'")):
                return ""
            return value

        if field("symbol") == symbol and field("market").lower() in ("tse", "otc", "twse", "tpex"):
            result[symbol] = (field("name"), field("category") or field("sub_category") or "未分類")
    return result


def login(source, *, verified=None):
    if source not in ("superpy-sim", "superpy-readonly"):
        raise ValueError("未知的行情來源")
    if not sys.stdin.isatty():
        raise RuntimeError("請從互動式終端機啟動 SuperPy，不能由管線讀取登入資料")
    simulation = source == "superpy-sim"
    print("SuperPy 測試環境" if simulation else "注意，將登入 SuperPy 正式環境，只訂閱行情。")
    print("所有委託均在本機模擬。SDK 可能自行記錄連線資訊，請保護本機紀錄。")
    required = "SIM" if simulation else "READONLY"
    if input(f"確認登入請輸入 {required}，其他輸入取消 > ").strip() != required:
        raise RuntimeError("已取消登入")

    def credentials():
        return getpass.getpass("身分證字號（隱藏輸入） > "), getpass.getpass("密碼（隱藏輸入） > ")

    def choose(labels):
        print("設定帳號會啟用 SDK 的委託、帳務模組並補檔，工作台只使用加值行情。")
        for i, label in enumerate(labels, 1):
            print(f"{i}. {label}")
        answer = input("輸入證券帳號序號，留白取消 > ").strip()
        return int(answer) - 1 if answer.isdecimal() and len(answer) < 5 else None

    api, _ = connect_account(
        source, credentials, choose, lambda s: print(s, flush=True), verified=verified
    )
    return api
