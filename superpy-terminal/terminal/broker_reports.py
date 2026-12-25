"""Read-only projections of SuperPy Taiwan cash/board-lot reports.

Only a scoped report can confirm a working quantity. A callback wakes a reader,
but cannot identify a distinct fill. SDK objects and raw account rows stay here.
"""

import re
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation

from .accounts import _ident
from .instruments import position_key
from .paper import LOT, check

REPORT_CONDITIONS = {"0": "CASH", "3": "MARGIN", "4": "SHORT_SELLING", "9": "CASH_SELLING"}


def text(value):
    return "" if value is None else str(value).strip()


def token(value):
    """Preserve leading zeros. Never accept a floating-point order or market ID."""
    v = text(value)
    check(type(value) in (str, int) and re.fullmatch(r"[A-Za-z0-9_-]{1,32}", v), "回報識別碼不完整")
    return v


def number(value, scale=1):
    try:
        v = Decimal(text(value)) * scale
        check(v.is_finite() and 0 <= v <= 10**12 and v == int(v), "回報數值或單位不符")
        return int(v)
    except (InvalidOperation, OverflowError):
        raise ValueError("回報數值或單位不符") from None


def rows(table):
    # SuperPy returns wide DataFrames, often empty, for *every* preflight.
    # Skip column-wise object conversion for an empty or all-text report.
    # Keep pandas' own scalar/NA conversion for mixed or extension types.
    if hasattr(table, "to_numpy") and hasattr(table, "columns"):
        columns = tuple(table.columns)
        check(len(set(columns)) == len(columns), "帳務回報欄位重複")
        if not len(table):
            return []
        check(columns, "帳務回報缺少欄位")
        matrix = table.to_numpy(dtype=object, copy=False)
        if all(type(value) is str for value in matrix.flat):
            return [dict(zip(columns, row, strict=True)) for row in matrix]
    if hasattr(table, "to_dict"):
        table = table.to_dict("records")
    check(
        isinstance(table, (list, tuple)) and all(isinstance(r, dict) for r in table), "無法取得帳務資料"
    )
    return table


def verify_account(api, expected):
    info = api.login_info()
    check(
        isinstance(info, dict) and expected and _ident(info.get("證券")) == expected,
        "登入帳號已變更，請重新登入",
    )


def verify_row(row, expected, branch):
    check((text(row.get("Account")), text(row.get(branch))) == expected, "帳務回報與選擇的帳號不符")


def realized_rows(table, expected, symbols, day):
    """Project today's cash summaries, independently of any remaining inventory.

    SuperPy RealizePL('M') does not require an account column. The caller checks
    login_info on both sides of the read. Never echo raw rows, fees or IDs.
    """
    result = []
    for row in rows(table):
        if "BrokerID" in row or "Account" in row:
            verify_row(row, expected, "BrokerID")
        check(text(row.get("TradeDate")) == day, "已實現損益交易日期不符")
        symbol = text(row.get("Symbol"))
        kind = text(row.get("ordClass"))
        check(symbol and kind and text(row.get("CURRENCY")), "損益回報欄位不完整")
        if symbol not in symbols or kind not in ("0", "W") or text(row["CURRENCY"]) != "TWD":
            continue
        # Use the broker's signed customer P/L, never SFPNL or a recomputed total.
        value = text(row.get("NETPL"))
        check(re.fullmatch(r"[+-]?[0-9]+(?:\.[0-9]+)?", value), "已實現損益金額不完整")
        amount = number(value.lstrip("+-"), 100) * (-1 if value.startswith("-") else 1)
        result.append(dict(symbol=symbol, kind=kind, shares=number(row.get("QTY")), net=amount))
    return result


def second(row):
    stamp = text(row.get("ReportTimeN")) or text(row.get("ReportTime"))
    s = stamp.replace(":", "").replace(".", "")
    if not s.isascii() or not s.isdigit() or len(s) < 6:
        return None
    h, m, sec = int(s[:2]), int(s[2:4]), int(s[4:6])
    return h * 3600 + m * 60 + sec if h <= 23 and m < 60 and sec < 60 else None


def sequence(row):
    stamp = text(row.get("ReportTimeN")) or text(row.get("ReportTime"))
    return stamp.replace(":", "").replace(".", "").ljust(12, "0")


