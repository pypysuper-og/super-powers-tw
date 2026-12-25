"""Single-writer order state for the selected securities account. No local matching."""

from queue import Empty
from time import monotonic, perf_counter_ns

from .broker import (
    INVENTORY_TTL,
    MAX_WAIT,
    REPORT_TTL,
    VERBS,
    Broker,
    Observation,
    Request,
    cell_state,
    day_at,
)
from .instruments import CONDITIONS, closing, condition, position_key, tradable
from .limits import OrderLimits, lots
from .market import FRESH_NS, tick_size
from .paper import ACTIVE, cell_reduction, check, integer


class LiveLedger:
    def __init__(self, broker: Broker, label, *, saved_limits=None):
        self.broker, self.label = broker, label
        self.current = Observation()
        self.issue = "正在核對券商帳務"
        self.version = self.serial = self.epoch = 0
        self.locked = False
        self.limits = OrderLimits()
        self.saved_limits = saved_limits
        self.busy = False
        self.ids = {}
        self.orders = {}
        self.positions = {}
        self.fills = []
        self.pending = []
        self.revision = 0
        self.last_sync = 0
        self.reconnecting = False
        self.required_check = 0
        self.inventory_ready = False

    def interrupt(self):
        self.epoch += 1
        self.reconnecting = True
        self.version += 1
        self.required_check = self.broker.request_refresh()

    def refresh(self):
        now = monotonic()
        check(now - self.last_sync >= 3, "剛剛已要求核對，請稍候")
        self.last_sync = now
        self.broker.request_refresh()
        return {"requested": True}

    def _id(self, oid):
        return self.ids.setdefault(oid, len(self.ids) + 1)

    def _apply(self, obs):
        book = obs.reports
        if not book.preserves(self.current.reports):
            self.issue = "券商回報缺筆或狀態倒退，請核對原單"
            return
        revised = {}
        for oid, data in book.orders.items():
            key = self._id(oid)
            prior = self.orders.get(key)
            item = dict(data, id=key, rev=prior["rev"] if prior else -1)
            if item != prior:
                self.revision += 1
                item["rev"] = self.revision
            revised[key] = item
        self.orders = revised
        self.fills = [
            dict(row, order=self._id(row["brokerId"]), execution=key[2])
            for key, row in reversed(book.fills.items())
        ]
        if obs.positions is not None:
            self.positions = {
                code: dict(p, sellable=self.broker._sellable(book, p))
                for code, p in obs.positions.items()
            }
        self.current = obs
        self.issue = ""
        self.reconnecting = obs.checked < self.required_check
        if obs.sequence >= self.serial:
            self.busy = False

    def drain(self):
        """Consume snapshots on the market owner. Advance versions only on visible changes."""
        initial = self.version
        now = monotonic()
        while True:
            try:
                obs = self.broker.results.get_nowait()
            except Empty:
                break
            if obs.issue:
                if self.issue != obs.issue:
                    self.issue = obs.issue
                    self.version += 1
                continue
            prior = self.current
            changed = (
                self.issue
                or self.reconnecting
                or self.busy
                or prior.sequence != obs.sequence
                or prior.message != obs.message
                or prior.batch != obs.batch
                or prior.reports != obs.reports
                or prior.positions != obs.positions
                or prior.inventory_stamp != obs.inventory_stamp
                or prior.labels != obs.labels
                or prior.contracts != obs.contracts
            )
            if changed:
                self._apply(obs)
                self.version += 1
            else:
                self.current = obs
        cur = self.current
        if cur.read_at and now - cur.read_at > REPORT_TTL and not self.issue:
            self.issue = "帳務更新逾時，請核對券商連線"
            self.version += 1
        if self.inventory_ready != self.inventory_ok:
            self.inventory_ready = self.inventory_ok
            self.version += 1
        pending = [
            dict(
                symbol=p["symbol"],
                op=p["op"],
                side=p["side"],
                condition=p["condition"],
                qty=p.get("remove", p["qty"]),
                price=p["price"],
                brokerId=p.get("brokerId", ""),
                unknown=lost or now - started >= MAX_WAIT,
            )
            for p, started, lost in cur.pending
        ]
        if self.pending != pending:
            self.pending = pending
            self.version += 1
        return initial != self.version

    def _block(self, symbol):
        if self.issue:
            return self.issue
        if self.reconnecting:
            return "中斷後正在核對帳務"
        if self.busy:
            return "正在送出，請稍候"
        if self.current.reports is None or monotonic() - self.current.read_at > REPORT_TTL:
            return "等待帳務更新"
        return self.current.reports.issues.get(symbol, "")

    def pending_reason(self, symbol, oid=None):
        for item in self.pending:
            if item["symbol"] == symbol and (not oid or oid == item["brokerId"]):
                return (
                    "結果未明，請核對券商，勿重送"
                    if item["unknown"]
                    else VERBS[item["op"]] + "待券商回報"
                )
        return ""

    @property
    def inventory_ok(self):
        return bool(
            not self.issue and not self.reconnecting
            and self.current.positions is not None
            and self.current.inventory_at
            and monotonic() - self.current.inventory_at <= INVENTORY_TTL
        )

    def _ready(self, symbol):
        reason = self._block(symbol) or self.pending_reason(symbol)
        if reason:
            return reason
        if symbol not in (self.current.contracts or {}):
            return "等待當日商品檔與價格區間"
        return ""

    def snapshot(self, markets):
        cur = self.current
        positions = [
            p if self.inventory_ok else dict(p, sellable=None) for p in self.positions.values()
        ]
        pending_ids = {item["brokerId"] for item in self.pending}
        orders = [
            dict(o, controllable=False)
            if o["controllable"] and (self.issue or self.reconnecting or o["brokerId"] in pending_ids)
            else o
            for o in reversed(self.orders.values())
        ]
        return dict(
            version=self.version,
            personal=self.limits.snapshot(),
            locked=self.locked,
            cash=None,
            available=None,
            positions=positions,
            fills=self.fills,
            fillCount=len(self.fills),
            orders=orders,
            broker=dict(
                account=self.label,
                labels=cur.labels or {},
                inventoryTime=cur.inventory_stamp,
                inventoryReady=self.inventory_ok,
                message=cur.message,
                batch=cur.batch,
                sequence=cur.sequence,
                pending=self.pending,
                issue=self.issue or ("中斷後正在核對帳務" if self.reconnecting else ""),
                blocked={s: self._ready(s) for s in markets},
                limits={s: (v[0], v[2]) for s, v in (cur.contracts or {}).items()},
                checking=self.busy,
                synced=cur.read_at > 0 and not self.issue and not self.reconnecting,
            ),
        )

    def prepare(self, intent, markets, now, blocked):
        op = intent.get("op")
        check(op in ("new", "replace", "cancel", "reduce", "lock", "cancel_all"), "不支援的實單操作")
        if op == "lock":
            check(type(intent.get("locked")) is bool, "請指定鎖定狀態")
            return dict(op=op, locked=intent["locked"])
        check(not blocked, blocked)
        check(day_at(self.broker.wall()) == self.broker.day, "交易日已變更，請重新登入")
        if op == "reduce":
            symbol = intent.get("symbol")
            check(
                type(symbol) is str and symbol in markets and intent.get("day") == self.broker.day,
                "商品或交易日已變更",
            )
            return cell_reduction(
                intent,
                self.orders.values(),
                lambda row: self.prepare(
                    dict(op="cancel", id=row["id"], rev=row["rev"]), markets, now, blocked
                ),
            )
        if op == "cancel_all":
            items = [
                self.prepare(dict(op="cancel", id=o["id"], rev=o["rev"]), markets, now, blocked)
                for o in self.orders.values()
                if o["status"] in ACTIVE and o["controllable"]
            ]
            check(items, "沒有可核對的整張在途委託")
            skipped = sum(o["status"] in ACTIVE and not o["controllable"] for o in self.orders.values())
            return dict(op=op, items=items, skipped=skipped)
        if op == "new":
            check(not intent.get("trigger") and not intent.get("direction"), "觸價單僅供本機模擬")
            symbol, side, tif = intent.get("symbol"), intent.get("side"), intent.get("tif")
            check(isinstance(symbol, str) and symbol in markets, "請選擇已訂閱股票")
            check(side in ("buy", "sell"), "請選擇方向")
            check(tif in ("ROD", "IOC", "FOK"), "效期不符")
            qty = lots(intent.get("qty"))
            plan = dict(op=op, day=self.broker.day, symbol=symbol, side=side, tif=tif, qty=qty,
                        condition=condition(intent, side))
        else:
            key = integer(intent.get("id"), 1, len(self.ids), "委託編號")
            o = self.orders.get(key)
            check(o and o["status"] in ACTIVE, "原單已結束")
            check(o["controllable"], "原單與 SDK 狀態尚未一致，請核對券商")
            check(
                type(intent.get("rev")) is int and intent["rev"] == o["rev"], "原單已變更，請重新確認"
            )
            symbol = o["symbol"]
            check(intent.get("condition", o["condition"]) == o["condition"], "不可變更原單交易類別")
            plan = {
                k: o[k]
                for k in (
                    "id",
                    "rev",
                    "symbol",
                    "day",
                    "side",
                    "condition",
                    "brokerId",
                    "market",
                    "price",
                    "tif",
                    "filled",
                )
            }
            plan.update(op=op, qty=o["qty"] - o["filled"])
            if op == "cancel":
                reason = self._block(symbol) or self.pending_reason(symbol, o["brokerId"])
                check(not reason, reason)
                return plan
            check(o["price"] and o["tif"] == "ROD", "僅能修改限價 ROD 委託")
            plan["before"] = o["price"]
        check(tradable(symbol), "此商品僅支援看盤，委託限普通股及支援的台幣 ETF")
        check(not self.locked, "已鎖定新單與改價")
        reason = self._ready(symbol)
        check(not reason, reason)
        market = markets[symbol]
        reason = market.problem(now)
        check(not reason, reason)
        check(market.day == self.broker.day, "行情交易日不符")
        low, ref, high = self.current.contracts[symbol]
        check(market.tick.ref == ref, "商品檔與行情參考價不一致")
        px = integer(intent.get("price"), 0, 10**8, "委託價（分）")
        check(px or (op == "new" and plan["tif"] in ("IOC", "FOK")), "市價僅支援 IOC 或 FOK")
        if px:
            check(low <= px <= high and px % tick_size(px, symbol) == 0, "超出漲跌停區間或升降單位不符")
            check(px != plan.get("before"), "請輸入不同的限價")
        self.limits.validate(plan["qty"], px, high)
        cond = plan["condition"]
        if op == "new" and closing(cond, plan["side"]):
            check(self.inventory_ok, CONDITIONS[cond] + "庫存待核對，請重新整理")
            position = self.positions.get(position_key(symbol, cond), {})
            check(position.get("sellable", 0) >= plan["qty"],
                  "可回補融券整張不足" if cond == "SHORT_SELLING" else "可賣" + CONDITIONS[cond] + "整張不足")
        return dict(plan, price=px)

    def commit(self, plan, markets, now, blocked, *, valid=lambda: True):
        check(plan == self.prepare(plan, markets, now, blocked), "委託狀態已變更，請重新確認")
        check(valid(), "視窗或授權已失效")
        if plan["op"] == "lock":
            self.locked = plan["locked"]
            self.epoch += 1
            self.version += 1
            return {"locked": self.locked, "version": self.version}
        items = plan.get("items") or [plan]
        epoch, limits = self.epoch, self.limits
        self.serial += 1
        self.busy = True
        self.version += 1
        deadline = monotonic() + 2
        market = None
        if plan["op"] in ("new", "replace"):
            market = markets[plan["symbol"]]
            reference = market.tick.ref
            age = perf_counter_ns() - min(market.tick.received, market.book.received)
            deadline = min(deadline, monotonic() + (FRESH_NS - age) / 1e9)

        def can_send():
            if self.epoch != epoch or not valid() or self.broker.stopped.is_set():
                return False
            # A trading halt or invalid quote can arrive during the SDK readback.
            # Cancels and decrements do not require a fresh market.
            return market is None or (
                self.limits is limits
                and (not self.saved_limits or self.saved_limits() is limits)
                and not market.problem(perf_counter_ns())
                and market.day == plan["day"]
                and market.tick is not None
                and market.tick.ref == reference
            )

        cell = cell_state(self.current.reports, plan) if plan["op"] == "reduce" else ()
        self.broker.submit(Request(self.serial, items, deadline, can_send, cell))
        return dict(queued=True, count=len(items), serial=self.serial)
