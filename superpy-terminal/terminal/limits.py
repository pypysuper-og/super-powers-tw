"""Opt-in, account-scoped preferences. Only a workbench save can change the ledger."""

from contextlib import closing
from dataclasses import asdict, dataclass
from hashlib import sha256
import sqlite3

LOT = 1_000
SAFE_INTEGER = 2**53 - 1  # Exact integer transport to a browser, not a personal position limit.


def lots(value):
    if type(value) is not int or not 1 <= value <= SAFE_INTEGER:
        raise ValueError("張數須為可精確表示的正整數")
    return value


def scope_key(source, live, account=None):
    if account is None:
        return "demo" if source == "demo" and not live else None
    # The account tuple comes only from the verified SDK selection. Never persist the raw ID.
    key = sha256("\0".join(account).encode()).hexdigest()
    return f"{source}/{'broker' if live else 'paper'}/{key}"


@dataclass(frozen=True, slots=True)
class OrderLimits:
    revision: int = 0
    lots: int | None = None
    amount: int | None = None  # Whole NT dollars, exclusive of fees and tax.
    orders: int | None = None  # Paper new orders in this session, including closed orders.
    capital: int | None = None  # Paper starting capital in NT dollars, never real buying power.

    def __post_init__(self):
        if type(self.revision) is not int or not 0 <= self.revision <= SAFE_INTEGER:
            raise ValueError("個人限制版本無效")
        for label, value in (
            ("張數", self.lots), ("金額", self.amount), ("筆數", self.orders), ("本金", self.capital)
        ):
            if value is not None and (type(value) is not int or not 1 <= value <= SAFE_INTEGER):
                raise ValueError(f"{label}上限須為可精確表示的正整數，關閉時請留空")
        if self.capital and self.capital * 100 > SAFE_INTEGER:
            raise ValueError("模擬本金金額超出可精確表示的範圍")

    def updated(self, data, live):
        if type(data) is not dict or set(data) != {"revision", "lots", "amount", "orders", "capital"}:
            raise ValueError("請核對個人限制欄位")
        if type(data["revision"]) is not int or data["revision"] != self.revision:
            raise ValueError("其他視窗已變更個人限制，請重新開啟設定")
        if live and (data["orders"] is not None or data["capital"] is not None):
            raise ValueError("建單筆數與本金限制僅供本機模擬")
        changed = OrderLimits(self.revision + 1, data["lots"], data["amount"], data["orders"], data["capital"])
        return self if data == self.snapshot() else changed

    def validate(self, quantity, price, upper, *, created=None):
        # Called only for a new order or remaining exposure after a price change.
        if self.lots is not None and quantity > self.lots:
            raise ValueError(f"超過個人單筆上限 {self.lots:,} 張")
        if self.amount is not None and not (price or upper):
            raise ValueError("無法取得市價金額檢查上界，請改用限價")
        nominal = quantity * LOT * (price or upper)
        if nominal > SAFE_INTEGER:
            raise ValueError("金額超出可精確表示的範圍")
        if self.amount is not None and nominal > self.amount * 100:
            basis = "委託限價" if price else "當日價格上界"
            raise ValueError(f"依{basis}計算超過個人單筆金額上限 {self.amount:,} 元")
        if created is not None and self.orders is not None and created >= self.orders:
            raise ValueError(f"已達個人設定的本次模擬新單上限 {self.orders:,} 筆")

    def snapshot(self):
        return asdict(self)


def initialize(db):
    db.execute("""CREATE TABLE IF NOT EXISTS personal_limits(
        scope TEXT PRIMARY KEY, revision INTEGER NOT NULL, lots INTEGER, amount INTEGER,
        orders INTEGER, capital INTEGER)""")


def preferences(path, key, update=None):
    """Read on startup or compare-and-save from the HTTP worker, never on the quote loop."""
    if not path or not key:
        return update or OrderLimits()
    with closing(sqlite3.connect(path, timeout=2)) as db, db:
        initialize(db)
        if update is not None:
            db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            "SELECT revision, lots, amount, orders, capital FROM personal_limits WHERE scope=?", (key,)
        ).fetchone()
        current = OrderLimits(*row) if row else OrderLimits()
        if update is None:
            return current
        if current.revision + 1 != update.revision:
            raise ValueError("另一次啟動已更新個人限制，請重新開啟工作台核對")
        db.execute(
            "INSERT OR REPLACE INTO personal_limits(scope,revision,lots,amount,orders,capital)"
            " VALUES (?,?,?,?,?,?)",
            (key, update.revision, update.lots, update.amount, update.orders, update.capital),
        )
        return update
