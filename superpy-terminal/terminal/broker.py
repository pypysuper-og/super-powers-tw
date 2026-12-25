"""Desktop-only SuperPy execution. SDK calls never run on the market/HTTP threads."""

from concurrent.futures import Future
from dataclasses import dataclass
from datetime import datetime
from queue import Empty, SimpleQueue
from threading import Event, Lock, Thread
from time import monotonic

from .accounts import quiet_sdk
from .broker_reports import inventory, number, realized_rows, reports, text, verify_account
from .broker_reports import rows
from .instruments import CONDITIONS, closing, etf, listed, position_key
from .paper import LOT, check
from .superpy import TAIPEI, instrument_labels

TASKS = {"new": "NewOrder", "replace": "UpdatePrice", "cancel": "CancelOrder", "reduce": "UpdateQty"}
VERBS = {"new": "新單", "replace": "改價", "cancel": "刪單", "reduce": "減量"}
MAX_WAIT = 8
REPORT_TTL = 8
INVENTORY_TTL = 40


def clock():
    return datetime.now(TAIPEI)


def day_at(now):
    return now.strftime("%Y%m%d")


def contract_prices(table, symbols):
    result = {}
    for symbol in symbols:
        item = table.get(symbol)
        if item is None:
            continue
        get = item.get if isinstance(item, dict) else lambda key: getattr(item, key, None)
        try:
            lower, ref, upper = (number(get(k), 100) for k in ("bear_limit", "ref_price", "bull_limit"))
            if (
                text(get("symbol")) == symbol
                and text(get("market")).lower() in ("tse", "otc", "twse", "tpex")
                and 0 < lower <= ref <= upper
            ):
                result[symbol] = (lower, ref, upper)
        except ValueError:
            continue
    return result


@dataclass
class Request:
    serial: int
    items: list
    deadline: float
    valid: object
    cell: tuple = ()


def cell_state(book, target):
    """Only this confirmed cell participates in the final broker readback."""
    return tuple(
        sorted(
            (o["brokerId"], o["priority"], o["qty"], o["filled"], o["controllable"])
            for o in book.orders.values()
            if o["status"] in ("open", "partial")
            and all(o[k] == target[k] for k in ("symbol", "day", "side", "price", "condition"))
        )
    )


@dataclass
class Observation:
    sequence: int = 0
    reports: object = None
    positions: object = None
    inventory_at: float = 0
    contracts: object = None
    read_at: float = 0
    pending: tuple = ()
    message: str = ""
    issue: str = ""
    labels: dict | None = None
    inventory_stamp: str = ""
    checked: int = 0
    batch: tuple = ()


@dataclass
class Pending:
    plan: dict
    trade: object
    operation: object
    started: float

    def observe(self, book):
        """An API return or a callback with a matching price is not a receipt."""
        p = self.plan
        action = p["op"]
        label = p["symbol"] + " " + (CONDITIONS[p["condition"]] if p["condition"] != "CASH" else "") + VERBS[action]
        status = getattr(getattr(self.operation, "status", None), "name", "")
        if status == "Failed":
            code = next(
                (
                    code
                    for (oid, _, _, cnt), code in book.failures.items()
                    if cnt
                    and cnt == text(getattr(self.operation, "nid", ""))
                    and oid
                    == (
                        p.get("brokerId")
                        or text(getattr(getattr(self.trade, "order", None), "order_id", ""))
                    )
                ),
                "",
            )
            return label + "遭拒" + (" · " + code if code else "，請核對券商回報")
        oid = p.get("brokerId") or text(getattr(getattr(self.trade, "order", None), "order_id", ""))
        row = book.orders.get(oid)
        if (
            not row
            or p["symbol"] in book.issues
            or any(row[k] != p[k] for k in ("symbol", "day", "side", "tif", "condition"))
        ):
            return ""
        if action == "new":
            if row["qty"] != p["qty"] or row["price"] != p["price"]:
                return ""
            return label + "已回報 · " + oid
        if row["status"] == "filled":
            return label + "前原單已成交 · " + oid
        if row["status"] == "cancelled":
            return p["symbol"] + " 已刪單 · " + oid
        if action == "reduce" and row["qty"] == p["qty"] + p["filled"] - p["remove"]:
            return label + f" {p['remove']} 張已回報 · " + oid
        if action == "replace" and row["price"] == p["price"]:
            return label + "已回報 · " + oid
        return ""


