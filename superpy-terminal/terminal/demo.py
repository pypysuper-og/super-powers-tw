"""Reproducible synthetic session, with no real quotes or stored customer data."""

import math
from random import Random
from threading import Event, Thread
from time import perf_counter_ns

from .instruments import etf
from .market import STOCKS, Book, Tick, price_limits, snap, step_price, tick_size

OPEN = 9 * 3600
START = OPEN + 107 * 60 + 22
CLOSE = 13 * 3600 + 30 * 60
DAY = "20261217"


class DemoFeed:
    def __init__(self, symbols, publish):
        self.symbols = tuple(symbols)
        self.base = tuple(s for s in self.symbols if s in STOCKS)
        self.publish = publish
        self.random = Random(315077)
        self.second = START
        self.speed = 1
        self.prices = {}
        self.totals = {}
        self.anchors = {}
        self.stop = Event()
        self.thread = Thread(target=self._run, name="synthetic-source", daemon=True)

    def _book(self, sym, p):
        r = self.random
        offset = r.choice((0, -1))
        ask = [(step_price(p, i + offset + 1, sym), r.randint(28, 445)) for i in range(5)]
        bid = [(step_price(p, -i + offset, sym), r.randint(28, 445)) for i in range(5)]
        return Book(sym, DAY, self.second, tuple(bid), tuple(ask))

    def seed(self, markets):
        """Build real OHLC bins from deterministic ticks before the consumer starts."""
        for index, sym in enumerate(self.symbols):
            m = markets[sym]
            if etf(sym):
                continue
            ref = STOCKS[sym][2]
            r = Random(1728 + int(sym))
            trend = [
                0.028,
                -0.013,
                0.019,
                0.032,
                -0.023,
                0.007,
                -0.011,
                0.042,
                -0.007,
                0.0,
                -0.026,
                0.017,
                0.034,
                0.065,
                -0.014,
                0.052,
                0.007,
                -0.019,
                0.012,
                -0.011,
            ][list(STOCKS).index(sym)]
            noise, total = 0, 0
            for k in range(108):
                f = k / 107
                noise = noise * 0.81 + r.gauss(0, 0.0019)
                drift = (
                    trend * f
                    + noise
                    + 0.005 * math.sin(k / 5 + index)
                    + 0.003 * math.sin(k / 11 + index)
                )
                if sym == "2330":
                    drift = (
                        0.040 * f
                        - 0.008
                        + 0.010 * math.sin(k / 7)
                        + 0.004 * math.sin(k / 2.7)
                        + noise
                        + 0.003 * math.cos(k / 3.8)
                    )
                target = ref * (1 + drift)
                amplitude = 1 + 2.5 * math.exp(-k / 15) + (1.8 if k % 23 == 0 else 0)
                for j in range(6):
                    p = snap(target + r.gauss(0, max(tick_size(ref) * 0.60, ref * 0.001)))
                    qty = max(1, int(r.lognormvariate(3.1, 0.85) * amplitude))
                    total += qty
                    second = min(OPEN + k * 60 + j * 10, START - 1)
                    m.apply(Tick(sym, DAY, second, p, qty, total, ref))
            self.prices[sym], self.anchors[sym], self.totals[sym] = p, p, total
            m.apply(self._book(sym, p))

        self.subscribe_funds(markets)

    def subscribe_funds(self, markets):
        # Publish a new immutable subscription list only after the seed is ready.
        # Do not reseed the original watchlist or change its workspace identity.
        selected = self.base + tuple(s for s in markets if etf(s))
        for s in selected:
            if not etf(s) or markets[s].tick:
                continue
            ref = self.fund_ref(s)
            px = self.prices.setdefault(s, ref)
            self.anchors.setdefault(s, ref)
            # Generate a bounded minute history on first use only. Use a private
            # RNG so the market writer never touches the feed thread's RNG.
            if s not in self.totals:
                rng = Random(int(s, 36))
                total = 0
                points = []
                anchor = px
                for offset in range(1, 121):
                    anchor = step_price(anchor, rng.choice((-2, -1, 0, 1, 2)), s)
                    anchor = min(ref * 105 // 100, max(ref * 95 // 100, anchor))
                    points.append((self.second - offset * 30, snap(anchor, s), rng.randint(1, 65)))
                for second, price, qty in reversed(points):
                    total += qty
                    markets[s].apply(Tick(s, DAY, second, price, qty, total, ref))
                self.totals[s] = total + 1
            markets[s].apply(Tick(s, DAY, self.second, px, 1, self.totals[s], ref))
            markets[s].apply(Book(s, DAY, self.second,
                                  tuple((step_price(px, -i, s), 50) for i in range(1, 6)),
                                  tuple((step_price(px, i, s), 50) for i in range(1, 6))))
        self.symbols = selected

    @staticmethod
    def fund_ref(symbol):
        return 5000 if symbol == "0050" else 1500 + int(symbol, 36) % 3000

    def start(self):
        self.thread.start()

    def close(self):
        self.stop.set()
        if self.thread.is_alive():
            self.thread.join(2)

    def _run(self):
        # Each instrument evolves at most twice per simulated second. No catch-up storm.
        phase = 0
        while not self.stop.wait(0.125):
            if self.speed == 0:
                continue
            for _ in range(self.speed):
                phase = (phase + 1) % 8
                if not phase:
                    self.second += 1
                if self.second >= CLOSE:
                    self.speed = 0
                    break
                symbols = self.symbols
                for i in range(phase % 4, len(symbols), 4):
                    self.step(symbols[i])

    def step(self, sym):
        r, p = self.random, self.prices[sym]
        ref = self.fund_ref(sym) if etf(sym) else STOCKS[sym][2]
        anchor = self.anchors[sym]
        target = anchor * (1 + 0.005 * math.sin(self.second / 51 + (int(sym, 36) if etf(sym) else int(sym))))
        delta = r.choices((-1, 0, 1), (1, 8, 1))[0]
        if r.random() < 0.085:
            delta = (target > p) - (target < p)
        lo, hi = price_limits(ref, sym)
        p = self.prices[sym] = min(step_price(hi, -5, sym), max(step_price(lo, 5, sym), step_price(p, delta, sym)))
        qty = r.choices((1, 2, 3, 5, 8, 13, 21, 34, 55), (20, 12, 9, 7, 4, 3, 2, 2, 1))[0]
        self.totals[sym] += qty
        self.publish(
            Tick(sym, DAY, self.second, p, qty, self.totals[sym], ref, received=perf_counter_ns())
        )
        self.publish(self._book(sym, p))
