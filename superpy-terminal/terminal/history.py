"""Read-only SuperPy Data projections. Nothing here is an executable quote."""

from collections import OrderedDict, deque
from datetime import datetime
import math
import re
from threading import Event, Lock, Thread
from time import monotonic, time

from .demo import CLOSE, OPEN
from .instruments import MAX_QUOTES, QUOTES_PER_LINE
from .superpy import TAIPEI, cents, stamp

LATEST = "取得即時分K(最後交易日)"
HISTORY = "取得歷史1分K(指定日期前5天)"
TRADES = "取得今日即時成交明細(含五檔報價)"
FIRST, LAST = OPEN // 60, CLOSE // 60


def _records(table):
    # Avoid copying an entire busy day's tick dataframe to a list of dicts.
    if isinstance(table, (list, tuple)):
        yield from table
    elif hasattr(table, "itertuples"):
        columns = tuple(str(c).strip() for c in table.columns)
        for cells in table.itertuples(index=False, name=None):
            yield dict(zip(columns, cells))


def _whole(value):
    number = float(value)
    if isinstance(value, bool) or not math.isfinite(number) or not 0 <= number < 2**53 or not number.is_integer():
        raise ValueError
    return int(number)


def _price(value):
    if isinstance(value, bool):
        raise ValueError
    px = cents(float(value))
    if px <= 0:
        raise ValueError
    return px


def _day_time(row, trade=False):
    moment = row.get("datetime")
    if isinstance(moment, datetime):
        if moment.tzinfo:
            moment = moment.astimezone(TAIPEI)
        return moment.strftime("%Y%m%d"), moment.hour * 3600 + moment.minute * 60 + moment.second
    if moment is not None:
        digits = re.sub(r"\D", "", str(moment))
        if len(digits) >= 12:
            return stamp((digits + "00")[:14])[:2]
    source = str(row.get("日期", row.get("成交日期", "")))
    day = re.sub(r"\D", "", source)[:8]
    value = row.get("成交時間", row.get("時間")) if trade else row.get("hhmm")
    digits = re.sub(r"[:.]", "", str(value).split(".")[0].strip())
    if trade:
        digits = digits.zfill(6) if len(digits) <= 6 else digits[:6]
    else:
        digits = digits.zfill(4) + "00"
    return stamp(day + digits)[:2]


def _same_symbol(row, symbol):
    code = row.get("symbol", row.get("股票代號", row.get("代號")))
    return code is None or str(code).strip().upper() == symbol


def minute_rows(table, symbol, today, minute, *, ending):
    """Map Data end labels and five-day start labels onto local minute opens."""
    rows = {}
    for row in _records(table):
        try:
            if not _same_symbol(row, symbol):
                continue
            day, second = _day_time(row)
            at = second // 60
            if day > today or second % 60 or not FIRST <= at <= LAST:
                continue
            if ending:
                if at == FIRST:
                    continue
                # The last label includes the closing auction. Keep its close
                # at 13:30 distinct from continuous-trading 13:29 observations.
                if at < LAST:
                    at -= 1
            if day == today and at > minute:
                continue
            o, h, l, c = (_price(row[k]) for k in ("開盤價", "最高價", "最低價", "收盤價"))
            volume = _whole(row["成交量"])
            if not volume or not l <= min(o, c) <= max(o, c) <= h:
                continue
            rows.setdefault(day, {})[at] = (at, o, h, l, c, volume)
        except (KeyError, TypeError, ValueError, OverflowError, AttributeError):
            continue
    return rows


def trade_rows(table, symbol, today, now):
    """Only accept dated, sequenced regular trades. Never infer a historical side."""
    rows = {}
    for row in _records(table):
        try:
            if not _same_symbol(row, symbol):
                continue
            day, second = _day_time(row, True)
            if day != today or not OPEN <= second <= min(CLOSE, now):
                continue
            if any(_whole(row.get(k, 0)) for k in ("試撮", "試撮註記", "零股", "odd_lot", "simtrade", "suspend")):
                continue
            seq = _whole(row.get("成交序號", row.get("序號", row.get("成交編號"))))
            p = _price(row.get("成交價", row.get("成交價格", row.get("價格"))))
            v = _whole(row.get("成交量", row.get("成交數量", row.get("單量"))))
            if v and seq:
                if seq in rows and rows[seq] != (second, p, v):
                    return {}, ()
                rows[seq] = (second, p, v)
        except (KeyError, TypeError, ValueError, OverflowError, AttributeError):
            continue
    bars, recent = {}, deque(maxlen=50)
    for seq in sorted(rows):
        sec, p, v = rows[seq]
        if recent and recent[-1][0] > sec:
            return {}, ()
        recent.append((sec, p, v))
        at = sec // 60
        _, opened, high, low, _, qty = bars.get(at, (at, p, p, p, p, 0))
        bars[at] = (at, opened, max(high, p), min(low, p), p, v + qty)
    return bars, tuple(reversed(recent))


