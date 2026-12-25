"""Demand-driven, symbol-only quote channel for compact tickets."""

from contextlib import contextmanager
from dataclasses import dataclass, field
from secrets import token_urlsafe
from threading import Condition, Event, Lock
from time import time

from .market import price_limits
from .paper import ACTIVE, check

INTERVAL_NS = 16_666_667

FIELDS = {
    "new": {"op", "symbol", "side", "price", "qty", "tif"},
    "cancel": {"op", "id", "rev"},
    "reduce": {"op", "symbol", "side", "price", "qty", "day", "scope", "total"},
    "replace": {"op", "id", "rev", "price"},
}


@dataclass(slots=True)
class Ticket:
    serial: int = 1
    revision: int = -1
    confirm: bool = True


@dataclass(slots=True)
class FlashAction:
    """Only an authenticated ticket handler can create one. The market owner serializes the grant and effects."""

    grants: dict
    data: dict
    retired: Event
    native: bool = True
    snapshot: dict | None = field(default=None, init=False, repr=False)

    def run(self, hub, paper, markets, now, blocked):
        check(not self.retired.is_set(), "視窗已關閉")
        msg = self.data
        policy = hub.policy
        if msg == {"op": "bind"}:
            # Distinct secrets also isolate browser popups sharing an origin.
            if self.native:
                self.grants.clear()
            elif len(self.grants) >= 12:
                self.grants.pop(next(iter(self.grants)))
            key = token_urlsafe(24)
            self.grants[key] = Ticket()
            return {"grant": key, "policy": policy}
        if msg.get("op") == "all":
            check(
                set(msg) == {"op", "confirm", "revision"} and type(msg["confirm"]) is bool,
                "請指定所有小窗的逐筆確認設定",
            )
            check(
                type(msg["revision"]) is int and msg["revision"] == policy["revision"],
                "總開關已變更，請核對後再操作",
            )
            # A new global revision supersedes every previous local exception,
            # even when the chosen default is the same as before.
            hub.policy = dict(revision=policy["revision"] + 1, confirm=msg["confirm"])
            return hub.policy
        key = msg.get("grant")
        check(type(key) is str and key in self.grants, "小窗已失效，請重新開啟")
        ticket = self.grants[key]
        serial = msg.get("serial")
        check(type(serial) is int and ticket.serial == serial, "操作重複或順序有誤，請核對明細")
        # Consume even on risk rejection. A lost reply cannot authorize a replay.
        ticket.serial += 1
        check(
            type(msg.get("revision")) is int and msg["revision"] == policy["revision"],
            "總開關已變更，請核對後再操作",
        )
        fields = {"op", "grant", "serial", "revision"}
        if msg.get("op") == "one":
            check(
                set(msg) == fields | {"confirm"} and type(msg["confirm"]) is bool,
                "請指定本窗的逐筆確認設定",
            )
            ticket.confirm = msg["confirm"]
            ticket.revision = policy["revision"]
            return {"confirm": ticket.confirm, "revision": ticket.revision}
        check(
            msg.get("op") == "submit" and set(msg) == fields | {"symbol", "day", "sent", "intent"},
            "閃電操作欄位不正確",
        )
        needs_confirm = ticket.confirm if ticket.revision == policy["revision"] else policy["confirm"]
        check(not needs_confirm, "本窗目前需要逐筆確認")
        intent = msg["intent"]
        check(
            type(intent) is dict
            and type(intent.get("op")) is str
            and intent["op"] in FIELDS
            and (set(intent) == FIELDS[intent["op"]] or (
                intent["op"] in ("new", "reduce") and set(intent) == FIELDS[intent["op"]] | {"condition"}
            )),
            "僅支援新單、改價、同格刪減與單筆刪單",
        )
        if intent["op"] in ("replace", "cancel"):
            check(type(intent["rev"]) is int, "請核對委託狀態")
        check(
            type(msg["sent"]) is int and -250 <= int(time() * 1000) - msg["sent"] <= 1800,
            "畫面行情已過期，請核對後重新操作",
        )
        plan = paper.prepare(intent, markets, now, blocked)
        symbol = plan["symbol"]
        check(symbol == msg["symbol"] and markets[symbol].day == msg["day"], "商品或交易日已變更")
        if hasattr(paper, "broker"):
            return paper.commit(
                plan,
                markets,
                now,
                blocked,
                valid=lambda: (
                    not self.retired.is_set()
                    and hub.policy is policy
                    and self.grants.get(key) is ticket
                    and (
                        not ticket.confirm
                        if ticket.revision == policy["revision"]
                        else not policy["confirm"]
                    )
                ),
            )
        return paper.commit(plan, markets, now, blocked)


