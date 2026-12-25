"""Versioned display definitions. No broker, strategy, scripting or quote dependency."""

import hashlib
import json
import re
import secrets
import unicodedata

from . import studies

FORMAT = "superpy.panel/1"
FIELDS = {
    "last": "成交價",
    "changePct": "漲跌幅",
    "total": "累計量",
    "open": "開盤",
    "high": "最高",
    "low": "最低",
    "ref": "參考價",
    "volume": "單量",
}
BLOCKS = {
    "symbol": {
        "metrics": {"fields": ["last", "changePct", "total"]},
        "bookShare": {},
        "ladder": {"levels": 3},
        "trend": {},
        "threeLineBreak": {},
        "chart": studies.DEFAULT_CHART,
        "trades": {"limit": 5},
    },
    "watchlist": {
        "breadth": {},
        "rank": {"sortBy": "changePct", "limit": 4},
        "heatmap": studies.DEFAULT_HEATMAP,
    },
}
PANEL_LIMIT = 64
VERSION_LIMIT = 32
MAX_SIZE = 8192
ID_PATTERN = r"[a-f0-9]{16}"


class Conflict(ValueError):
    """An edit is based on a stale view."""


def _check(ok, message):
    if not ok:
        raise ValueError(message)


def _json(data):
    return json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def _unique(items):
    result = {}
    for key, value in items:
        _check(key not in result, "同一物件內不可有重複的 JSON 欄位")
        result[key] = value
    return result


def strict_json(text):
    def reject(_):
        raise ValueError("不支援無效的數值")

    return json.loads(text, object_pairs_hook=_unique, parse_constant=reject)


def _number(value, high):
    return type(value) is int and 1 <= value <= high


def _identity(key, version):
    _check(isinstance(key, str) and re.fullmatch(ID_PATTERN, key), "面板識別碼不正確")
    _check(_number(version, VERSION_LIMIT), "面板版本不正確")


def validate_definition(value):
    if isinstance(value, str):
        _check(len(value.encode()) <= MAX_SIZE, "面板規格過長")
        try:
            value = strict_json(value)
        except (json.JSONDecodeError, RecursionError):
            raise ValueError("面板 JSON 格式錯誤，請檢查括號、引號及逗號") from None
    _check(
        type(value) is dict and set(value) == {"format", "title", "source", "blocks"},
        "請只提供 format、title、source、blocks 四個欄位",
    )
    _check(value["format"] == FORMAT, "不支援這個面板格式，請使用 " + FORMAT)
    title = value["title"]
    _check(
        type(title) is str
        and 1 <= len(title.strip()) <= 28
        and all(c not in "<>" and not unicodedata.category(c).startswith("C") for c in title),
        "名稱限 1 至 28 字純文字，不可含標籤或控制字元",
    )
    source = value["source"]
    _check(type(source) is str and source in BLOCKS, "資料來源限 symbol 或 watchlist")
    parts = value["blocks"]
    rules = BLOCKS[source]
    _check(
        type(parts) is list and 1 <= len(parts) <= len(rules),
        f"這種資料來源支援 1 至 {len(rules)} 個元件",
    )
    seen = set()
    for pos, part in enumerate(parts, 1):
        key = part.get("type") if type(part) is dict else None
        _check(type(key) is str and key in rules, f"第 {pos} 項不支援此來源或元件類型")
        _check(key not in seen, f"第 {pos} 項元件重複")
        seen.add(key)
        _check(set(part) == {"type", *rules[key]}, f"第 {pos} 項 {key} 欄位不符，請依照元件範例")
        if key in ("chart", "heatmap"):
            studies.validate(part)
        if key == "metrics":
            fields = part["fields"]
            _check(
                type(fields) is list
                and 1 <= len(fields) <= 6
                and all(type(f) is str and f in FIELDS for f in fields)
                and len(set(fields)) == len(fields),
                "成交摘要需選 1 至 6 個不重複的有效欄位",
            )
        if key == "ladder":
            _check(_number(part["levels"], 5), "買賣價量表的 levels 限 1 至 5")
        if key == "rank":
            _check(
                part["sortBy"] in ("changePct", "total") and _number(part["limit"], 20),
                "排行表僅可依 changePct 或 total 遞減排序，limit 限 1 至 20",
            )
        if key == "trades":
            _check(_number(part["limit"], 12), "逐筆成交的 limit 限 1 至 12")
    result = dict(format=FORMAT, title=title.strip(), source=source, blocks=parts)
    _check(len(_json(result).encode()) <= MAX_SIZE, "面板規格過長")
    return result