def snapshot(stock, today, now):
    """Stock is a last observation, never five levels or a trade event."""
    try:
        day, second, _ = stamp(stock.datetime)
        if day != today or not OPEN <= second <= min(CLOSE, now):
            return None
        result = dict(day=day, second=second, price=_price(stock.price), ref=_price(stock.reference_price),
                      volume=_whole(stock.volume), total=_whole(stock.total_volume))
        if not result["volume"] or result["total"] < result["volume"]:
            return None
        for name, field in (("open", "open_price"), ("high", "high_price"), ("low", "low_price")):
            value = getattr(stock, field, None)
            result[name] = _price(value) if value else 0
        return result
    except (ValueError, TypeError, OverflowError, AttributeError):
        return None


class History:
    """One paced, shared Data reader per login. No work on quote or order threads."""

    def __init__(self, data, *, clock=time, delay=0.6):
        self.data, self.clock, self.delay = data, clock, delay
        self.closed, self.wake = Event(), Event()
        self.thread = Thread(target=self._run, name="superpy-history", daemon=True)
        self.lock = Lock()
        self.active = frozenset()
        self._snapshot_queue = {}
        self._queue = OrderedDict()
        self._seen = set()
        self._spark_queue = OrderedDict()
        self._spark_seen = set()
        self.revision = 0
        self._refresh_after = {}
        self.opened = False
        self._denied = set()
        self.snapshots = {}
        self.cache = {}
        self.day = ""
        self._called = False

    def _now(self):
        now = datetime.fromtimestamp(self.clock(), TAIPEI)
        return now.strftime("%Y%m%d"), now.hour * 3600 + now.minute * 60 + now.second

    def start(self, symbols):
        self.track(symbols)
        self.thread.start()

    def close(self):
        self.closed.set()
        self.wake.set()
        if self.thread.is_alive():
            # The SDK may still be waiting for HTTP. An outstanding read has no
            # publisher after close, and may not issue a subsequent request.
            self.thread.join(1)

    def advance(self, symbols):
        # An app left running overnight can have looked up only yesterday's
        # tables before the open. Renew snapshots and allow lazy requests again.
        day, now = self._now()
        if day != self.day or (now >= OPEN and not self.opened):
            self.track(symbols)

    def track(self, symbols):
        today, now = self._now()
        symbols = tuple(dict.fromkeys(symbols))[:MAX_QUOTES]
        with self.lock:
            if today != self.day or (now >= OPEN and not self.opened):
                if today != self.day:
                    self.snapshots = {}
                    self.cache = {}
                self.day, self.opened = today, now >= OPEN
                self._queue.clear()
                self._seen.clear()
                self._spark_queue.clear()
                self._spark_seen.clear()
                self._refresh_after.clear()
                self.active = frozenset()
            new = [s for s in symbols if s not in self.active]
            self.active = frozenset(symbols)
            self._seen.intersection_update(self.active)
            self._spark_seen.intersection_update(self.active)
            for s in self._spark_queue.keys() - self.active:
                del self._spark_queue[s]
            self._refresh_after = {s: t for s, t in self._refresh_after.items() if s in self.active}
            self._snapshot_queue = dict.fromkeys(s for s in (*self._snapshot_queue, *new) if s in self.active)
            for s in list(self._queue):
                if s not in self.active:
                    self._queue.pop(s)
                    self._seen.discard(s)
            for s in list(self.cache):
                if s not in self.active:
                    self.cache.pop(s)
                    self._seen.discard(s)
            self.snapshots = {s: row for s, row in self.snapshots.items() if s in self.active}
        self.wake.set()

    def request(self, symbols, *, refresh=False, sparks=()):
        now = monotonic()
        with self.lock:
            for s in reversed(symbols):
                if s not in self.active:
                    continue
                # A run of cumulative-volume gaps should not start a new
                # full-day query per tick. Coalesce pending work by symbol.
                if refresh and now >= self._refresh_after.get(s, 0):
                    self._refresh_after[s] = now + 60
                    if s in self._spark_seen and s not in self._seen:
                        self._spark_queue[s] = self.day
                        continue
                    self._seen.discard(s)
                elif refresh and s not in self._seen:
                    continue
                self._spark_queue.pop(s, None)
                if s not in self._seen:
                    self._queue[s] = self.day
                    self._seen.add(s)
                if s in self._queue:
                    self._queue.move_to_end(s, last=False)
            # Background watch rows share the paced reader, never a second SDK
            # client. A selection in any window promotes a pending row above them.
            for s in sparks:
                if s in self.active and s not in self._seen and s not in self._spark_seen:
                    self._spark_seen.add(s)
                    self._spark_queue[s] = self.day
        self.wake.set()

    def _call(self, kind, *args):
        if self.closed.is_set() or kind in self._denied or "*" in self._denied:
            return None
        if self._called and self.closed.wait(self.delay):
            return None
        self._called = True
        try:
            if kind == "snapshot":
                return self.data.get_snapshots(*args)
            return self.data.get(kind, *args)
        except Exception as exc:
            code = getattr(exc, "code", "")
            code = getattr(code, "value", code)
            if code in ("D403", "D001"):
                self._denied.add(kind)
            elif code == "D401":
                self._denied.add("*")
            return None

    def _snapshots(self, batch, day):
        values = self._call("snapshot", list(batch))
        if not isinstance(values, dict):
            return
        today, now = self._now()
        if day != today:
            return
        found = {s: row for s in batch if (row := snapshot(values.get(s), today, now))}
        with self.lock:
            if self.closed.is_set() or self.day != day:
                return
            self.snapshots = {**self.snapshots, **{s: v for s, v in found.items() if s in self.active}}

    def _store(self, symbol, today, days, recent, complete):
        if self.closed.is_set() or today != self._now()[0]:
            return
        previous = sorted((d for d in days if d < today and days[d]), reverse=True)[:3]
        visible = {d: tuple(days[d][k] for k in sorted(days[d]))
                   for d in [today, *previous] if days.get(d)}
        with self.lock:
            if symbol in self.active and today == self.day and not self.closed.is_set():
                self.cache[symbol] = dict(symbol=symbol, today=today, days=visible, recent=recent,
                                          complete=complete, restricted=bool(self._denied))
                self.revision += 1

    def _load(self, symbol, today, *, spark=False):
        prior = self.cache.get(symbol, {})
        days = {d: {b[0]: b for b in bars} for d, bars in prior.get("days", {}).items()}
        recent = prior.get("recent", ())
        now = self._now()[1]
        current = minute_rows(self._call(LATEST, symbol, 1), symbol, today, now // 60, ending=True)
        if now < OPEN <= self._now()[1] or today != self.day:
            return
        for day, bars in current.items():
            days.setdefault(day, {}).update(bars)
        if spark:
            # Do not request full-day trades or the preceding three sessions
            # for a miniature. A closed session may only be in the daily archive.
            if (symbol in self.active and not self.closed.is_set() and
                    (not days or (now >= CLOSE and max(days.get(today, {}), default=0) < LAST))):
                past = minute_rows(self._call(HISTORY, symbol, today), symbol, today, now // 60, ending=False)
                for day, bars in past.items():
                    existing = days.setdefault(day, {})
                    for minute, row in bars.items():
                        existing.setdefault(minute, row)
            self._store(symbol, today, days, recent, False)
            return
        self._store(symbol, today, days, recent, False)
        if symbol not in self.active or today != self.day:
            return
        # Fill a delayed intraday tail from trade records when available.
        if now >= OPEN and max(days.get(today, {}), default=FIRST - 1) < min(now // 60, LAST) - 1:
            bars, trades = trade_rows(self._call(TRADES, symbol), symbol, today, now)
            if trades:
                recent = trades
                existing = days.setdefault(today, {})
                for minute, row in bars.items():
                    existing.setdefault(minute, row)
                self._store(symbol, today, days, recent, False)
        if symbol not in self.active or today != self.day:
            return
        if sum(1 for day in days if day < today and days[day]) < 3:
            history = minute_rows(self._call(HISTORY, symbol, today), symbol, today, now // 60, ending=False)
            for day, bars in history.items():
                existing = days.setdefault(day, {})
                for minute, row in bars.items():
                    existing.setdefault(minute, row)
        self._store(symbol, today, days, recent, True)

    def _run(self):
        while not self.closed.is_set():
            self.wake.wait()
            with self.lock:
                batch = ()
                spark = False
                if self._snapshot_queue:
                    day = self.day
                    batch = tuple(self._snapshot_queue)[:QUOTES_PER_LINE]
                    for code in batch:
                        self._snapshot_queue.pop(code)
                elif self._queue:
                    symbol, day = self._queue.popitem(last=False)
                elif self._spark_queue:
                    symbol, day = self._spark_queue.popitem(last=False)
                    spark = True
                else:
                    self.wake.clear()
                    continue
            try:
                if batch:
                    self._snapshots(batch, day)
                else:
                    self._load(symbol, day, spark=spark)
            except Exception:
                # A malformed optional table must not stop the remaining symbols.
                if not batch and symbol not in self.cache:
                    self._store(symbol, day, {}, (), True)
