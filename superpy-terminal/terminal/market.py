"""Whole-lot equity feed. Prices in cents, timestamps in Taipei exchange seconds."""

from .instruments import etf

from collections import deque
from dataclasses import dataclass, field
from time import perf_counter_ns

# The third column seeds the demo only. Never inject these prices into a broker session.
STOCKS = {
    "2330": ("台積電", "半導體", 123000),
    "2317": ("鴻海", "電子代工", 21500),
    "2454": ("聯發科", "半導體", 145500),
    "2308": ("台達電", "電子零組件", 84600),
    "2382": ("廣達", "電子代工", 28300),
    "2881": ("富邦金", "金融", 9170),
    "2603": ("長榮", "航運", 20650),
    "3231": ("緯創", "電子代工", 13750),
    "3711": ("日月光投控", "半導體", 18450),
    "2303": ("聯電", "半導體", 4475),
    "3037": ("欣興", "電子零組件", 17150),
    "2376": ("技嘉", "電腦週邊", 28650),
    "2891": ("中信金", "金融", 4375),
    "3017": ("奇鋐", "電子零組件", 108500),
    "2357": ("華碩", "電腦週邊", 64800),
    "2408": ("南亞科", "半導體", 9540),
    "2882": ("國泰金", "金融", 6830),
    "3661": ("世芯-KY", "半導體", 325000),
    "2618": ("長榮航", "航運", 3865),
    "2886": ("兆豐金", "金融", 4075),
}
PRICE_BANDS = ((1000, 1), (5000, 5), (10000, 10), (50000, 50), (100000, 100), (10**12, 500))
ETF_BANDS = ((5000, 1), (10**12, 5))
FRESH_NS = 8_000_000_000
TAPE_SIZE = 50
Level = tuple[int, int]


def tick_size(price: int, symbol="") -> int:
    for limit, step in (ETF_BANDS if etf(symbol) else PRICE_BANDS):
        if price < limit:
            return step
    raise ValueError("價格超出範圍")


def step_price(price: int, n: int, symbol="") -> int:
    for _ in range(abs(n)):
        price += tick_size(price, symbol) if n > 0 else -tick_size(price - 1, symbol)
    return max(1, price)


def snap(price: float, symbol="") -> int:
    step = tick_size(int(price), symbol)
    return max(step, round(price / step) * step)


def price_limits(ref: int, symbol="") -> tuple[int, int]:
    low, high = (ref * 9 + 9) // 10, ref * 11 // 10
    # Synthetic matching envelope only. Real orders use broker contract bounds.
    lower, upper = tick_size(low, symbol), tick_size(high, symbol)
    return (low + lower - 1) // lower * lower, high // upper * upper


@dataclass(frozen=True, slots=True)
class Tick:
    symbol: str
    day: str
    second: int
    price: int
    qty: int
    total: int
    ref: int
    opening: int = 0
    high: int = 0
    low: int = 0
    received: int = field(default_factory=perf_counter_ns)


@dataclass(frozen=True, slots=True)
class Book:
    symbol: str
    day: str
    second: int
    bids: tuple[Level, ...]
    asks: tuple[Level, ...]
    received: int = field(default_factory=perf_counter_ns)


@dataclass(frozen=True, slots=True)
class Notice:
    kind: str
    symbol: str = ""
    message: str = ""
    stream: str = ""
    unconfirmed: bool = False
    affected: tuple[str, ...] | None = None


