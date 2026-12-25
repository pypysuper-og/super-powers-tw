"""In-memory execution simulator, isolated from every SDK object."""

from collections import defaultdict, deque
from dataclasses import asdict, dataclass

from .instruments import SHORT, closing, condition, position_key, tradable
from .limits import LOT, OrderLimits, lots
from .market import Market, price_limits, tick_size

CLOSED_HISTORY = 500
ACTIVE = {"waiting", "open", "partial"}


def check(test, message):
    if not test:
        raise ValueError(message)


def integer(value, minimum, maximum, label):
    check(
        type(value) is int and minimum <= value <= maximum,
        f"{label}須介於 {minimum} 到 {maximum} 的整數",
    )
    return value


@dataclass(slots=True)
class Order:
    id: int
    symbol: str
    side: str
    price: int
    qty: int
    tif: str
    trigger: int
    direction: str
    second: int
    day: str
    status: str
    filled: int = 0
    value: int = 0
    rev: int = 0
    priority: int = 0
    condition: str = "CASH"

    @property
    def remaining(self):
        return self.qty - self.filled


@dataclass(slots=True)
class Position:
    qty: int = 0
    cost: int = 0
    realized: int = 0
    day: str = ""


def cell_reduction(intent, rows, cancel_plan):
    """Freeze the visible side/price and reduce newest arrivals first.

    Freeze the candidate order identities independently of personal new-order
    limits. Even a large cancellation may only target the reviewed cell.
    """
    symbol, side, day = (intent.get(k) for k in ("symbol", "side", "day"))
    price = integer(intent.get("price"), 1, 10**8, "委託價（分）")
    qty = lots(intent.get("qty"))
    check(side in ("buy", "sell") and type(day) is str, "請核對方向與交易日")
    cond = condition(intent, side)
    group = [
        row
        for row in rows
        if row["symbol"] == symbol
        and row.get("condition", "CASH") == cond
        and row["day"] == day
        and row["side"] == side
        and row["price"] == price
        and row["status"] in ("open", "partial")
        and row["qty"] > row["filled"]
    ]
    group.sort(key=lambda o: (o["priority"], o["id"]), reverse=True)
    total = sum(o["qty"] - o["filled"] for o in group)
    scope = [[o["id"], o["rev"]] for o in group[:qty]]
    check(
        total
        and type(intent.get("total")) is int
        and intent["total"] == total
        and intent.get("scope") == scope
        and all(type(n) is int for key in intent["scope"] for n in key),
        "該格掛單已變更，請重新點選",
    )
    cut = remaining = min(qty, total)
    items = []
    for order in group:
        item = cancel_plan(order)
        take = min(remaining, item["qty"])
        if take < item["qty"]:
            check(item["tif"] == "ROD", "僅限價 ROD 支援部分減量")
            item.update(op="reduce", remove=take)
        items.append(item)
        remaining -= take
        if not remaining:
            break
    return dict(
        op="reduce",
        condition=cond,
        symbol=symbol,
        day=day,
        side=side,
        price=price,
        qty=qty,
        total=total,
        scope=scope,
        cut=cut,
        items=items,
    )


