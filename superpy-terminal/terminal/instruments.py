"""Searchable instruments, independent of prices and permission to trade."""

import re
from functools import lru_cache
from pathlib import Path

SYMBOL = re.compile(r"[0-9]{4}[0-9A-Z]{0,2}")


@lru_cache(maxsize=1)
def listed():
    with Path(__file__).with_name("products.tsv").open(encoding="utf-8") as source:
        date = next(source).strip()
        rows = {}
        for line in source:
            symbol, name, sector, kind, market, alias = line.rstrip("\r\n").split("\t")
            rows[symbol] = (name, sector, kind, market, alias)
    return date, rows


def ordinary(symbol):
    return bool(re.fullmatch(r"[1-9][0-9]{3}", symbol)) and (
        symbol not in listed()[1] or listed()[1][symbol][2] == "股票"
    )


@lru_cache(maxsize=4096)
def etf(symbol):
    """Only catalogued local board lots. Exclude foreign-currency paired listings."""
    row = listed()[1].get(symbol)
    return bool(row and row[2] == "ETF" and re.fullmatch(r"00(?:[0-9]{2,4}|[0-9]{3}[ABDLRTU])", symbol))


def tradable(symbol):
    return ordinary(symbol) or etf(symbol)


# Keys match the public create_order input, not the broader report enum.
CONDITIONS = {"CASH": "現股", "CASH_SELLING": "現股先賣", "MARGIN": "融資", "SHORT_SELLING": "融券"}
SHORT = ("SHORT_SELLING", "CASH_SELLING")


def condition(intent, side):
    value = intent.get("condition", "CASH")
    if type(value) is not str or value not in CONDITIONS:
        raise ValueError("不支援的交易類別")
    if value == "CASH_SELLING" and side != "sell":
        raise ValueError("現股先賣僅限賣出，買回請選現股買進")
    return value


def position_key(symbol, cond):
    return symbol if cond == "CASH" else (symbol, cond)


def closing(cond, side):
    return side == ("buy" if cond in SHORT else "sell")


def directory(anchor, labels, sdk=None):
    date, rows = listed()
    products = rows.copy()
    if sdk:
        for code, values in sdk.items():
            if not SYMBOL.fullmatch(code) or not values[0]:
                continue
            name, sector = values
            previous = products.get(code)
            if previous:
                if sector == "未分類":
                    sector = previous[1]
                kind, market, alias = previous[2:]
                if name != previous[0]:
                    alias = (previous[0] + " " + alias).rstrip()
            else:
                # Do not silently extend warrant/derivative support via a broad SDK table.
                if not (ordinary(code) or code.startswith("00")):
                    continue
                kind, market, alias = ("股票" if ordinary(code) else "商品"), "SuperPy", ""
            products[code] = name, sector, kind, market, alias
    for code in anchor:
        if code not in products:
            products[code] = (*labels[code], "商品", "工作區", "")
    info = {}
    for code, (name, sector, kind, market, alias) in products.items():
        if code not in labels or not labels[code][0]:
            labels[code] = (name, sector)
        info[code] = kind, market, alias, tradable(code), bool(sdk and code in sdk)
    return dict(date=date, items=info)


# Elite Quote entitlement. A symbol is routed to one connection, with
# independent regular-lot Tick and BidAsk topics on it.
QUOTE_LINES = 3
QUOTES_PER_LINE = 50
MAX_QUOTES = QUOTE_LINES * QUOTES_PER_LINE


def used_symbols(state):
    return tuple(dict.fromkeys([
        state["symbol"], *state["watchlist"],
        *(s for group in state.get("watchGroups", {}).get("items", ()) for s in group["watchlist"]),
        *(p["symbol"] for p in state["panels"] if p.get("symbol")),
    ]))


def remembered_codes(data):
    """Keep saved references through a listing change, without using them as a contract table."""
    result = set()

    def collect(item):
        if isinstance(item, list):
            for entry in item:
                collect(entry)
        if not isinstance(item, dict):
            return
        for key, value in item.items():
            if key == "symbol":
                values = [value]
            elif key == "watchlist" and isinstance(value, list):
                values = value
            elif key == "watchGroups" and isinstance(value, dict):
                collect(value.get("items"))
                continue
            elif key == "groups" and isinstance(value, dict):
                values = value.values()
            elif key in ("windows", "state", "panels", "layouts", "after"):
                collect(value)
                continue
            else:
                continue
            result.update(s for s in values if isinstance(s, str) and SYMBOL.fullmatch(s))

    collect(data)
    return result
