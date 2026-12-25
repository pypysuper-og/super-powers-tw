"""Steamer signal capture. Only the quote owner writes rings. Only the archive worker touches disk."""

from collections import deque
from dataclasses import dataclass, field
from queue import Empty, Full, Queue
from secrets import token_hex
from threading import BoundedSemaphore, Event, Thread
from time import perf_counter_ns, time

from .market import FRESH_NS
from .notifications import NoticeStore
from .replay import Archive
from .steamer import HISTORY

BEFORE = HISTORY
AFTER = 80
WINDOW_NS = 8_000_000_000
RING = 2048
MAX_CAPTURES = 64


class Tape:
    """Single writer. Each slot is one immutable snapshot, published before its sequence."""

    __slots__ = ("slots", "last", "sealed", "until")

    def __init__(self):
        self.slots = [None] * RING
        self.last = self.until = 0
        self.sealed = False

    def append(self, market, trade, received):
        n = self.last + 1
        tick, book = market.tick, market.book
        if tick and ("tick" in market.blocked or received - tick.received > FRESH_NS):
            tick = None
        if book and ("book" in market.blocked or received - book.received > FRESH_NS):
            book = None
        entry = (n, tick, book, trade, received)
        self.slots[n % RING] = entry
        self.last = n
        return entry

    def read(self, n):
        # If a slot wrapped, never substitute a different tick from the same second.
        item = self.slots[n % RING]
        return item if item and item[0] == n else None


def trade_fields(tick):
    if tick is None:
        return None
    return dict(second=tick.second, price=tick.price, qty=tick.qty, total=tick.total, ref=tick.ref)


def encode_steps(entries, trigger, observations):
    root = entries[0][4]
    elapsed = 0
    decisions = {total: (count, peak) for total, count, peak in observations}
    count, peak = 0, None
    for seq, tick, book, trade, received in entries:
        elapsed = max(elapsed, (received - root) // 1_000_000)
        if seq <= trigger and tick and tick.total in decisions:
            count, peak = decisions[tick.total]
        yield dict(
            offset=seq - trigger,
            cardState=dict(
                state="fired" if seq >= trigger else "armed" if count else "unobserved",
                count=count,
                peakCents=peak,
            ),
            kind="tick" if trade else "book",
            second=(tick if trade else book).second,
            elapsedMs=elapsed,
            tick=trade_fields(tick),
            book=dict(second=book.second, bids=book.bids, asks=book.asks) if book else None,
        )


@dataclass(slots=True)
class Clip:
    signal: dict
    tape: Tape
    trigger: tuple
    observations: tuple
    mcp_read: bool = False
    created: int = field(default_factory=lambda: int(time() * 1000))
    entries: deque = field(default_factory=deque)
    prefix_lost: bool = False
    saved: bool = False

    def collect(self, closing):
        n, _, _, _, start = self.trigger
        if not self.entries:
            self.entries.append(self.trigger)
            for i in range(n - 1, max(0, n - BEFORE - 1), -1):
                row = self.tape.read(i)
                if not row:
                    self.prefix_lost = True
                    break
                self.entries.appendleft(row)
        for i in range(self.entries[-1][0] + 1, min(n + AFTER, self.tape.last) + 1):
            row = self.tape.read(i)
            if not row:
                return "overrun"
            if row[4] > start + WINDOW_NS:
                return "time"
            self.entries.append(row)
        if self.entries[-1][0] == n + AFTER:
            return "events"
        if self.tape.sealed:
            return "gap"
        if perf_counter_ns() >= start + WINDOW_NS:
            return "time"
        return "closed" if closing else "recording"

    def result(self, status):
        n = self.trigger[0]
        return dict(
            signal=self.signal,
            localOnly=not self.mcp_read,
            created=self.created,
            coverage=dict(
                status=status,
                before=n - self.entries[0][0],
                after=self.entries[-1][0] - n,
                prefixLost=self.prefix_lost,
            ),
            steps=list(encode_steps(self.entries, n, self.observations)),
        )


class Recorder:
    def __init__(self, path, source):
        self.archive = Archive(path)
        self.notices = NoticeStore(path, source)
        self.source = source
        self.session = token_hex(8)
        self.tapes = {}
        self.inbox = Queue(MAX_CAPTURES)
        self.capacity = BoundedSemaphore(MAX_CAPTURES)
        self.stop = Event()
        self.thread = Thread(target=self._run, name="steamer-archive", daemon=True)
        self.dropped = self.errors = 0

    def start(self):
        self.thread.start()

    def close(self):
        self.stop.set()
        if self.thread.is_alive():
            self.thread.join(3)
            if self.thread.is_alive():
                self.errors += 1

    def gap(self, symbol=None):
        for code in [symbol] if symbol else list(self.tapes):
            tape = self.tapes.pop(code, None)
            if tape:
                tape.sealed = True

    def observe(self, market, trade, received, armed):
        # No SQLite, signal evaluation, encoding, locks or waiting on the quote path.
        code = market.symbol
        tape = self.tapes.get(code)
        if not armed and self.source != "demo":
            if not tape or received > tape.until:
                self.tapes.pop(code, None)
                return None
        if tape is None:
            tape = self.tapes[code] = Tape()
        row = tape.append(market, trade, received)
        return (tape, row) if trade and armed else None

    def fire(self, mark, signal, previous, peak, count, verified, observations, mcp_read=False):
        """Called on the card worker before it removes the one-shot subscription."""
        if not mark or self.stop.is_set() or not self.capacity.acquire(blocking=False):
            self.dropped += 1
            return None
        tape, row = mark
        tape.until = max(tape.until, row[4] + WINDOW_NS)
        key = f"{self.session}{signal['id']:08x}"
        decision = dict(
            signal,
            replayId=key,
            source=self.source,
            count=count,
            previous=trade_fields(previous),
            peak=trade_fields(peak),
            stateBefore="armed",
            stateAfter="fired",
            evaluator=verified,
        )
        try:
            self.inbox.put_nowait(Clip(decision, tape, row, observations, mcp_read))
        except Full:
            self.capacity.release()
            self.dropped += 1
            return None
        return key

    def _run(self):
        pending = []
        while True:
            closing = self.stop.is_set()
            try:
                pending.append(self.inbox.get(timeout=0 if closing else 0.04 if pending else 0.2))
                while True:
                    pending.append(self.inbox.get_nowait())
            except Empty:
                pass
            self.notices.flush(closing)
            if closing and not pending:
                return
            remaining = []
            for clip in pending:
                try:
                    status = clip.collect(closing)
                    if not clip.saved or status != "recording":
                        self.archive.save(clip.result(status))
                        clip.saved = True
                    if status == "recording":
                        remaining.append(clip)
                        continue
                except Exception:
                    # An unavailable archive must never pause quotes or signal evaluation.
                    self.errors += 1
                self.capacity.release()
                self.inbox.task_done()
            pending = remaining