class Broker:
    """One authenticated owner. Read reports on callbacks and periodically while open."""

    def __init__(self, api, sdk, expected, symbols, *, wall=clock, on_report=None):
        self.api, self.sdk, self.expected = api, sdk, expected
        self.symbols = self.inventory_symbols = self.requested_symbols = frozenset(symbols)
        self.wall = wall
        self.day = day_at(wall())
        self.requested_check = self.checked = 0
        self.batch = ()
        self.wake = Event()
        self.stopped = Event()
        self.jobs = SimpleQueue()
        self.profit_guard = Lock()
        self.profit_queries = SimpleQueue()
        self.results = SimpleQueue()
        self.on_report = on_report
        self.thread = Thread(target=self._run, name="superpy-account", daemon=True)
        self.pending = []
        self.message = ""
        self.sequence = 0
        self.contracts = {}
        self.labels = {}
        self.inventory_stamp = ""
        self.positions = None
        self.inventory_at = self.next_inventory = self.next_contracts = 0
        self.fill_keys = None
        self.bound = False
        self.last_book = None

    def start(self):
        self.thread.start()

    def close(self):
        self.stopped.set()
        self.wake.set()
        if self.thread.is_alive():
            self.thread.join()

    def notify(self, _event):
        # May run synchronously, even before create_order has returned.
        self.wake.set()

    def track(self, symbols):
        # Keep previously seen order histories available for preserves() and late fills.
        requested = self.requested_symbols.union(symbols)
        if self.requested_symbols != requested:
            self.requested_symbols = requested
            self.wake.set()

    def request_refresh(self):
        # The engine is the sole requester. A receipt from an in-flight poll
        # cannot satisfy a later reconnect, even when it arrives after it.
        self.requested_check += 1
        self.wake.set()
        return self.requested_check

    def submit(self, request):
        self.jobs.put(request)
        self.wake.set()

    def request_profit(self, retired):
        """A manual read. Only this HTTP caller waits, never the market writer."""
        check(self.thread.is_alive() and not self.stopped.is_set(), "帳務連線已關閉")
        check(self.profit_guard.acquire(blocking=False), "已有損益查詢進行中")
        future = Future()
        try:
            self.profit_queries.put((future, retired))
            self.wake.set()
            return future.result(timeout=MAX_WAIT)
        except TimeoutError:
            future.cancel()
            raise ValueError("損益查詢逾時，未取得結果") from None
        finally:
            self.profit_guard.release()

    def _profit(self, healthy):
        try:
            future, retired = self.profit_queries.get_nowait()
        except Empty:
            return
        if not future.set_running_or_notify_cancel():
            return
        if not healthy or retired.is_set() or self.pending or not self.jobs.empty():
            future.set_exception(ValueError("帳務待核對或有委託處理中，未查詢損益"))
            return
        try:
            self._verify()
            table = self.api.Account.RealizePL(FType="M", StartDate=self.day, EndDate=self.day)
            self._verify()
            result = realized_rows(table, self.expected, self.symbols, self.day)
            check(not retired.is_set(), "視窗已關閉")
            future.set_result(dict(day=self.day, at=self.wall().strftime("%H:%M:%S"), rows=result))
        except Exception:
            future.set_exception(ValueError("已實現損益未取得或無法核對，請檢查帳號及交易日"))

    def _verify(self):
        check(not self.stopped.is_set() and day_at(self.wall()) == self.day, "請重新登入")
        verify_account(self.api, self.expected)

    def _read(self):
        self._verify()
        data = reports(
            self.api.Account.OrderReport(),
            self.api.Account.ExecReport(),
            self.api.Order.get_trades(),
            self.expected,
            self.symbols,
            self.day,
        )
        self._verify()
        return data

    def _load_account(self, book, force):
        now = monotonic()
        if (
            self.wall().hour >= 8
            and (force or now >= self.next_contracts)
            and self.symbols.difference(self.contracts)
        ):
            self.next_contracts = now + 30
            try:
                table = self.api.Order.contract("dic")
                self.contracts = contract_prices(table, self.symbols)
            except Exception:
                self.contracts = {}
                self.labels = {}
            else:
                # Optional display fields have no effect on price validation.
                try:
                    self.labels = instrument_labels(table, self.symbols)
                except Exception:
                    self.labels = {}
        keys = frozenset(book.fills)
        if force or now >= self.next_inventory or self.fill_keys != keys:
            self.fill_keys = keys
            try:
                self.positions = inventory(
                    self.api.Account.InventorySum("B"), self.expected, self.inventory_symbols
                )
                self.inventory_at = monotonic()
                self.inventory_stamp = self.wall().strftime("%H:%M:%S")
            except Exception:
                self.positions = None
                self.inventory_at = 0
            self.next_inventory = monotonic() + 30
            # Accounting can block for seconds. Never publish the pre-query order state.
            book = self._read()
            if keys != frozenset(book.fills):
                self.inventory_at = 0
                self.wake.set()
        return book

    def _resolve(self, book):
        pending = []
        for item in self.pending:
            message = item.observe(book)
            if message:
                self.message = message
            else:
                pending.append(item)
        self.pending = pending

    def _allowed(self, p, book):
        symbol = p["symbol"]
        if symbol in book.issues or self.day != p["day"] or not book.preserves(self.last_book):
            return False
        if p["op"] != "new":
            row = book.orders.get(p["brokerId"])
            if not row or not row["controllable"]:
                return False
            if any(p[k] != row[k] for k in ["symbol", "side", "tif", "market", "filled", "condition"]):
                return False
            if row["qty"] - row["filled"] != p["qty"] or row["price"] != p.get("before", p["price"]):
                return False
        if p["op"] == "new" and closing(p["condition"], p["side"]):
            if not self.positions or monotonic() - self.inventory_at > INVENTORY_TTL:
                return False
            if self.fill_keys != frozenset(book.fills):
                return False
            position = self.positions.get(position_key(symbol, p["condition"]))
            if not position or p["qty"] > self._sellable(book, position):
                return False
        return True

    @staticmethod
    def _sellable(book, pos):
        held = sum(
            o["qty"] - o["filled"]
            for o in book.orders.values()
            if o["symbol"] == pos["symbol"]
            and o["status"] in ("open", "partial")
            and o["condition"] == pos["condition"]
            and closing(o["condition"], o["side"])
        )
        return max(0, min(pos["sellable"], pos["qty"] - held))

    def _send(self, p):
        order, sdk = self.api.Order, self.sdk
        if p["op"] == "cancel":
            return order.cancel_order(p["brokerId"])
        if p["op"] == "reduce":
            # SuperPy update_order takes the amount to subtract, not the target remainder.
            return order.update_order(p["brokerId"], qty=p["remove"])
        if p["op"] == "replace":
            return order.update_order(p["brokerId"], price=p["price"] / 100)
        return order.create_order(
            action=sdk.Action.Buy if p["side"] == "buy" else sdk.Action.Sell,
            symbol=p["symbol"],
            qty=p["qty"],
            price=p["price"] / 100 if p["price"] else sdk.PriceType.MKT,
            time_in_force=getattr(sdk.TimeInForce, p["tif"]),
            order_cond=getattr(sdk.OrderCond, p.get("condition", "CASH")),
            odd_lot=sdk.OddLot.Common,
            name="SuperPowers",
        )

    def _check_product(self, p):
        # Run on the account worker, never on the price or UI thread. Re-read
        # account and reports after this potentially blocking SDK operation.
        if p["op"] not in ("new", "replace"):
            return
        symbol, cond = p["symbol"], p["condition"]
        if cond == "CASH" and not etf(symbol):
            return
        check(cond in CONDITIONS and hasattr(self.sdk.OrderCond, cond), "SDK 不支援此交易類別")
        try:
            data = rows(self.api.Order.TSECreditInfo(symbol))
        except Exception:
            raise ValueError("商品交易資格查詢失敗") from None
        check(len(data) == 1, "商品交易資格資料不完整")
        row = data[0]
        def field(name):
            return text(row.get(name))

        check(field("StockNo") == symbol and field("ErrCode") == "0", "商品交易資格無法核對")
        product = listed()[1].get(symbol)
        market = "0" if product and product[3] == "上櫃" else "H"
        check(product and field("Market") == market, "商品市場無法核對")
        check(field("Currency") == "TWD" and number(field("TradeUnit")) == LOT,
              "僅支援新臺幣、每張 1,000 單位的商品")
        check(field("DealStatus") == "0", "商品交易狀態非一般交易")
        if cond == "CASH" or closing(cond, p["side"]):
            return
        if cond == "CASH_SELLING":
            check(field("DTCode") == "X", "商品未開放現股先賣")
        else:
            prefix = "Margin" if cond == "MARGIN" else "Short"
            check(field(prefix + "Status") == "0" and number(field(prefix + "Rate")) > 0,
                  CONDITIONS[cond] + "資格受限")
            check(field("StopMark") in ("0", "**"), "停資停券狀態待核對")
            begin, end = field(prefix + "DateB"), field(prefix + "DateE")
            check(begin.isdigit() and end.isdigit() and (not int(begin) or
                  int(begin) > int(self.day) or 0 < int(end) < int(self.day)), "停資停券期間待核對")
            quota = field("MarignQty" if cond == "MARGIN" else "ShortQty")
            check(quota == "不限" or number(quota) >= p["qty"], CONDITIONS[cond] + "配額不足")
        if p["side"] == "sell" and field("MarkM") != "Y":
            check(p["price"] >= self.contracts[symbol][1], "平盤下放空資格未確認，請用平盤以上限價")

    def _dispatch(self, request):
        # Every batch member has a frozen original and is dispatched at most once.
        # No blanket cancel_order_all: other apps and accounts may have new orders.
        for index, p in enumerate(request.items):
            try:
                self._check_product(p)
            except ValueError as exc:
                return p["symbol"] + " 未送出 · " + str(exc)
            book = self._read()
            if index == 0 and request.cell and cell_state(book, p) != request.cell:
                return p["symbol"] + " 未送出，該格掛單已變更，請核對明細"
            if not self._allowed(p, book) or not request.valid() or monotonic() >= request.deadline:
                reason = " 後續未送出" if index else " 未送出"
                return p["symbol"] + reason + "，原單、帳務或連線已變更，請核對明細"
            item = Pending(p, None, None, monotonic())
            self.pending.append(item)
            self.message = p["symbol"] + " " + VERBS[p["op"]] + "待券商回報"
            try:
                if len(request.items) > 1:
                    self.batch = (len(request.items), index + 1)
                item.trade = self._send(p)
                operations = getattr(item.trade, "operations", ())
                if operations and getattr(operations[-1].task, "name", "") == TASKS[p["op"]]:
                    item.operation = operations[-1]
                if (
                    item.trade is None
                    or getattr(getattr(item.operation, "status", None), "name", "") == "Failed"
                ):
                    return
            except Exception:
                # Once the method was entered, an exception cannot prove non-delivery.
                return

    def _poll(self):
        if self.symbols != self.requested_symbols:
            self.symbols = self.requested_symbols
            self.next_contracts = 0
        requested = self.requested_check
        force = requested != self.checked
        # Consume the request BEFORE account verification. A failed preflight
        # must never leave a queued order to be sent on the next refresh.
        try:
            request = self.jobs.get_nowait()
        except Empty:
            request = None
        if request:
            self.sequence = request.serial
            self.batch = (len(request.items), 0) if len(request.items) > 1 else ()
            self.message = "未送出，請核對券商帳務後重新操作"
        self._verify()
        if not self.bound or force:
            self.api.Order.set_event(self.notify)
            self.bound = True
        stopped = self._dispatch(request) if request else None
        book = self._read()
        self._resolve(book)
        # InventorySum can be slow. Deliver the order receipt before waiting on
        # inventory and withhold the previous sellable balance as soon as a fill changes.
        if (
            self.last_book is not None
            and (request or book != self.last_book)
            and (force or monotonic() >= self.next_inventory or self.fill_keys != frozenset(book.fills))
        ):
            if self.fill_keys != frozenset(book.fills):
                self.inventory_at = 0
            self._publish(book, stopped)
        book = self._load_account(book, force)
        self._resolve(book)
        self.checked = requested
        self._publish(book, stopped)

    def _deliver(self, observation):
        self.results.put(observation)
        if self.on_report:
            self.on_report()

    def _publish(self, book, stopped=None):
        if stopped:
            self.message = stopped
        if book.preserves(self.last_book):
            self.last_book = book
        self._deliver(
            Observation(
                sequence=self.sequence,
                reports=book,
                positions=self.positions,
                inventory_at=self.inventory_at,
                contracts=self.contracts,
                labels=self.labels,
                inventory_stamp=self.inventory_stamp,
                checked=self.checked,
                batch=self.batch,
                read_at=monotonic(),
                pending=tuple((i.plan, i.started, i.trade is None) for i in self.pending),
                message=self.message,
            )
        )

    def _run(self):
        while not self.stopped.is_set():
            self.wake.clear()
            try:
                with quiet_sdk():
                    self._poll()
                    if not self.profit_queries.empty():
                        self._profit(True)
            except Exception:
                self._profit(False)
                self.bound = False
                self._deliver(
                    Observation(
                        sequence=self.sequence,
                        issue="交易日已變更，請重新登入"
                        if day_at(self.wall()) != self.day
                        else "帳號或券商回報無法核對，請重新整理",
                    )
                )
            self.wake.wait(0.5 if self.pending else 2)
