"""Optional, pinned Steamer offline signals. No access to the paper or broker API."""

from collections import deque
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from hashlib import sha256
from pathlib import Path
from queue import Empty, Full, Queue
from secrets import token_hex
from threading import Event, Lock, Thread
from time import perf_counter_ns
from types import ModuleType

from .market import FRESH_NS, Tick

SOURCE_SHA = "ff922f71712bbe2c027e1bf031a10f2f1f68f50928583f5deb9db3c5bbb49637"
DEFAULT_PATH = (
    Path(__file__).resolve().parents[2]
    / "steamer-card-engine/src/steamer_card_engine/standard_cards.py"
)
RECORDABLE = ("TW-C01", "TW-C02", "TW-C03", "TW-C06", "TW-C07")
KINDS = (*RECORDABLE, "TW-C23")
HISTORY = 80
MAX_RULES = 32


def load_evaluator(path=DEFAULT_PATH):
    """Only execute the inspected, stdlib-only module. No sys.path or sibling project writes."""
    content = Path(path).read_bytes()
    if sha256(content).hexdigest() != SOURCE_SHA:
        raise ValueError("Steamer 檔案版本不符")
    module = ModuleType("steamer_standard_cards")
    # Run the exact checked bytes, avoiding a later unverified file/bytecode lookup.
    exec(compile(content, str(path), "exec"), module.__dict__)
    return module.evaluate


def number(text):
    try:
        if not isinstance(text, str) or not 0 < len(text.strip()) <= 14:
            raise ValueError
        if any(ch not in "-0123456789." for ch in text):
            raise ValueError
        n = Decimal(text)
        if not n.is_finite() or abs(n) > 10**10 or n.as_tuple().exponent < -4:
            raise ValueError
        return n
    except (InvalidOperation, ValueError):
        raise ValueError("請輸入有效的數字，最多 4 位小數") from None


def card_settings(spec, symbols):
    """Same card semantics for manual entry, proposals and activation."""
    symbol, card = spec.get("symbol"), spec.get("card")
    if not isinstance(symbol, str) or symbol not in symbols or card not in KINDS:
        raise ValueError("請選擇可用股票與卡片")
    threshold = number(spec.get("threshold"))
    direction = spec.get("direction")
    if direction not in ("gte", "lte"):
        raise ValueError("無效的比較條件")
    if card != "TW-C03" and threshold <= 0:
        raise ValueError("門檻必須大於零")
    if card == "TW-C02" and threshold % 1:
        raise ValueError("累計量須為整數")
    cfg = dict(threshold=str(threshold), direction=direction)
    if card == "TW-C23":
        cooldown = spec.get("cooldown")
        if type(cooldown) is not int or not 1 <= cooldown <= 86400:
            raise ValueError("再次提醒間隔須為 1 至 86400 秒的整數")
        cfg["cooldown"] = cooldown
    if card in ("TW-C06", "TW-C07"):
        activation = number(spec.get("activation"))
        if activation <= 0 or (card == "TW-C07" and threshold > 100):
            raise ValueError("請檢查啟動價與回落幅度")
        cfg.update(activation=str(activation), direction="lte")
    return cfg


@dataclass(frozen=True, slots=True)
class ApprovedAlerts:
    cards: tuple
    record: bool
    retired: Event
    mcp_read: bool = False