def components():
    return dict(
        format=FORMAT,
        fields=FIELDS,
        templates=studies.templates(FORMAT),
        chart=dict(inputs=studies.INPUTS, periods=studies.WINDOWS, binary=studies.BINARY, unary=["abs"],
                   intervals=studies.INTERVALS, colors=studies.COLORS, maxSeries=studies.MAX_SERIES,
                   maxPanes=studies.MAX_PANES, maxPlots=studies.MAX_PLOTS,
                   instructions="用 series 依序計算。input 只能引用 OHLC、volume 或前面的 id。價格單位元。"
                   "週期運算填 period，雙元運算填 other（數字或序列）。overlays 直接疊 K 線，panes 在下方共用時間軸。"
                   "bounds 留空自動縮放。缺值時留白，已知缺口重新累積。heatmap 只用本組有效自選，依 sector 或 symbol 分組，面積依 count 或 volume。"),
        examples={
            source: dict(
                format=FORMAT,
                source=source,
                title="盤口觀測器" if source == "symbol" else "自選強弱榜",
                # Keep the original offline examples usable. Data-bound recipes
                # live in templates and require a checked window before proposing.
                blocks=[dict(type=t, **args) for t, args in items.items() if t not in ("chart", "heatmap")],
            )
            for source, items in BLOCKS.items()
        },
        limits=dict(
            title=28,
            maxBytes=MAX_SIZE,
            metrics=[1, 6],
            ladder=[1, 5],
            trades=[1, 12],
            rank=[1, 20],
            sortBy=["changePct", "total"],
            panels=PANEL_LIMIT,
            versions=VERSION_LIMIT,
        ),
        instructions="每份定義只用一種來源。blocks 可刪減和重排，至少一項，每種至多一次。metrics.fields 不重複。"
        "排行依漲跌幅或總量遞減。threeLineBreak 使用已收盤的一分 K。技術指標與熱力圖請參考 templates 及 chart。"
        "用 preview_panel 驗證，propose_panel_open 在原窗預覽或依一次授權開啟。",
    )


def initialize(db):
    for statement in (
        "CREATE TABLE IF NOT EXISTS panel_heads (id TEXT PRIMARY KEY, version INTEGER NOT NULL, archived INTEGER NOT NULL)",
        "CREATE TABLE IF NOT EXISTS panel_history (id TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(id,version))",
        "CREATE TABLE IF NOT EXISTS panel_state (singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL, pending TEXT)",
        "INSERT OR IGNORE INTO panel_state VALUES(1,0,NULL)",
    ):
        db.execute(statement)


def resolve(db, panel_id, version):
    _identity(panel_id, version)
    item = db.execute(
        "SELECT body FROM panel_history WHERE id=? AND version=?", (panel_id, version)
    ).fetchone()
    _check(item is not None, "面板版本不存在，請重新從面板庫選擇")
    return validate_definition(strict_json(item["body"]))


def revision(db):
    return db.execute("SELECT revision FROM panel_state WHERE singleton=1").fetchone()[0]


def _pending(db):
    raw = db.execute("SELECT pending FROM panel_state WHERE singleton=1").fetchone()[0]
    return json.loads(raw) if raw else None


def _summary(db):
    rows = db.execute("""SELECT h.id,h.version,h.archived,v.body FROM panel_heads h
            JOIN panel_history v ON v.id=h.id AND v.version=h.version ORDER BY h.rowid DESC""")
    result = []
    for key, version, archived, raw in rows:
        try:
            title = validate_definition(strict_json(raw))["title"]
        except (ValueError, RecursionError):
            title = "無法載入的面板"
        result.append(dict(panelId=key, version=version, archived=bool(archived), title=title))
    return result


def snapshot(db):
    # Loaded only after a collection change. Saved layouts may still need an
    # archived or superseded version, so a history item is never overwritten.
    entries = {p["panelId"]: {**p, "versions": []} for p in _summary(db)}
    for row in db.execute("SELECT id,version,body FROM panel_history ORDER BY id,version"):
        try:
            data = validate_definition(strict_json(row["body"]))
        except (ValueError, RecursionError):
            data = None
        if row["id"] in entries:
            entries[row["id"]]["versions"].append(dict(version=row["version"], definition=data))
    return dict(revision=revision(db), panels=list(entries.values()), pending=_pending(db))