def symbol_ledger(p, symbol):
    """The same per-symbol account view for a direct receipt and a stream event."""
    balances = {row.get("condition", "CASH"): row["sellable"] for row in p["positions"] if row["symbol"] == symbol}
    working = [o for o in p["orders"] if o["symbol"] == symbol and o["status"] in ACTIVE]
    working.sort(key=lambda o: (o["priority"], o["id"]), reverse=True)
    account = dict(
        version=p["version"],
        personal=p.get("personal"),
        orderCount=p.get("orderCount"),
        locked=p["locked"],
        available=p["available"],
        sellable=balances.get("CASH", 0),
        balances=balances,
        count=len(working),
        # The list can scroll. Price cells must include all remaining lots.
        working=working,
        recent=next((o for o in p["orders"] if o["symbol"] == symbol), None),
    )
    if "broker" in p:
        live = p["broker"]
        account["broker"] = dict(
            blocked=live["blocked"][symbol],
            account=live["account"],
            label=live.get("labels", {}).get(symbol),
            sequence=live["sequence"],
            inventoryReady=live["inventoryReady"],
            message=live["message"] if live["message"].startswith(symbol + " ") else "",
            pending=[i for i in live["pending"] if i["symbol"] == symbol],
        )
    return account


class FlashFrame:
    """No reference to a mutable market. Serialization happens on a reader thread."""

    def __init__(self, seq, quote, book, issue, paper, sent, policy, theme=None, clock=None):
        self.seq = seq
        self.quote = quote
        self.book = book
        self.issue = issue
        self.paper = paper
        self.sent = sent
        self.policy = policy
        self.theme = theme
        self.clock = clock
        self.lock = Lock()
        self.cache = {}

    def render(self, prior, encode):
        ledger = prior is None or self.paper is not prior.paper
        if ledger in self.cache:
            return self.cache[ledger]
        with self.lock:
            if ledger not in self.cache:
                q, b = self.quote, self.book
                symbol = q["symbol"]
                # Use the same bounds as the execution owner. Do not invent
                # tradable levels while the selected account awaits a contract.
                if "broker" in self.paper:
                    limits = self.paper["broker"]["limits"].get(symbol)
                else:
                    limits = price_limits(q["ref"], symbol) if q["ref"] else None
                body = dict(
                    seq=self.seq,
                    symbol=symbol,
                    price=q["price"],
                    ref=q["ref"],
                    limits=limits,
                    day=q["day"],
                    second=q["second"],
                    problem=self.issue or q["problem"],
                    orderReady=not self.issue and q["orderReady"],
                    bookSecond=b.second if b else None,
                    bids=b.bids if b else (),
                    asks=b.asks if b else (),
                    sent=self.sent,
                    policy=self.policy,
                    theme=self.theme,
                    marketClock=self.clock,
                )
                if ledger:
                    body["paper"] = symbol_ledger(self.paper, symbol)
                self.cache[ledger] = encode(body)
            return self.cache[ledger]


class Channel:
    def __init__(self):
        self.cv = Condition()
        self.readers = 0
        self.current = None
        self.key = None

    def wait(self, prior, closed, timeout=2):
        with self.cv:
            self.cv.wait_for(lambda: self.current is not prior or closed.is_set(), timeout)
            return self.current


class FlashHub:
    """Only retain channels while a ticket is open. One immutable publication per unique symbol."""

    def __init__(self):
        self.channels = {}
        self.policy = dict(revision=0, confirm=True)
        self.lock = Lock()
        self.seq = 0
        self.refresh = 0

    @contextmanager
    def watch(self, symbol):
        with self.lock:
            channel = self.channels.get(symbol)
            if channel is None:
                channel = Channel()
                self.channels = {**self.channels, symbol: channel}
            channel.readers += 1
        try:
            yield channel
        finally:
            with self.lock:
                channel.readers -= 1
                if not channel.readers:
                    self.channels = {s: c for s, c in self.channels.items() if s != symbol}

    def wake(self):
        for channel in self.channels.values():
            with channel.cv:
                channel.cv.notify_all()

    def publish(self, markets, now, issue, paper, sent, theme=None, clock=None):
        refresh = now >= self.refresh
        if refresh:
            self.refresh = now + 500_000_000
        for symbol, channel in self.channels.items():
            m = markets[symbol]
            key = (
                m.day,
                m.revision,
                m.book_revision,
                issue,
                m.blocked.get("tick"),
                m.blocked.get("book"),
                paper["version"],
                self.policy["revision"],
                theme,
            )
            if not refresh and channel.key == key:
                continue
            channel.key = key
            self.seq += 1
            frame = FlashFrame(self.seq, m.summary(now), m.book, issue, paper, sent, self.policy, theme, clock)
            with channel.cv:
                channel.current = frame
                channel.cv.notify_all()