class AlertProposals:
    """Only this window's pending draft and its latest receipt. No engine reference."""

    def __init__(self):
        self.lock = Lock()
        self.latest = None

    def read(self):
        with self.lock:
            return self.latest

    def prepare(self, cards, watch, *, preview, repeat_after=None, direct=None):
        if type(cards) is not list or not 1 <= len(cards) <= MAX_RULES:
            raise ValueError(f"請指定 1 至 {MAX_RULES} 張條件卡")
        checked = []
        for spec in cards:
            if type(spec) is not dict or spec.get("symbol") not in watch:
                raise ValueError("只能為這個視窗目前自選清單中的股票提出監控")
            keys = {"symbol", "card", "threshold", "direction"}
            if spec.get("card") == "TW-C23":
                keys.add("cooldown")
            if spec.get("card") in ("TW-C06", "TW-C07"):
                keys.add("activation")
                if spec.get("direction") != "lte":
                    raise ValueError("回落條件的 direction 請指定 lte")
            if set(spec) != keys:
                raise ValueError("請核對訊號欄位，錄製僅能在工作台選擇")
            item = dict(symbol=spec["symbol"], card=spec["card"], **card_settings(spec, watch))
            # Compare both duplicate cards and retries by value, including
            # equivalent spellings of a drawdown activation price or signed zero.
            for field in ("threshold", "activation"):
                if field in item:
                    value = Decimal(item[field])
                    item[field] = format(value.normalize(), "f") if value else "0"
            if item in checked:
                raise ValueError("同一份提案不可重複同一條件")
            checked.append(item)
        if preview:
            return dict(status="preview", cards=checked)
        with self.lock:
            last = self.latest
            same = last and checked == last["cards"]
            if same and last["status"] != "discarded" and (
                    repeat_after is None or repeat_after == last.get("repeatAfter")):
                return last
            if repeat_after is not None and not (
                    same and last["status"] == "accepted" and repeat_after == last["id"]):
                raise ValueError("請先核對上次已啟用的相同監控提案")
            if last and last["status"] in ("pending", "applying"):
                raise ValueError("此視窗已有待處理的監控提案，請先回工作台確認")
            self.latest = dict(id=token_hex(12), status="pending", cards=checked)
            if repeat_after is not None:
                self.latest["repeatAfter"] = repeat_after
            if not direct:
                return self.latest
            current = self.latest
            self.latest = dict(current, status="applying")
        retired, submit = direct
        return self._submit(current, retired, submit, False, False, direct=True)

    def review(self, obj, watch, retired, submit):
        accept = obj.get("op") == "acceptAlerts"
        share = obj.get("mcpRead", False)
        fields = {"op", "id", "record"}
        if accept:
            if (set(obj) not in (fields, fields | {"mcpRead"}) or type(obj["record"]) is not bool
                    or type(share) is not bool or (share and not obj["record"])):
                raise ValueError("請分別核對錄製與 MCP 讀取選擇")
        elif obj.get("op") != "discardAlerts" or set(obj) != {"op", "id"}:
            raise ValueError("請核對訊號提案操作")
        with self.lock:
            current = self.latest
            if (retired.is_set() or not current or current["status"] != "pending" or
                    obj["id"] != current["id"]):
                raise ValueError("這份監控提案已失效，請重新檢視")
            if not accept:
                self.latest = dict(current, status="discarded")
                return self.latest
            if any(c["symbol"] not in watch for c in current["cards"]):
                raise ValueError("自選股已變更，請捨棄提案後重新設定")
            self.latest = dict(current, status="applying")
        return self._submit(current, retired, submit, obj["record"], share)

    def _submit(self, current, retired, submit, record, share, *, direct=False):
        try:
            result = submit(ApprovedAlerts(tuple(current["cards"]), record, retired, share))
        except ValueError:
            with self.lock:
                self.latest = dict(current, status="discarded") if direct else current
            raise
        except RuntimeError:
            with self.lock:
                self.latest = dict(current, status="unknown")
            raise
        with self.lock:
            self.latest = dict(current, status="accepted", ids=result["ids"], record=record, mcpRead=share)
            if "saved" in result:
                self.latest["saved"] = result["saved"]
            return self.latest


@dataclass(slots=True)
class Rule:
    id: int
    symbol: str
    card: str
    config: dict
    state: str = "armed"
    reason: str = ""
    peak: Tick | None = None
    count: int = 0
    last: Tick | None = None
    notified: Tick | None = None
    triggers: int = 0
    record: bool = False
    mcp_read: bool = False
    observations: deque = field(default_factory=lambda: deque(maxlen=HISTORY + 1))