def inventory(table, expected, symbols):
    """InventorySum('B') is in shares. Never expose credit buckets as cash stock."""
    positions = {}
    for row in rows(table):
        verify_row(row, expected, "BrokerID")
        symbol = text(row.get("Symbol"))
        if symbol not in symbols:
            continue
        for code in ("0", "3", "4"):
            cond = REPORT_CONDITIONS[code]
            key = position_key(symbol, cond)
            if code != "0" and not text(row.get("NETQTY" + code)):
                continue
            check(key not in positions, "同類庫存重複")
            qty = number(row["NETQTY" + code]) // LOT
            if not qty:
                continue
            sale = text(row.get("SALEQTY" + code))
            sellable = number(sale) // LOT if sale or code == "0" else 0
            if text(row.get("AORDQTY" + code)):
                sellable = min(sellable, number(row["AORDQTY" + code]) // LOT)
            try:
                avg = Decimal(text(row.get("AVG_PRICE" + code)))
                cost = round(avg * qty * LOT * 100) if avg.is_finite() and 0 < avg < 10**6 else None
            except InvalidOperation:
                cost = None
            positions[key] = dict(symbol=symbol, condition=cond, qty=qty,
                                  sellable=min(qty, sellable), cost=cost, realized=None)
    return positions


@dataclass
class Reports:
    day: str
    orders: dict = field(default_factory=dict)
    fills: dict = field(default_factory=dict)
    issues: dict = field(default_factory=dict)
    failures: dict = field(default_factory=dict)

    def preserves(self, prior):
        """A same-day snapshot cannot lose a fill or resurrect a closed order."""
        if not prior:
            return True
        if self.day != prior.day or any(self.fills.get(k) != v for k, v in prior.fills.items()):
            return False
        for oid, prev in prior.orders.items():
            now = self.orders.get(oid)
            if not now or any(now[k] != prev[k] for k in ("market", "symbol", "side", "tif", "condition")):
                return False
            if prev["status"] in ("cancelled", "filled") and now["status"] in ("open", "partial"):
                return False
            if now["qty"] > prev["qty"] or now["filled"] < prev["filled"]:
                return False
        return True


def _scoped(table, expected, symbols, day):
    for r in rows(table):
        verify_row(r, expected, "BrokerId")
        symbol = text(r.get("StockID"))
        if symbol not in symbols:
            continue
        date = text(r.get("TradeDate"))
        check(re.fullmatch("[0-9]{8}", date), "回報缺少交易日")
        if date != day:
            continue
        lot, cond = text(r.get("OrdLot")), text(r.get("OrdClass"))
        check(lot and cond, "回報缺少盤別或交易類別")
        if lot == "0" and cond in REPORT_CONDITIONS:
            yield r, symbol


def _identity(r):
    number_id = token(r["OrderNo"])
    side = {"B": "buy", "S": "sell"}[text(r["Side"])]
    return number_id, side, token(r["Market"])


def _price(r):
    if text(r.get("PriceFlagN")) == "1" or text(r["Price"]) == "市價":
        return 0
    px = number(r["Price"], 100)
    check(px, "無法辨識委託價格")
    return px


def _matches_cache(trade, row):
    """The SDK alters by bare order_id. Require the same live, scoped Trade."""
    try:
        order, state = trade.order, trade.order_status
        return (
            token(order.order_id) == row["brokerId"]
            and order.symbol == row["symbol"]
            and order.action.name == ("Buy" if row["side"] == "buy" else "Sell")
            and order.odd_lot.name == "Common"
            and order.order_cond.name == row["condition"]
            and order.time_in_force.name == row["tif"]
            and state.status.name in ("Submitted", "PartFilled")
            and number(state.modified_quantity) == row["qty"] - row["filled"]
            and (number(state.modified_price, 100) if row["price"] else 0) == row["price"]
            and sum(number(d.quantity) for d in (state.deals or ())) == row["filled"]
        )
    except (AttributeError, TypeError, ValueError):
        return False


def reports(order_table, fill_table, trades, expected, symbols, day):
    """Rebuild by trading date, order number and actual execution IDs, not receipt order."""
    view = Reports(day)
    check(isinstance(trades, dict), "無法核對在途原單")
    fills = {}
    amounts = {}
    for r, symbol in _scoped(fill_table, expected, symbols, day):
        try:
            oid, side, market = _identity(r)
            cond = REPORT_CONDITIONS[text(r["OrdClass"])]
            check(cond != "CASH_SELLING" or side == "sell", "先賣方向不符")
            execution = token(r.get("MarketNoN") if text(r.get("MarketNoN")) else r.get("MarketNo"))
            key = (market, oid, execution)
            qty, price = number(r["DealQty"]), number(r["Price"], 100)
            check(qty and price, "無法辨識成交")
            item = dict(
                brokerId=oid, symbol=symbol, side=side, condition=cond, qty=qty, price=price, second=second(r), day=day
            )
            if key in view.fills:
                check(view.fills[key] == item, "成交序號衝突")
                continue
            view.fills[key] = item
            group = (market, oid, symbol, side, cond)
            fills[group] = fills.get(group, 0) + qty
            amounts[group] = amounts.get(group, 0) + qty * price * LOT
        except (KeyError, ValueError):
            view.issues[symbol] = "成交明細待核對"

    scoped = sorted(_scoped(order_table, expected, symbols, day), key=lambda entry: sequence(entry[0]))
    initial = {}
    reductions = set()
    for priority, (r, symbol) in enumerate(scoped, 1):
        try:
            kind = text(r["OrderFunc"])
            check(kind in ("I", "C", "M", "D"), "不明委託操作")
            code = text(r["ErrCode"])
            if code and not re.fullmatch(r"0+", code):
                safe = code if re.fullmatch(r"[A-Z0-9_-]{1,20}", code) else "未提供代碼"
                view.failures[(text(r.get("OrderNo")), kind, sequence(r), text(r.get("CNT")))] = safe
                continue
            check(code, "未知委託結果")
            oid, side, market = _identity(r)
            cond = REPORT_CONDITIONS[text(r["OrdClass"])]
            check(cond != "CASH_SELLING" or side == "sell", "先賣方向不符")
            old = view.orders.get(oid)
            if old and (old["symbol"], old["side"], old["market"], old["condition"]) != (symbol, side, market, cond):
                view.issues[old["symbol"]] = "委託書號衝突"
                raise ValueError
            if kind == "I":
                tif = text(r.get("TimeInForceN"))
                tif = {"R": "ROD", "I": "IOC", "T": "IOC", "F": "FOK"}.get(tif, tif)
                check(tif in ("ROD", "IOC", "FOK"), "未知委託效期")
                qty = number(r["Qty"])
                check(qty, "未知委託數量")
                px = _price(r)
                identity = (px, qty, tif, text(r.get("CNT")))
                if old:
                    check(initial[oid] == identity, "委託身分衝突")
                    continue
                initial[oid] = identity
                view.orders[oid] = dict(
                    symbol=symbol,
                    side=side,
                    condition=cond,
                    brokerId=oid,
                    market=market,
                    qty=qty,
                    tif=tif,
                    price=px,
                    day=day,
                    second=second(r),
                    status="open",
                    filled=0,
                    trigger=0,
                    direction="",
                    priority=priority,
                )
                continue
            check(old is not None, "缺少原始委託")
            if kind == "D":
                old["status"] = "cancelled"
            elif kind == "M":
                old["price"] = _price(r)
                old["priority"] = priority
            else:
                before, after = number(r["BeforeQty"]), number(r["AfterQty"])
                event = (oid, sequence(r), text(r.get("CNT")), before, after)
                if event in reductions:
                    continue
                reductions.add(event)
                check(0 <= after < before <= old["qty"], "改量回報衝突")
                if after:
                    # AfterQty can be a remaining amount after partial fills.
                    # Use the reduction delta so fills are subtracted only once.
                    old["qty"] -= before - after
                else:
                    old["status"] = "cancelled"
        except (ValueError, KeyError):
            view.issues[symbol] = "委託明細待核對"

    for oid, row in view.orders.items():
        symbol = row["symbol"]
        group = (row["market"], oid, symbol, row["side"], row["condition"])
        filled = fills.pop(group, 0)
        row["filled"] = filled
        row["value"] = amounts.get(group, 0)
        if filled > row["qty"]:
            view.issues[symbol] = "成交數量超過委託"
        if filled == row["qty"]:
            row["status"] = "filled"
        elif row["status"] != "cancelled" and filled:
            row["status"] = "partial"
        row["controllable"] = row["status"] in ("open", "partial") and _matches_cache(
            trades.get(oid), row
        )
    for _, _, symbol, _, _ in fills:
        view.issues[symbol] = "成交已到，等待委託回報"
    for row in view.orders.values():
        if row["symbol"] in view.issues:
            row["controllable"] = False
    return view