class Market:
    """Only the engine thread mutates a market. Published rows contain immutable values."""

    def __init__(self, symbol: str, *, synthetic=False):
        self.symbol = symbol
        self.synthetic = synthetic
        self.day = ""
        self.tick: Tick | None = None
        self.book: Book | None = None
        self._flow_book: Book | None = None
        self.tape = deque(maxlen=TAPE_SIZE)
        self.reasons = deque(maxlen=TAPE_SIZE)
        self.bar_start = None
        self.partial = self.gap = False
        self.restart = ""
        self.bars = deque(maxlen=480)
        # The exchange clock drives only the chart. Keep the tape, OHLC and
        # liquidity strictly trade/quote based, even during a long quiet spell.
        self._through = None
        self._chart_break = False
        self._last_sample = None
        self._gaps = ()
        self.opening = self.high = self.low = 0
        self.revision = 0
        self.book_revision = 0
        self.blocked = {}
        self.liquidity = {"buy": [], "sell": []}

    def break_stream(self, reason):
        """Keep chart observations and disclose the gap. Never bridge a rolling sample."""
        self._flow_book = None
        if self.tick is not None:
            self._chart_break = True
            if self.tape:
                self._last_sample = tuple(self.tape), tuple(self.reasons)
            self.tape.clear()
            self.reasons.clear()
            self.gap = True
            self.restart = reason
            self.revision += 1

    def _classify(self, e):
        # Estimate direction once, using only a book already received in this
        # continuous session. A quiet book is not a new quote for order checks.
        b = self._flow_book
        if not 9 * 3600 < e.second < 13 * 3600 + 25 * 60 or e.total == e.qty:
            return 0, "auction"
        if not b or "book" in self.blocked:
            return 0, "missing"
        if b.second > e.second or b.received > e.received:
            return 0, "future"
        origin = ""
        if b.second == e.second:
            origin = "sameBook"
        elif e.received - b.received > FRESH_NS or (e.second - b.second) * 10**9 > FRESH_NS:
            origin = "prior"
        if not b.asks or not b.bids or b.bids[0][0] >= b.asks[0][0]:
            return 0, "spread"
        if e.price >= b.asks[0][0]:
            return 1, origin
        if e.price <= b.bids[0][0]:
            return -1, origin
        return 0, "between"

    def apply(self, e: Tick | Book) -> bool:
        if e.day < self.day:
            return False
        if self.day and self.day != e.day:
            self.__init__(self.symbol, synthetic=self.synthetic)
        self.day = e.day
        if isinstance(e, Book):
            if self.book and e.second < self.book.second:
                return False
            self._flow_book = self.book = e
            self.book_revision += 1
            self.blocked.pop("book", None)
            self.liquidity = {"buy": list(e.asks), "sell": list(e.bids)}
            return True
        prior = self.tick
        # Cumulative volume makes repeated ticks distinguishable even at equal seconds.
        if prior and (e.second < prior.second or e.total <= prior.total):
            return False
        if prior and e.total - prior.total != e.qty:
            self.break_stream("累計量不連續")
            # Missing trades may have occurred anywhere after the last real print.
            self._through = prior.second // 60
        if self.bar_start is None:
            self.bar_start = e.second
            self.partial = e.total > e.qty
        self.tick = e
        self.blocked.pop("tick", None)
        if self.synthetic:
            # The deterministic demo generates its session from the open.
            self.opening = self.opening or e.price
            self.high = max(self.high, e.price)
            self.low = min(self.low or e.price, e.price)
        else:
            self.opening = e.opening
            self.high = e.high if e.high >= max(e.price, e.opening) else 0
            self.low = e.low if 0 < e.low <= min(e.price, e.opening or e.price) else 0
        side, reason = self._classify(e)
        self.tape.appendleft((e.second, e.price, e.qty, side))
        self.reasons.appendleft(reason)
        if len(self.tape) == TAPE_SIZE:
            self.restart = ""
        minute = e.second // 60
        if self._chart_break:
            first = max(self.bars[-1][0] + 1, self._through)
            if first < minute:
                self._gaps += ((first, minute),)
            self._chart_break = False
            self._last_sample = None
        self._through = max(minute, self._through or 0)
        self.revision += 1
        if self.bars and minute == self.bars[-1][0]:
            _, opening, high, low, _, volume = self.bars[-1]
            self.bars[-1] = (
                minute,
                opening,
                max(high, e.price),
                min(low, e.price),
                e.price,
                volume + e.qty,
            )
        else:
            self.bars.append((minute, e.price, e.price, e.price, e.price, e.qty))
        return True

    def problem(self, now: int, *, need_book: bool = True) -> str:
        if "tick" in self.blocked:
            return self.blocked["tick"]
        if not self.tick:
            return "等待逐筆成交"
        if now - self.tick.received > FRESH_NS:
            return "逐筆成交逾時"
        if not need_book:
            return ""
        return self.book_problem(now)

    def book_problem(self, now: int) -> str:
        if "book" in self.blocked:
            return self.blocked["book"]
        if not self.book:
            return "等待五檔"
        if now - self.book.received > FRESH_NS:
            return "五檔逾時"
        return ""

    def summary(self, now: int, *, chart_clock=None) -> dict:
        t, b = self.tick, self.book
        running = bool(t and chart_clock and chart_clock[0] == self.day
                       and not self._chart_break and "tick" not in self.blocked)
        if running:
            self._through = max(self._through, chart_clock[1])
        # An unchanged book or a quiet stock is still useful on screen. Execution
        # checks remain on the live observations and the monotonic receive clock.
        tick_problem = self.blocked.get("tick", "" if t else "等待逐筆成交")
        book_problem = self.blocked.get("book", "" if b else "等待五檔")
        return dict(
            symbol=self.symbol,
            day=self.day,
            price=t.price if t else 0,
            ref=t.ref if t else 0,
            total=t.total if t else 0,
            volume=t.qty if t else 0,
            open=self.opening,
            high=self.high,
            low=self.low,
            second=t.second if t else None,
            tickAge=(now - t.received) // 1_000_000 if t else None,
            bookAge=(now - b.received) // 1_000_000 if b else None,
            bid=b.bids[0][0] if b and b.bids else 0,
            ask=b.asks[0][0] if b and b.asks else 0,
            problem=tick_problem or book_problem,
            orderReady=not self.problem(now),
            chartMinute=self._through,
            chartActive=running,
            **({"chartGaps": self._gaps} if self._gaps else {}),
            tickProblem=tick_problem,
            bookProblem=book_problem,
            bookRevision=self.book_revision,
            revision=self.revision,
        )

    def detail(self) -> dict:
        b = self.book
        return dict(
            bids=b.bids if b else (),
            asks=b.asks if b else (),
            bookSecond=b.second if b else None,
            bars=tuple(self.bars),
            tape=self._last_sample[0] if self._last_sample else tuple(self.tape),
            tapeReasons=self._last_sample[1] if self._last_sample else tuple(self.reasons),
            tapeSize=TAPE_SIZE,
            restart=self.restart,
            barStart=self.bar_start,
            partial=self.partial,
            gap=self.gap,
        )