def event(t: Tick):
    return dict(
        day=t.day,
        time=t.second,
        observed_at=t.second,
        quality="valid",
        price=Decimal(t.price) / 100,
        cumulative_volume=t.total,
        reference_price=Decimal(t.ref) / 100,
        reference_status="valid" if t.ref else "missing",
    )


class Steamer:
    def __init__(self, path=DEFAULT_PATH, *, capacity=2048, evaluate=None):
        self.reason = ""
        self.evaluate = evaluate
        self.verified = None
        self.recorder = None
        self.recording = frozenset()
        if not evaluate:
            try:
                if not path:
                    raise ValueError("未啟用 Steamer")
                self.evaluate = load_evaluator(path)
                self.verified = SOURCE_SHA
            except OSError:
                self.reason = "找不到 Steamer，請指定 standard_cards.py 位置"
            except ValueError as exc:
                self.reason = str(exc)
        self.lock = Lock()
        self.stop = Event()
        self.queue = Queue(capacity)
        self.rules = {}
        self.signals = deque(maxlen=100)
        self.serial = self.drops = 0
        self.subscribed = {}
        self.thread = Thread(target=self._run, name="steamer-signals", daemon=True)

    def start(self):
        if self.evaluate:
            self.thread.start()

    def close(self):
        self.stop.set()
        if self.thread.is_alive():
            self.thread.join(1)

    def _index(self):
        index = {}
        for r in self.rules.values():
            if r.state == "armed":
                index.setdefault(r.symbol, []).append(r)
        self.subscribed = index
        self.recording = frozenset(s for s, rules in index.items() if any(r.record for r in rules))

    def add(self, spec, symbols):
        record = spec.get("record", bool(self.recorder and self.recorder.source == "demo" and
                                         spec.get("card") in RECORDABLE))
        return {"id": self.add_many([spec], symbols, record, spec.get("mcpRead", False))["ids"][0]}

    def add_many(self, specs, symbols, record, mcp_read=False):
        if not self.evaluate:
            raise ValueError(self.reason)
        configs = [card_settings(spec, symbols) for spec in specs]
        if record and any(c["card"] not in RECORDABLE for c in specs):
            raise ValueError("重複提醒只保留通知，請取消這批卡片的錄製與分享")
        if type(record) is not bool or (record and not self.recorder):
            raise ValueError("無法啟用本機回放")
        if type(mcp_read) is not bool or (mcp_read and not record):
            raise ValueError("未勾選錄製，無法允許 MCP 讀取")
        with self.lock:
            if not configs or len(self.rules) + len(configs) > MAX_RULES:
                raise ValueError(f"最多同時保留 {MAX_RULES} 張卡，請先移除不用的卡片")
            ids = []
            for spec, cfg in zip(specs, configs):
                self.serial += 1
                self.rules[self.serial] = Rule(self.serial, spec["symbol"], spec["card"], cfg,
                                               record=record, mcp_read=mcp_read)
                ids.append(self.serial)
            self._index()
            return {"ids": ids}

    def remove(self, rid):
        with self.lock:
            if type(rid) is not int or rid not in self.rules:
                raise ValueError("找不到這張卡")
            del self.rules[rid]
            self._index()
        return {"id": rid}

    def gap(self, reason, symbol=""):
        with self.lock:
            for r in self.rules.values():
                if r.state == "armed" and (not symbol or r.symbol == symbol):
                    r.state, r.reason = "paused", reason
            self._index()

    def submit(self, tick, mark=None):
        rules = self.subscribed.get(tick.symbol)
        if not rules:
            return
        try:
            self.queue.put_nowait((tick, rules, mark))
        except Full:
            self.drops += 1
            self.gap("訊號佇列已滿，請核對後重新建立", tick.symbol)

    def _run(self):
        while not self.stop.is_set():
            try:
                tick, rules, mark = self.queue.get(timeout=0.1)
            except Empty:
                continue
            try:
                for rule in rules:
                    self._evaluate(rule, tick, mark)
            finally:
                self.queue.task_done()

    def _evaluate(self, r, tick, mark=None):
        with self.lock:
            if self.rules.get(r.id) is not r or r.state != "armed":
                return
            peak = r.peak
            notified = r.notified
        if perf_counter_ns() - tick.received > FRESH_NS:
            self.gap("訊號積壓逾時", tick.symbol)
            return
        events = [event(tick)]
        recurring = r.card == "TW-C23"
        # Replay only the last trigger to the pinned evaluator. Its cooldown
        # compares exchange seconds, never the UI clock or a wall-clock timer.
        if recurring and notified and tick.day == notified.day:
            events.insert(0, event(notified))
        # For one-shot trailing cards, a previous high and this tick are sufficient.
        if r.card in ("TW-C06", "TW-C07"):
            if peak and peak.day == tick.day and peak.price > tick.price:
                events.insert(0, event(peak))
            else:
                peak = tick
        error = ""
        matched = False
        try:
            result = self.evaluate(dict(card=r.card, config=r.config.copy(), events=events))
            if result["order_actions"] != 0 or result["card"] != r.card:
                raise ValueError
            trace = result["trace"]
            expected = "notification" if recurring else "signal"
            if any(x["state"] != expected for x in trace):
                error = "觀測值不完整"
            matched = bool(trace) and not error and (not recurring or
                       (len(trace) == len(events) and trace[-1]["time"] == tick.second))
        except Exception:
            error = "卡片計算失敗"
        with self.lock:
            if self.rules.get(r.id) is not r or r.state != "armed":
                return
            previous = r.last
            r.peak, r.last = peak, tick
            r.count += 1
            if r.record and not error:
                r.observations.append((tick.total, r.count, peak.price if peak else None))
            if error:
                r.state, r.reason = "paused", error
            if matched:
                if not recurring:
                    r.state = "fired"
                r.notified = tick
                r.triggers += 1
                signal = dict(
                    id=r.id,
                    symbol=r.symbol,
                    card=r.card,
                    second=tick.second,
                    day=tick.day,
                    price=tick.price,
                    total=tick.total,
                    config=r.config,
                )
                if r.record:
                    signal["replayId"] = self.recorder.fire(
                        mark, signal, previous, peak, r.count, self.verified, tuple(r.observations), r.mcp_read
                    )
                signal.update(noticeId=token_hex(12), ref=tick.ref, peak=peak.price if peak else None,
                              occurrence=r.triggers)
                self.signals.appendleft(signal)
                if self.recorder:
                    self.recorder.notices.enqueue(signal)
            if (matched and not recurring) or error:
                self._index()

    def status(self, ids):
        """Never expose prices, timestamps, unrelated rules or recordings to a proposing client."""
        with self.lock:
            return [dict(id=i, state=self.rules[i].state, triggers=self.rules[i].triggers)
                    if i in self.rules else dict(id=i, state="removed") for i in ids]

    def snapshot(self):
        with self.lock:
            rows = [
                dict(
                    id=r.id,
                    symbol=r.symbol,
                    card=r.card,
                    config=r.config,
                    state=r.state,
                    reason=r.reason,
                    count=r.count,
                    triggers=r.triggers,
                    record=r.record,
                    mcpRead=r.mcp_read,
                    peak=r.peak.price if r.peak else None,
                    last=r.last.second if r.last else None,
                )
                for r in self.rules.values()
            ]
            return dict(
                available=bool(self.evaluate),
                reason=self.reason,
                rules=rows,
                signals=tuple(self.signals),
                queued=self.queue.qsize(),
                dropped=self.drops,
                archiveErrors=(self.recorder.errors + self.recorder.dropped) if self.recorder else 0,
                noticeRevision=self.recorder.notices.revision if self.recorder else None,
                noticeErrors=(self.recorder.notices.errors + self.recorder.notices.dropped) if self.recorder else 0,
            )
