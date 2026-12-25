"""Read-only historical projections shared by the UI and the user's MCP client."""

import json
import re
import sqlite3
from contextlib import contextmanager
from decimal import Decimal
from functools import lru_cache
from pathlib import Path
from time import time

from .market import Tick
from .steamer import RECORDABLE, SOURCE_SHA, event, load_evaluator

KEEP = 200
# UI pagination has two lanes. Local recordings appear first. Portable
# copies have their own serials and never evict a recording on this machine.
LOCAL_OFFSET = 1 << 42
ID = r"[a-f0-9]{24}"
SOURCES = ("demo", "superpy-sim", "superpy-readonly")
STATUS = {
    "recording": "正在收錄後續行情",
    "events": "已收錄觸發後 80 筆事件",
    "time": "觸發後 8 秒觀察結束",
    "closed": "關閉工作台，提早結束",
    "gap": "行情中斷或換日，已截斷",
    "overrun": "緩衝已覆寫，片段不完整",
    "unfinished": "後續錄製未完成",
}


def require(test, message="回放參數有誤"):
    if not test:
        raise ValueError(message)


def _integer(n, low, high):
    require(type(n) is int and low <= n <= high)
    return n


def _dump(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def _status(coverage, created):
    result = coverage.copy()
    if result["status"] == "recording" and int(time() * 1000) - created > 15_000:
        result["status"] = "unfinished"
    result["label"] = STATUS[result["status"]]
    return result


def clip_summary(clip):
    s = clip["signal"]
    return {**{k: s[k] for k in ("replayId", "source", "symbol", "card", "day", "second", "price", "id")},
            "created": clip["created"], "coverage": clip["coverage"]}


class Archive:
    """Separate database and short transactions. No account, order, balance or SDK data."""

    def __init__(self, workspace, *, include_imported=False, include_private=False):
        path = Path(workspace)
        self.imported = path if include_imported else None
        self.include_private = include_private
        self.path = path.with_name(path.name + ".replays.sqlite3")

    def _recordings(self, db):
        # Old readers (including an already running MCP) only query clips.
        # Old databases need no write or migration to be viewed.
        if self.include_private and db.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='private_clips'").fetchone():
            return "(SELECT * FROM clips UNION ALL SELECT * FROM private_clips)"
        return "clips"

    @contextmanager
    def _portable(self):
        # The display client alone opts in. The MCP reader has no implicit
        # approval for files copied from a different installation.
        db = sqlite3.connect(self.imported.resolve().as_uri() + "?mode=ro", uri=True, timeout=0.5)
        try:
            yield db
        finally:
            db.close()

    @contextmanager
    def _db(self, write=False):
        uri = self.path.resolve().as_uri() + ("?mode=rwc" if write else "?mode=ro")
        db = sqlite3.connect(uri, uri=True, timeout=0.5)
        try:
            with db:
                if write:
                    db.execute("PRAGMA journal_mode=WAL")
                    db.execute("BEGIN IMMEDIATE")
                    for table, index in (("clips", "clip_source"), ("private_clips", "private_source")):
                        db.execute(f"""CREATE TABLE IF NOT EXISTS {table}(
                            serial INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL,
                            source TEXT NOT NULL, symbol TEXT NOT NULL, card TEXT NOT NULL, day TEXT NOT NULL,
                            created INTEGER NOT NULL, summary TEXT NOT NULL, data TEXT NOT NULL)""")
                        db.execute(f"CREATE INDEX IF NOT EXISTS {index} ON {table}(source,serial)")
                yield db
        finally:
            db.close()

    def save(self, clip):
        s = clip["signal"]
        summary = clip_summary(clip)
        private = clip.get("localOnly", False)
        if private:
            summary["localOnly"] = True
        # Consent is local metadata. The portable clip format stays unchanged.
        data = _dump({k: v for k, v in clip.items() if k != "localOnly"})
        key = s["replayId"]
        with self._db(True) as db:
            # The final post-trigger write only updates an existing recording.
            # Never let it change the initial permission or its pagination key.
            for table in ("private_clips", "clips"):
                if db.execute(f"SELECT 1 FROM {table} WHERE id=?", (key,)).fetchone():
                    require(private == (table == "private_clips"), "錄製權限與原片段不符")
                    db.execute(f"UPDATE {table} SET summary=?,data=? WHERE id=?", (_dump(summary), data, key))
                    return
            # Reserve one shared serial via the original AUTOINCREMENT sequence.
            # Private payloads are written only to private_clips. The reservation
            # is removed before commit and cannot be seen by other readers.
            if private:
                serial = db.execute("""INSERT INTO clips(id,source,symbol,card,day,created,summary,data)
                    VALUES('','','','','',0,'','')""").lastrowid
                db.execute("DELETE FROM clips WHERE serial=?", (serial,))
            else:
                serial = None
            target = "private_clips" if private else "clips"
            db.execute(
                f"""INSERT INTO {target}(serial,id,source,symbol,card,day,created,summary,data)
                VALUES(?,?,?,?,?,?,?,?,?)""",
                (
                    serial,
                    key,
                    s["source"],
                    s["symbol"],
                    s["card"],
                    s["day"],
                    clip["created"],
                    _dump(summary),
                    data,
                ),
            )
            cutoff = db.execute(
                """SELECT serial FROM clips WHERE source=? UNION ALL
                SELECT serial FROM private_clips WHERE source=? ORDER BY serial DESC LIMIT 1 OFFSET ?""",
                (s["source"], s["source"], KEEP),
            ).fetchone()
            if cutoff:
                for table in ("clips", "private_clips"):
                    db.execute(f"DELETE FROM {table} WHERE source=? AND serial<=?", (s["source"], cutoff[0]))

    def listing(self, filters):
        require(set(filters) <= {"source", "symbol", "card", "day", "limit", "before"})
        where, args = [], []
        for key, pattern in (
            ("symbol", r"[0-9]{4}[0-9A-Z]{0,2}"),
            ("day", r"[0-9]{8}"),
            ("card", "|".join(RECORDABLE)),
            ("source", "|".join(SOURCES)),
        ):
            if key in filters:
                value = filters[key]
                require(type(value) is str and re.fullmatch(pattern, value))
                where.append(key + "=?")
                args.append(value)
        before = _integer(filters.get("before", 2**63 - 1), 1, 2**63 - 1)
        limit = _integer(filters.get("limit", 20), 1, 50)
        rows = []
        offset = LOCAL_OFFSET if self.imported else 0
        condition = " AND ".join([*where, "serial<?"])
        if self.path.is_file() and before > offset:
            with self._db() as db:
                if db.execute("SELECT 1 FROM sqlite_master WHERE name='clips'").fetchone():
                    rows = [(n + offset, raw, False) for n, raw in db.execute(
                        f"SELECT serial,summary FROM {self._recordings(db)} WHERE " + condition +
                        " ORDER BY serial DESC LIMIT ?", [*args, before - offset, limit + 1])]
        if self.imported and len(rows) <= limit:
            with self._portable() as db:
                rows.extend((n, raw, True) for n, raw in db.execute(
                    "SELECT serial,summary FROM portable_clips WHERE " + condition +
                    " ORDER BY serial DESC LIMIT ?", [*args, before, limit + 1 - len(rows)]))
        items = []
        for _, raw, imported in rows[:limit]:
            item = json.loads(raw)
            item["coverage"] = _status(item["coverage"], item["created"])
            if imported:
                item["imported"] = True
            items.append(item)
        return dict(items=items, nextBefore=rows[limit - 1][0] if len(rows) > limit else None)

    def read(self, key, source=None):
        require(type(key) is str and re.fullmatch(ID, key), "請指定正確的回放識別碼")
        raw = None
        private = False
        if self.path.is_file():
            with self._db() as db:
                raw = db.execute(
                    "SELECT data FROM clips WHERE id=? AND (? IS NULL OR source=?)",
                    (key, source, source),
                ).fetchone()
                if not raw and self.include_private and self._recordings(db) != "clips":
                    raw = db.execute(
                        "SELECT data FROM private_clips WHERE id=? AND (? IS NULL OR source=?)",
                        (key, source, source),
                    ).fetchone()
                    private = bool(raw)
        imported = False
        if not raw and self.imported:
            with self._portable() as db:
                raw = db.execute(
                    "SELECT data FROM portable_clips WHERE id=? AND (? IS NULL OR source=?)",
                    (key, source, source),
                ).fetchone()
                imported = True
        require(raw, "找不到這段回放，可能尚在寫入或已超過保留上限")
        result = json.loads(raw[0])
        if private:
            result["localOnly"] = True
        if imported:
            result["imported"] = True
        result["coverage"] = _status(result["coverage"], result["created"])
        return result


def page(clip, offset=None, limit=20):
    coverage = clip["coverage"]
    first = -coverage["before"]
    offset = first if offset is None else _integer(offset, first, coverage["after"])
    end = offset + _integer(limit, 1, 40)
    return dict(
        signal=clip["signal"],
        coverage=coverage,
        created=clip["created"],
        units="價格為分，數量為張。second 為當日秒數。offset 0 是觸發成交，負數是觸發前。",
        steps=clip["steps"][offset - first : end - first],
        nextOffset=end if end <= coverage["after"] else None,
    )


@lru_cache(maxsize=1)
def _evaluator():
    # Cache only the adapter's hash-verified, stateless function, never a clip.
    return load_evaluator()


def _check_decision(signal, tick):
    """Re-evaluate only the inputs the adapter used. Never feed the running engine."""
    if signal.get("evaluator") != SOURCE_SHA:
        return "unverified"
    try:
        evaluate = _evaluator()
    except (ValueError, OSError):
        return "unavailable"
    inputs = [tick]
    peak = signal.get("peak")
    if peak and peak["price"] > tick["price"]:
        inputs.insert(0, peak)
    events = [event(Tick(signal["symbol"], signal["day"], **row)) for row in inputs]
    result = evaluate(dict(card=signal["card"], config=signal["config"].copy(), events=events))
    if (
        result["card"] == signal["card"]
        and result["order_actions"] == 0
        and result["trace"] == [{"state": "signal", "time": tick["second"]}]
    ):
        return "matched"
    return "mismatch"


def _decimal(n):
    return format(n, "f").rstrip("0").rstrip(".") if "." in format(n, "f") else str(n)


def _reason(s, t):
    card, cfg = s["card"], s["config"]
    threshold = Decimal(cfg["threshold"])
    value, unit, label = Decimal(t["price"]) / 100, " 元", "成交價"
    op = "≥" if cfg["direction"] == "gte" else "≤"
    prefix = ""
    if card == "TW-C02":
        value, unit, label = t["total"], " 張", "累計量"
    elif card == "TW-C03":
        value = Decimal(t["price"] - t["ref"]) * 100 / t["ref"]
        unit, label = "%", "相對參考價漲跌"
        prefix = f"參考價 {t['ref'] / 100:.2f} 元，"
    elif card in ("TW-C06", "TW-C07"):
        peak = Decimal(s["peak"]["price"]) / 100
        drop = threshold if card == "TW-C06" else peak * threshold / 100
        amount = _decimal(threshold) + (" 元" if card == "TW-C06" else "%")
        prefix = f"啟動價 {cfg['activation']} 元，最高 {_decimal(peak)} 元，回落 {amount} 的門檻為 {_decimal(peak - drop)} 元。"
        threshold = peak - drop
    shown = f"{value:.6f}" if card == "TW-C03" else _decimal(value)
    return dict(
        reason=f"{prefix}{label} {shown}{unit} {op} {_decimal(threshold)}{unit}",
        metric=label,
        value=_decimal(value),
        comparator=op,
        threshold=_decimal(threshold),
        unit=unit.strip(),
    )


def analyze(clip):
    s = clip["signal"]
    point = clip["coverage"]["before"]
    trigger = clip["steps"][point]
    t, b = trigger["tick"], trigger["book"]
    later = [r["tick"] for r in clip["steps"][point + 1 :] if r["kind"] == "tick"]
    prices = [v["price"] for v in later]
    spread = b["asks"][0][0] - b["bids"][0][0] if b and b["asks"] and b["bids"] else None
    return dict(
        signal=s,
        coverage=clip["coverage"],
        created=clip["created"],
        **_reason(s, t),
        verification=_check_decision(s, t),
        trigger=trigger,
        spreadCents=spread,
        subsequentTicks=len(later),
        highCents=max(prices, default=None),
        lowCents=min(prices, default=None),
        lastCents=prices[-1] if prices else None,
        changePct=round((prices[-1] - t["price"]) * 100 / t["price"], 6) if prices else None,
        scope="只重算當次判斷的輸入。後續統計僅含片段內觸發後的實際成交。未送出委託。",
    )