def _plan(db, definition, panel_id=None, base=None):
    spec = validate_definition(definition)
    if panel_id is None and base is None:
        _check(
            db.execute("SELECT COUNT(*) FROM panel_heads").fetchone()[0] < PANEL_LIMIT,
            f"面板庫已達 {PANEL_LIMIT} 份，請編輯現有面板",
        )
        base = 0
    else:
        _identity(panel_id, base)
        row = db.execute("SELECT version,archived FROM panel_heads WHERE id=?", (panel_id,)).fetchone()
        if not row or row["version"] != base or row["archived"]:
            raise Conflict("面板已更新或封存，請重新讀取最新版再提案")
        _check(base < VERSION_LIMIT, "這張面板已達版本上限，請另存新面板")
        _check(resolve(db, panel_id, base) != spec, "內容與最新版相同")
    plan = dict(panelId=panel_id, baseVersion=base, version=base + 1, definition=spec)
    plan["digest"] = hashlib.sha256(_json(plan).encode()).hexdigest()
    return plan


def save_plan(db, plan):
    """Insert a validated version inside the caller's transaction."""
    key = plan["panelId"] or secrets.token_hex(8)
    version = plan["version"]
    if version == 1:
        db.execute("INSERT INTO panel_heads VALUES(?,?,0)", (key, version))
    else:
        db.execute("UPDATE panel_heads SET version=? WHERE id=?", (version, key))
    db.execute(
        "INSERT INTO panel_history VALUES(?,?,?)", (key, version, _json(plan["definition"]))
    )
    return dict(panelId=key, version=version)


def create(db, definition):
    # A window-specific request must never consume the shared library draft.
    item = save_plan(db, _plan(db, definition))
    db.execute("UPDATE panel_state SET revision=revision+1 WHERE singleton=1")
    return item


class Library:
    def __init__(self, connection):
        self._db = connection

    def list(self):
        with self._db() as db:
            db.execute("BEGIN")
            return dict(revision=revision(db), panels=_summary(db), reviewPending=bool(_pending(db)))

    def read(self, panel_id, version):
        with self._db() as db:
            return dict(panelId=panel_id, version=version, definition=resolve(db, panel_id, version))

    def propose(self, args, *, preview=False):
        _check(
            type(args) is dict
            and set(args) in ({"definition"}, {"definition", "panelId", "baseVersion"}),
            "新建只需 definition，編輯時請另提供 panelId 和 baseVersion",
        )
        with self._db(not preview) as db:
            if preview:
                db.execute("BEGIN")
            if "panelId" in args:
                _identity(args["panelId"], args["baseVersion"])
            plan = _plan(db, args["definition"], args.get("panelId"), args.get("baseVersion"))
            if preview:
                return plan
            if _pending(db):
                raise Conflict("已有待審面板，請先在工作台檢視或捨棄")
            plan["id"] = secrets.token_hex(12)
            db.execute(
                "UPDATE panel_state SET revision=revision+1,pending=? WHERE singleton=1", (_json(plan),)
            )
            return plan

    def edit(self, obj):
        _check(type(obj) is dict, "面板操作格式不正確")
        op = obj.get("op")
        if op == "propose":
            return self.propose({k: v for k, v in obj.items() if k != "op"})
        with self._db(True) as db:
            pending = _pending(db)
            if op in ("archive", "restore"):
                _check(set(obj) == {"op", "panelId", "version", "revision"}, "面板狀態欄位不正確")
                key, version = obj["panelId"], obj["version"]
                _identity(key, version)
                if type(obj["revision"]) is not int or obj["revision"] != revision(db):
                    raise Conflict("面板庫已更新，請重新檢視")
                if pending and pending["panelId"] == key:
                    raise Conflict("這張面板仍有待審版本，請先處理提案")
                changed = db.execute(
                    "UPDATE panel_heads SET archived=? WHERE id=? AND version=? AND archived=?",
                    (int(op == "archive"), key, version, int(op == "restore")),
                ).rowcount
                if not changed:
                    raise Conflict("面板狀態已改變")
                db.execute("UPDATE panel_state SET revision=revision+1 WHERE singleton=1")
                return dict(panelId=key, version=version)
            _check(op in ("accept", "discard") and set(obj) == {"op", "id", "digest"}, "未知的面板操作")
            if not pending or obj["id"] != pending["id"] or obj["digest"] != pending["digest"]:
                raise Conflict("提案已變更或失效，請重新預覽")
            result = {}
            if op == "accept":
                plan = _plan(
                    db, pending["definition"], pending["panelId"], pending["baseVersion"] or None
                )
                if plan != {k: v for k, v in pending.items() if k != "id"}:
                    raise Conflict("面板內容與預覽不同，請重新送審")
                result = save_plan(db, plan)
            db.execute("UPDATE panel_state SET revision=revision+1,pending=NULL WHERE singleton=1")
            return result