class Paper:
    def __init__(self):
        self.cash_flow = 0
        self.locked = False
        self.limits = OrderLimits()
        self.created = 0
        self.closed_ids = deque()
        self.orders: dict[int, Order] = {}
        # Published rows are immutable. Retain all active orders and a bounded
        # history of closed ones, without reusing the IDs of retired rows.
        self._rows: dict[int, dict] = {}
        self.positions: dict[str | tuple[str, str], Position] = defaultdict(Position)
        self.fills = deque(maxlen=500)
        self.version = 0
        self.serial = 0
        self.working: dict[str, set[int]] = defaultdict(set)

    @property
    def cash(self):
        return None if self.limits.capital is None else self.limits.capital * 100 + self.cash_flow

    def held_symbols(self):
        return {k if isinstance(k, str) else k[0] for k, p in self.positions.items() if p.qty}

    def _reserve(self, markets, exclude=0):
        # No simulated leverage. Lock both the short proceeds and full notional
        # collateral until covered. Closing orders reserve units independently.
        cash = sum(2 * p.cost for k, p in self.positions.items() if isinstance(k, tuple) and k[1] in SHORT)
        stock = defaultdict(int)
        covers = defaultdict(int)
        for ids in self.working.values():
            for oid in ids:
                if oid == exclude:
                    continue
                o = self.orders[oid]
                if closing(o.condition, o.side):
                    stock[position_key(o.symbol, o.condition)] += o.remaining
                else:
                    high = price_limits(markets[o.symbol].tick.ref, o.symbol)[1]
                    value = o.remaining * (high if o.side == "sell" else o.price or high) * LOT
                    if o.condition == "CASH":
                        short = self.positions.get((o.symbol, "CASH_SELLING"))
                        if short and short.qty and short.day == o.day:
                            units = min(o.remaining, short.qty - covers[o.symbol])
                            covers[o.symbol] += units
                            value -= min(value, 2 * short.cost * units // short.qty)
                    cash += value
        return cash, stock, covers

    def prepare(self, intent, markets: dict[str, Market], now: int, blocked: str) -> dict:
        """Validate on preview AND commit. All amounts refer to the same immutable intent."""
        op = intent.get("op")
        if op == "reduce":
            symbol = intent.get("symbol")
            check(
                type(symbol) is str and symbol in markets and markets[symbol].day == intent.get("day"),
                "商品或交易日已變更",
            )
            return cell_reduction(
                intent,
                (asdict(self.orders[k]) for k in self.working.get(symbol, ())),
                lambda row: self._cancel_plan(self.orders[row["id"]]),
            )
        check(op in ("new", "cancel", "replace", "cancel_all", "lock"), "不支援的指令")
        if op == "lock":
            check(type(intent.get("locked")) is bool, "請指定鎖定狀態")
            return {"op": op, "locked": intent["locked"]}
        if op == "cancel_all":
            items = [self._cancel_plan(o) for o in self.orders.values() if o.status in ACTIVE]
            check(items, "目前沒有可刪除的委託")
            return {"op": op, "items": items}
        info = {}
        if op != "new":
            oid = integer(intent.get("id"), 1, max(self.created, 1), "委託編號")
            old = self.orders.get(oid)
            check(old and old.status in ACTIVE, "委託已結束")
            if "rev" in intent:
                check(intent["rev"] == old.rev, "委託狀態已變更，請重新確認")
            info = dict(id=oid, rev=old.rev)
            cond = old.condition
            check(intent.get("condition", cond) == cond, "不可變更原單交易類別")
            if op == "cancel":
                return self._cancel_plan(old)
            check(old.status != "waiting" and old.price, "此單不支援改價")
            symbol, side, qty = old.symbol, old.side, old.remaining
            tif, trigger, direction = old.tif, 0, ""
        else:
            symbol, side = intent.get("symbol"), intent.get("side")
            check(isinstance(symbol, str) and symbol in markets, "請選擇可用股票")
            check(side in ("buy", "sell"), "請選擇買賣別")
            cond = condition(intent, side)
            qty = lots(intent.get("qty"))
            tif = intent.get("tif")
            check(tif in ("ROD", "IOC", "FOK"), "請選擇委託效期")
            trigger = integer(intent.get("trigger", 0), 0, 10**8, "觸發價（分）")
            direction = intent.get("direction", "") if trigger else ""
            check(not trigger or direction in ("gte", "lte"), "請選擇觸價方向")
        check(tradable(symbol), "此商品僅支援看盤，委託限普通股及支援的台幣 ETF")
        check(not self.locked, "已鎖定新單與改價")
        market = markets[symbol]
        reason = blocked or market.problem(now)
        check(not reason, reason)
        check(market.tick.ref > 0, "缺少參考價")
        low, high = price_limits(market.tick.ref, symbol)
        price = integer(intent.get("price"), 0, 10**8, "委託價（分）")
        check(price or tif != "ROD", "市價僅支援 IOC 或 FOK")
        if op == "replace":
            check(price and price != old.price, "請輸入不同的限價")
            info["before"] = old.price
        for p in (price, trigger):
            if p:
                check(low <= p <= high, "價格超出模擬區間")
                check(p % tick_size(p, symbol) == 0, "價格不符合商品升降單位")
        self.limits.validate(qty, price, high, created=self.created if op == "new" else None)
        key = position_key(symbol, cond)
        prior = self.positions.get((symbol, "CASH_SELLING"))
        check(not prior or not prior.qty or prior.day == market.day,
              "前一交易日有未回補的模擬先賣部位，請重啟模擬")
        if closing(cond, side):
            _, held, _ = self._reserve(markets, info.get("id", 0))
            pos = self.positions.get(key)
            check(pos and pos.qty - held[key] >= qty,
                  "可回補融券張數不足" if cond in SHORT else "可賣張數不足，請核對交易類別")
        elif self.cash is not None:
            cash, _, covers = self._reserve(markets, info.get("id", 0))
            value = (high if side == "sell" else price or high) * LOT * qty
            if cond == "CASH":
                short = self.positions.get((symbol, "CASH_SELLING"))
                if short and short.qty and short.day == market.day:
                    units = min(qty, short.qty - covers[symbol])
                    value -= min(value, 2 * short.cost * units // short.qty)
            check(value <= self.cash - cash, "超過個人設定的模擬可用資金")
        return dict(
            op=op,
            condition=cond,
            symbol=symbol,
            day=market.day,
            qty=qty,
            price=price,
            side=side,
            tif=tif,
            trigger=trigger,
            direction=direction,
            **info,
        )

    @staticmethod
    def _cancel_plan(o):
        # Use the same immutable values for review and execution even if SSE lags a fill.
        return dict(
            op="cancel",
            id=o.id,
            rev=o.rev,
            symbol=o.symbol,
            side=o.side,
            condition=o.condition,
            qty=o.remaining,
            price=o.price,
            trigger=o.trigger,
            direction=o.direction,
            tif=o.tif,
        )

    def commit(self, plan, markets, now, blocked):
        checked = self.prepare(plan, markets, now, blocked)
        check(plan == checked, "委託狀態已變更，請重新確認")
        op = plan["op"]
        self.version += 1
        if op == "lock":
            self.locked = plan["locked"]
            return {"locked": self.locked, "version": self.version}
        if op == "reduce":
            for item in plan["items"]:
                o = self.orders[item["id"]]
                if item["op"] == "cancel":
                    self._finish(o, "cancelled")
                else:
                    o.qty -= item["remove"]
                    o.rev += 1
                    # Quantity-only reductions retain the original priority.
            return dict(reduced=plan["cut"], left=plan["total"] - plan["cut"], price=plan["price"])
        if op in ("cancel", "cancel_all"):
            ids = [plan["id"]] if op == "cancel" else [item["id"] for item in plan["items"]]
            for oid in ids:
                self._finish(self.orders[oid], "cancelled")
            return {"cancelled": ids}
        m = markets[plan["symbol"]]
        if op == "new":
            self.created += 1
            oid = self.created
            fields = {k: v for k, v in plan.items() if k != "op"}
            o = Order(
                oid, second=m.tick.second, status="waiting" if plan["trigger"] else "open", **fields
            )
            self.orders[oid] = o
            self.working[m.symbol].add(oid)
        else:
            o = self.orders[plan["id"]]
            o.price = plan["price"]
            o.rev += 1
        o.priority = self.version
        if o.status != "waiting":
            self._match(o, m)
        return asdict(o)

    def _finish(self, order, status):
        order.status = status
        order.rev += 1
        self.working[order.symbol].discard(order.id)
        self.closed_ids.append(order.id)
        if len(self.closed_ids) > CLOSED_HISTORY:
            retired = self.closed_ids.popleft()
            del self.orders[retired]
            self._rows.pop(retired, None)
        self.version += 1

    def expire(self, symbol):
        for oid in tuple(self.working.get(symbol, ())):
            self._finish(self.orders[oid], "expired")

    def advance(self, m: Market, trade: bool, now: int):
        if not self.working.get(m.symbol) or m.problem(now):
            return
        ready = []
        for oid in self.working[m.symbol]:
            o = self.orders[oid]
            if o.status == "waiting":
                if not trade:
                    continue
                if m.tick.price >= o.trigger if o.direction == "gte" else m.tick.price <= o.trigger:
                    o.status = "open"
                    o.rev += 1
                    self.version += 1
                    o.priority = self.version
                else:
                    continue
            ready.append(o)
        for order in sorted(
            ready,
            key=lambda o: (
                o.side,
                0 if not o.price else 1,
                -o.price if o.side == "buy" else o.price,
                o.priority,
            ),
        ):
            self._match(order, m)

    def _match(self, o: Order, m: Market):
        levels = m.liquidity[o.side]
        candidates = []
        remaining = o.remaining
        low, high = price_limits(m.tick.ref, m.symbol)
        for i, (px, qty) in enumerate(levels):
            if not qty or not low <= px <= high or px % tick_size(px, o.symbol):
                continue
            if o.price and (px > o.price if o.side == "buy" else px < o.price):
                break
            fill = min(qty, remaining)
            candidates.append((i, px, fill))
            remaining -= fill
            if not remaining:
                break
        if o.tif == "FOK" and remaining:
            self._finish(o, "cancelled")
            return
        for i, px, qty in candidates:
            levels[i] = (px, levels[i][1] - qty)
            value = px * qty * LOT
            self.cash_flow += value if o.side == "sell" else -value
            position = self.positions[position_key(o.symbol, o.condition)]
            if closing(o.condition, o.side):
                self._close(position, qty, value, o.condition in SHORT)
            else:
                opened = qty
                if o.condition == "CASH":
                    short = self.positions.get((o.symbol, "CASH_SELLING"))
                    if short and short.qty:
                        cover = min(qty, short.qty)
                        self._close(short, cover, px * cover * LOT, True)
                        opened -= cover
                position.day = o.day
                position.qty += opened
                position.cost += px * opened * LOT
            self.serial += 1
            self.fills.appendleft(
                dict(
                    id=self.serial,
                    order=o.id,
                    condition=o.condition,
                    symbol=o.symbol,
                    day=o.day,
                    second=max(m.tick.second, m.book.second),
                    side=o.side,
                    qty=qty,
                    price=px,
                )
            )
            o.filled += qty
            o.value += value
            o.rev += 1
            self.version += 1
        if not o.remaining:
            self._finish(o, "filled")
        elif o.tif == "IOC":
            self._finish(o, "cancelled")
        elif o.filled:
            o.status = "partial"

    @staticmethod
    def _close(position, qty, value, short):
        cost = (position.cost * qty + position.qty // 2) // position.qty
        position.cost -= cost
        position.qty -= qty
        position.realized += cost - value if short else value - cost

    def snapshot(self, markets):
        reserved, held, covers = self._reserve(markets)
        rows = []
        for order in reversed(self.orders.values()):
            row = self._rows.get(order.id)
            if row is None or row["rev"] != order.rev:
                row = self._rows[order.id] = asdict(order)
            rows.append(row)
        positions = []
        # The browser marks positions with the current quote even if the ledger didn't change.
        for key, p in self.positions.items():
            symbol, cond = (key, "CASH") if isinstance(key, str) else key
            positions.append(
                dict(
                    symbol=symbol,
                    qty=p.qty,
                    cost=p.cost,
                    realized=p.realized,
                    condition=cond,
                    sellable=p.qty - (covers[symbol] if cond == "CASH_SELLING" else held[key]),
                )
            )
        return dict(
            version=self.version,
            personal=self.limits.snapshot(),
            orderCount=self.created,
            closedHistory=CLOSED_HISTORY,
            cash=self.cash,
            cashFlow=self.cash_flow,
            available=None if self.cash is None else self.cash - reserved,
            locked=self.locked,
            positions=positions,
            fills=tuple(self.fills),
            fillCount=self.serial,
            orders=rows,
        )
