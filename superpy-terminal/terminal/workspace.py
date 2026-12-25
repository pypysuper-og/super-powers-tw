"""Versioned display preferences shared by the terminal and its local agent.

No SDK, order, rule, command execution, or arbitrary markup belongs here.
The SQLite writer never runs on a quote callback or in the market engine.
"""

import hashlib
import json
import os
import re
import secrets
import sqlite3
from contextlib import contextmanager, nullcontext
from pathlib import Path
from threading import Lock
from time import time

from . import indicators, library, limits, studies
from .instruments import listed, remembered_codes, used_symbols
from .library import Conflict
from .links import GROUPS
from .market import STOCKS

ROOT = Path(__file__).resolve().parents[1]
LEGACY_DB = ROOT / ".runtime" / "workspaces.sqlite3"
DEFAULT_DB = ROOT / ".runtime" / "workspaces-v3.sqlite3"
VIEWS = {"desk": "交易台", "radar": "排行", "cards": "Steamer", "studio": "工作區"}
# kind, group, display name, width (twelfths), height (rows), supports pinned symbols
_TABLE = [
    ("watch", "選股", "自選報價", 4, 2, False),
    ("heat", "選股", "訂閱股漲跌熱圖", 6, 2, False),
    ("movers", "選股", "訂閱股漲跌排行", 4, 2, False),
    ("volume", "選股", "訂閱股當日成交量排行", 4, 2, False),
    ("breadth", "選股", "訂閱股漲平跌家數", 4, 1, False),
    ("sectors", "選股", "訂閱股產業強弱（等權）", 4, 2, False),
    ("candles", "個股", "分 K 圖", 6, 2, True),
    ("trend", "個股", "分時走勢", 6, 2, True),
    ("relative", "選股", "三股相對強弱", 8, 2, False),
    ("summary", "個股", "個股摘要", 4, 1, True),
    ("depth", "個股", "五檔委買賣", 4, 2, True),
    ("tape", "個股", "逐筆成交", 4, 2, True),
    ("profile", "個股", "滾動分價量", 4, 2, True),
    ("pressure", "個股", "即時五檔委買賣比", 4, 1, True),
    ("positions", "交易帳本", "整張庫存", 6, 2, False),
    ("orders", "交易帳本", "委託明細", 6, 2, False),
    ("fills", "交易帳本", "成交明細", 6, 2, False),
    ("signals", "監控", "Steamer 訊號", 6, 2, False),
    ("health", "監控", "行情與延遲", 4, 1, False),
]
# Native tiles reference the same recipes as the editor and MCP. They do not create
# records in the user's library, and their placement is independent of layout templates.
_CHARTS = [
    ("bbRsi", "studies", "布林通道與 RSI", 6, 3),
    ("bollinger", "bollinger", "布林通道", 6, 2),
    ("rsi", "rsi", "RSI 相對強弱", 6, 3),
    ("sectorHeatmap", "sectors", "自選股產業熱力圖", 6, 2),
    ("macd", "momentum", "雙均線與 MACD", 6, 3),
    ("threeLineBreak", "lineBreak", "新三價線", 6, 2),
    ("rangeMomentum", "rangeMomentum", "高低價差比與動能", 6, 4),
]
PANEL_RECIPES = studies.templates(library.FORMAT)
KINDS = {
    k: dict(name=name, group="圖表與指標", width=w, height=h,
            pinnable=PANEL_RECIPES[key]["source"] == "symbol", recipe=key)
    for k, key, name, w, h in _CHARTS
}
KINDS.update({
    k: dict(name=name, group=group, width=w, height=h, pinnable=pin)
    for k, group, name, w, h, pin in _TABLE
})
MAX_PANELS = 12
MAX_PINS = 4
TEMPLATES = {
    "focus": (
        "個股看盤",
        [
            ("watch", 3, 4),
            ("candles", 6, 2),
            ("depth", 3, 2),
            ("trend", 6, 2),
            ("tape", 3, 2),
        ],
    ),
    "panorama": (
        "行情總覽",
        [
            ("heat", 8, 2),
            ("breadth", 4, 1),
            ("health", 4, 1),
            ("movers", 4, 2),
            ("sectors", 4, 2),
            ("volume", 4, 2),
        ],
    ),
    "flow": (
        "盤口分析",
        [
            ("trend", 6, 2),
            ("depth", 3, 2),
            ("pressure", 3, 1),
            ("summary", 3, 1),
            ("tape", 4, 2),
            ("profile", 4, 2),
            ("signals", 4, 2),
        ],
    ),
    "compare": (
        "多股比較",
        [
            ("candles", 6, 2),
            ("candles", 6, 2),
            ("trend", 6, 2),
            ("trend", 6, 2),
        ],
    ),
    "ledger": (
        "交易帳本",
        [
            ("positions", 6, 2),
            ("orders", 6, 2),
            ("fills", 6, 2),
            ("signals", 6, 2),
        ],
    ),
    "linked": (
        "三股連動",
        [("watch", 3, 4), *[("candles", 3, 2)] * 3, *[("depth", 3, 2)] * 3],
    ),
    "strength": (
        "三股相對強弱",
        [("watch", 3, 4), ("relative", 9, 2), *[("depth", 3, 2)] * 3],
    ),
}


def database_path():
    # A process-level override lets isolated tests avoid a user's layouts.
    return Path(os.environ.get("TERMINAL_WORKSPACE_DB") or DEFAULT_DB)


def _require(ok, msg):
    if not ok:
        raise ValueError(msg)


def _json(obj):
    return json.dumps(obj, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def scope_key(source, symbols):
    return source + "-" + hashlib.sha256(_json(list(symbols)).encode()).hexdigest()[:12]


def _template(key, symbols):
    rows = []
    for i, (kind, w, h) in enumerate(TEMPLATES[key][1]):
        panel = dict(kind=kind, width=w, height=h)
        if key == "compare" and i < len(symbols):
            panel["symbol"] = symbols[i]
        if key == "linked" and i:
            panel["group"] = GROUPS[(i - 1) % len(GROUPS)]
        if key == "strength" and i >= 2:
            panel["group"] = GROUPS[i - 2]
        rows.append(panel)
    return rows


def _layout_name(panels, layouts, selected, symbols):
    # Old workspaces have no selection. Only infer a saved name from an unambiguous
    # match, and never keep a name after the panel settings have diverged.
    matches = [item for item in layouts if item["panels"] == panels]
    for item in matches:
        if item["id"] == selected:
            return item["name"]
    template = next((k for k in TEMPLATES if _template(k, symbols) == panels), None)
    if len(matches) == 1 and (template is None or selected != template):
        return matches[0]["name"]
    return TEMPLATES[template][0] if template else None


def catalog(symbols, labels=STOCKS):
    return dict(
        kinds=KINDS,
        indicators=indicators.CATALOG,
        views=VIEWS,
        groups=list(GROUPS),
        templates={k: dict(name=v[0], panels=_template(k, symbols)) for k, v in TEMPLATES.items()},
        limits=dict(panels=MAX_PANELS, pins=MAX_PINS, width=[3, 12], height=[1, 4]),
        symbols={s: labels.get(s, ("",))[0] or s for s in symbols},
    )


def _chart_block(kind, definition=None):
    if kind == "candles":
        return dict(type="chart", interval=1, series=[], overlays=[], panes=[])
    if kind != "custom":
        definition = PANEL_RECIPES.get(KINDS[kind].get("recipe"))
    return next((b for b in (definition or {}).get("blocks", []) if b["type"] == "chart"), None)


def chart_targets(current, db, *, render=False):
    """Panel positions are scoped to a workspace revision. Library versions stay immutable."""
    result = {}

    def add(key, label, block, stored, interval, tile=None):
        config = indicators.settings(block, desk=key == "desk")
        items = stored if stored is not None else config["defaults"]
        info = dict(label=label, interval=interval, items=items, **config)
        if tile:
            info.update({k: tile[k] for k in ("symbol", "group") if k in tile})
        if render and stored is not None:
            info["recipe"] = indicators.compile_chart(items, interval, block)
        result[key] = info

    add("desk", "交易台", None, current.get("deskIndicators"), current.get("deskInterval", 1) or 1)
    for i, p in enumerate(current["panels"], 1):
        kind = p["kind"]
        try:
            definition = library.resolve(db, p["panelId"], p["version"]) if kind == "custom" else None
        except (ValueError, RecursionError):
            # An unavailable custom version still gets its existing tile-level fallback.
            continue
        block = _chart_block(kind, definition)
        if block:
            label = definition["title"] if definition else KINDS[kind]["name"]
            add(f"panel:{i}", label, block, p.get("indicators"), block["interval"], p)
    return result


def indicator_changes(current, target, items, db, *, reset=False):
    """Only the requested chart and its drawing space are adjustable with a chart grant."""
    if target == "desk":
        if reset:
            return dict(deskInterval=current.get("deskInterval", 1) or 1, view="desk")
        return dict(deskIndicators=indicators.normalize(items),
                    deskInterval=current.get("deskInterval", 1) or 1, view="desk")
    _require(type(target) is str and re.fullmatch(r"panel:[1-9][0-9]?", target), "請指定一張 K 線圖")
    index = int(target.split(":")[1]) - 1
    panels = list(current["panels"])
    _require(index < len(panels), "找不到指定的面板")
    p = panels[index]
    definition = library.resolve(db, p["panelId"], p["version"]) if p["kind"] == "custom" else None
    block = _chart_block(p["kind"], definition)
    _require(block, "此面板沒有 K 線")
    if reset:
        panels[index] = {k: v for k, v in p.items() if k != "indicators"}
        return dict(panels=panels, view="studio")
    items = indicators.normalize(items, block)
    chart = indicators.compile_chart(items, block["interval"], block)
    height = max(p["height"], 2 + len(chart["panes"]))
    panels[index] = dict(p, indicators=items, height=height)
    return dict(panels=panels, view="studio")


def _panel(p, symbols, db=None):
    custom = type(p) is dict and p.get("kind") == "custom"
    permitted = {"kind", "width", "height", "symbol", "group", "indicators"}
    if custom:
        permitted.update(("panelId", "version"))
    if type(p) is dict and p.get("kind") == "relative":
        permitted.add("start")
    _require(
        type(p) is dict and set(p) <= permitted,
        "面板只接受類型、尺寸、商品或群組與已核准的自訂版本",
    )
    kind = p.get("kind")
    if custom:
        _require(db is not None, "請從面板庫指定版本")
        definition = library.resolve(db, p.get("panelId"), p.get("version"))
        spec = dict(width=6, height=2, pinnable=definition["source"] == "symbol")
    else:
        _require(type(kind) is str and kind in KINDS, "找不到指定的面板")
        spec = KINDS[kind]
    w, h = p.get("width", spec["width"]), p.get("height", spec["height"])
    _require(
        type(w) is int and 3 <= w <= 12 and type(h) is int and 1 <= h <= 4,
        "面板尺寸需為寬 3–12、高 1–4 的整數",
    )
    item = dict(kind=kind, width=w, height=h)
    if "indicators" in p:
        block = _chart_block(kind, definition if custom else None)
        _require(block, "此面板沒有 K 線，不能調整指標")
        item["indicators"] = indicators.normalize(p["indicators"], block)
    if "start" in p:
        _require(
            type(p["start"]) is str
            and re.fullmatch(r"(?:09|1[0-2]):[0-5][0-9]|13:(?:[0-2][0-9]|30)", p["start"]),
            "比較起點需為 09:00 至 13:30",
        )
        item["start"] = p["start"]
    if custom:
        item.update(panelId=p["panelId"], version=p["version"])
    if "symbol" in p:
        _require(spec["pinnable"] and type(p["symbol"]) is str and p["symbol"] in symbols, "此面板無法固定該商品")
        item["symbol"] = p["symbol"]
    if "group" in p:
        _require(
            spec["pinnable"] and p["group"] in GROUPS and "symbol" not in p,
            "個股面板可選一個連動群組，不能同時固定商品",
        )
        item["group"] = p["group"]
    return item


def _watchlist(items, eligible):
    _require(
        type(items) is list
        and len(items) <= len(eligible)
        and all(type(s) is str and s in eligible for s in items)
        and len(set(items)) == len(items),
        "同一組自選股只能包含商品檔內的代號，且不可重複",
    )
    return list(items)


def _watch_groups(groups, eligible):
    _require(type(groups) is dict and set(groups) == {"active", "items"}
             and type(groups["items"]) is list and type(groups["active"]) is int
             and 0 <= groups["active"] < len(groups["items"]), "請選擇有效的自選股群組")
    items, names = [], set()
    for item in groups["items"]:
        _require(type(item) is dict and set(item) == {"name", "watchlist"}, "自選股群組格式有誤")
        name = item["name"]
        _require(type(name) is str and name.isprintable() and 1 <= len(name.strip()) <= 24,
                 "自選股組名限 1 至 24 字")
        name = name.strip()
        _require(name.casefold() not in names, "已有同名的自選股群組")
        names.add(name.casefold())
        items.append(dict(name=name, watchlist=_watchlist(item["watchlist"], eligible)))
    return dict(active=groups["active"], items=items)


def apply_changes(current, changes, symbols, db=None, *, available=None):
    eligible = available if available is not None else symbols
    _require(
        type(changes) is dict
        and bool(changes)
        and set(changes) <= {"watchlist", "watchGroups", "symbol", "view", "panels", "template", "sparks",
                             "target", "deskIndicators", "deskInterval"},
        "只接受版面、頁籤、自選清單與焦點商品",
    )
    result = current.copy()
    if "deskIndicators" in changes:
        result["deskIndicators"] = indicators.normalize(changes["deskIndicators"])
    if "deskInterval" in changes:
        step = changes["deskInterval"]
        _require(type(step) is int and step in (0, *studies.INTERVALS), "請選擇有效的分 K 週期")
        result["deskInterval"] = step
    if "sparks" in changes:
        _require(type(changes["sparks"]) is bool, "自選走勢開關必須是布林值")
        result["sparks"] = changes["sparks"]
    if "target" in changes:
        _require(changes["target"] in ("", *GROUPS), "請選擇本窗或 A、B、C 組")
        result["target"] = changes["target"]
    # watchlist remains the active projection for older workspaces and clients.
    # Validate both together when importing a complete scene or backup.
    if "watchGroups" in changes:
        groups = _watch_groups(changes["watchGroups"], eligible)
        active = groups["items"][groups["active"]]["watchlist"]
        _require("watchlist" not in changes or changes["watchlist"] == active,
                 "目前的自選股與所選群組不符")
        result.update(watchGroups=groups, watchlist=active)
    elif "watchlist" in changes:
        active = result["watchlist"] = _watchlist(changes["watchlist"], eligible)
        if "watchGroups" in current:
            groups = current["watchGroups"]
            items, index = list(groups["items"]), groups["active"]
            items[index] = {**items[index], "watchlist": active}
            result["watchGroups"] = dict(active=index, items=items)
    if "symbol" in changes:
        _require(type(changes["symbol"]) is str and changes["symbol"] in eligible, "商品檔無此代號")
        result["symbol"] = changes["symbol"]
    if "template" in changes:
        key = changes["template"]
        _require(
            type(key) is str and key in TEMPLATES and "panels" not in changes,
            "請選擇一組有效範本，或直接指定面板",
        )
        result["panels"] = _template(key, symbols)
        result["view"] = "studio"
        if "target" not in changes:
            if key in ("linked", "strength"):
                result["target"] = "A"
            else:
                result.pop("target", None)
    if "panels" in changes:
        panels = changes["panels"]
        _require(
            type(panels) is list and 1 <= len(panels) <= MAX_PANELS, f"請保留 1 至 {MAX_PANELS} 個面板"
        )
        normalized = [_panel(p, eligible, db) for p in panels]
        _require(
            len({p["symbol"] for p in normalized if "symbol" in p}) <= MAX_PINS,
            f"最多同時固定 {MAX_PINS} 檔商品",
        )
        result.update(panels=normalized, view="studio")
    if "view" in changes:
        _require(type(changes["view"]) is str and changes["view"] in VIEWS, "未知頁籤")
        result["view"] = changes["view"]
    return result


_SCHEMA = """
CREATE TABLE IF NOT EXISTS profiles (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, symbols TEXT NOT NULL,
    revision INTEGER NOT NULL, state TEXT NOT NULL, previous TEXT, pending TEXT
);
"""


class Store:
    def __init__(self, path=None):
        self.path = Path(path) if path else database_path()
        self.transfer_lock = Lock()
        self.library = library.Library(self._db)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self._db() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute(_SCHEMA)
            db.execute(
                "CREATE TABLE IF NOT EXISTS layouts(profile TEXT PRIMARY KEY, entries TEXT NOT NULL)"
            )
        with self._db(True) as db:
            # This local display preference is separate from portable layout definitions.
            db.execute("""CREATE TABLE IF NOT EXISTS layout_selection(
                profile TEXT PRIMARY KEY, choice TEXT NOT NULL)""")
            library.initialize(db)
            limits.initialize(db)
            db.execute("""CREATE TABLE IF NOT EXISTS saved_snapshots(
                id TEXT PRIMARY KEY, created INTEGER NOT NULL, header TEXT NOT NULL, sealed TEXT NOT NULL)""")
            db.execute("""CREATE TABLE IF NOT EXISTS portable_clips(
                serial INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, source TEXT NOT NULL,
                symbol TEXT NOT NULL, card TEXT NOT NULL, day TEXT NOT NULL, summary TEXT NOT NULL,
                data TEXT NOT NULL)""")
            db.execute("""CREATE TABLE IF NOT EXISTS portable_display(
                singleton INTEGER PRIMARY KEY CHECK(singleton=1), stamp TEXT NOT NULL, data TEXT NOT NULL)""")
            db.execute("""CREATE TABLE IF NOT EXISTS limit_drafts(
                scope TEXT PRIMARY KEY, data TEXT NOT NULL)""")
            db.execute("""CREATE TABLE IF NOT EXISTS replay_cues(
                profile TEXT PRIMARY KEY, id TEXT NOT NULL, expires INTEGER NOT NULL, payload TEXT NOT NULL)""")
            db.execute("""CREATE TABLE IF NOT EXISTS scenes(
                scope TEXT PRIMARY KEY, revision INTEGER NOT NULL, items TEXT NOT NULL, previous TEXT)""")
            if db.execute("PRAGMA user_version").fetchone()[0] == 0:
                if self.path == DEFAULT_DB and LEGACY_DB.is_file():
                    self._import_layouts(db, LEGACY_DB)
                db.execute("PRAGMA user_version=1")

    @staticmethod
    def _import_layouts(db, legacy):
        # A running 0.2 client must never encounter a new panel kind. Import a
        # consistent read-only snapshot once; old outstanding proposals expire.
        old = sqlite3.connect(legacy.resolve().as_uri() + "?mode=ro", uri=True, timeout=2)
        try:
            old.execute("BEGIN")
            db.executemany(
                "INSERT OR IGNORE INTO profiles VALUES(?,?,?,?,?,?,NULL)",
                old.execute("SELECT id,source,symbols,revision,state,previous FROM profiles"),
            )
            db.executemany(
                "INSERT OR IGNORE INTO layouts VALUES(?,?)",
                old.execute("SELECT profile,entries FROM layouts"),
            )
        finally:
            old.close()

    @contextmanager
    def _db(self, write=False):
        db = sqlite3.connect(self.path, timeout=2, isolation_level=None)
        db.row_factory = sqlite3.Row
        try:
            if write:
                db.execute("BEGIN IMMEDIATE")
            yield db
            if write:
                db.commit()
        finally:
            db.close()

    def primary_symbols(self, source):
        """Recover the last primary profile's stable ID, never the changing quote set."""
        with self._db() as db:
            for row in db.execute(
                "SELECT id,symbols FROM profiles WHERE source=? ORDER BY rowid DESC", (source,)
            ):
                anchor = json.loads(row["symbols"])
                if anchor and row["id"] == scope_key(source, anchor):
                    return anchor
        return ["2330"]

    def saved_codes(self, source, symbols, db=None):
        scope = scope_key(source, symbols)
        result = set()
        with self._db() if db is None else nullcontext(db) as db:
            for row in db.execute(
                "SELECT state,previous,pending,entries FROM profiles LEFT JOIN layouts ON profile=id "
                "WHERE source=? AND symbols=?", (source, _json(list(symbols)))
            ):
                for data in row:
                    if data:
                        result.update(remembered_codes(json.loads(data)))
            for row in db.execute("SELECT items,previous FROM scenes WHERE scope=?", (scope,)):
                for data in row:
                    if data:
                        result.update(remembered_codes(json.loads(data)))
        return result

    def bind(self, source, symbols, *, slot=1, seed=None, detached=False, available=None):
        symbols = list(symbols)
        key = scope_key(source, symbols)
        if detached or slot != 1:
            key += ("-p" if detached else "-w") + str(slot)
        state = dict(
            view="desk", watchlist=symbols, symbol=symbols[0], panels=_template("focus", symbols)
        )
        with self._db(True) as db:
            if seed:
                state = apply_changes(state, seed, symbols, db, available=available)
            if detached:
                db.execute(
                    "UPDATE profiles SET revision=revision+1,previous=state,state=?,pending=NULL WHERE id=?",
                    (_json(state), key),
                )
            db.execute(
                "INSERT OR IGNORE INTO profiles VALUES(?,?,?,0,?,NULL,NULL)",
                (key, source, _json(symbols), _json(state)),
            )
        return key

    def profiles(self):
        with self._db() as db:
            return [
                dict(
                    profile=r["id"],
                    source=r["source"],
                    symbols=json.loads(r["symbols"]),
                    revision=r["revision"],
                )
                for r in db.execute("SELECT id,source,symbols,revision FROM profiles ORDER BY id")
            ]

    @staticmethod
    def _row(db, key):
        _require(type(key) is str and len(key) <= 64, "工作區識別碼錯誤")
        row = db.execute(
            "SELECT p.*,l.entries,s.choice FROM profiles p LEFT JOIN layouts l ON l.profile=p.id "
            "LEFT JOIN layout_selection s ON s.profile=p.id WHERE p.id=?",
            (key,),
        ).fetchone()
        _require(row is not None, "工作區不存在，請先開啟對應行情來源")
        return row

    @staticmethod
    def _state(row):
        current = json.loads(row["state"])
        layouts = json.loads(row["entries"] or "[]")
        return dict(
            profile=row["id"],
            source=row["source"],
            revision=row["revision"],
            current=current,
            layouts=layouts,
            layoutName=_layout_name(current["panels"], layouts, row["choice"], json.loads(row["symbols"])),
            undo=row["previous"] is not None,
            pending=json.loads(row["pending"] or "null"),
        )

    def charts(self, current, *, render=False):
        with self._db() as db:
            return chart_targets(current, db, render=render)

    def chart_edit(self, current, target, items):
        with self._db() as db:
            return indicator_changes(current, target, items, db)

    def read(self, key, with_catalog=False):
        with self._db() as db:
            db.execute("BEGIN")
            row = self._row(db, key)
            result = self._state(row)
            if with_catalog:
                result["catalog"] = catalog(
                    list(dict.fromkeys([*json.loads(row["symbols"]), *used_symbols(result["current"])])),
                    listed()[1]
                )
                result["catalog"]["custom"] = library._summary(db)
            return result

    def cue(self, key, signal, offset, speed):
        with self._db(True) as db:
            row = self._row(db, key)
            _require(
                row["source"] == signal["source"] and signal["symbol"] in (
                    *json.loads(row["symbols"]), *used_symbols(json.loads(row["state"]))
                ),
                "指定工作區與回放的行情來源或商品不符",
            )
            expires = int(time()) + 600
            cue = dict(
                id=secrets.token_hex(10),
                replayId=signal["replayId"],
                symbol=signal["symbol"],
                card=signal["card"],
                offset=offset,
                speed=speed,
                expires=expires,
            )
            db.execute(
                "INSERT OR REPLACE INTO replay_cues VALUES(?,?,?,?)",
                (key, cue["id"], expires, _json(cue)),
            )
            return dict(profile=key, cue=cue, status="等待使用者在工作台開啟")

    def dismiss_cue(self, key, cue):
        _require(type(cue) is str and re.fullmatch("[a-f0-9]{20}", cue), "回放提示已失效")
        with self._db(True) as db:
            db.execute("DELETE FROM replay_cues WHERE profile=? AND id=?", (key, cue))
        return {"id": cue}

    def display(self, key, after=None, collection=None, cue_id=None):
        with self._db() as db:
            db.execute("BEGIN")
            row = self._row(db, key)
            pending = json.loads(row["pending"] or "null")
            serial = str(row["revision"]) + "-" + (pending or {}).get("id", "")
            changed = collection is not None and collection != str(library.revision(db))
            cue = db.execute(
                "SELECT id,payload FROM replay_cues WHERE profile=? AND expires>?", (key, int(time()))
            ).fetchone()
            if not changed and serial == after and (cue_id or "") == (cue["id"] if cue else ""):
                return None
            result = self._state(row)
            if cue or cue_id:
                result["cue"] = json.loads(cue["payload"]) if cue else None
            if changed:
                result["library"] = library.snapshot(db)
            return result

    @staticmethod
    def _check(row, revision):
        if type(revision) is not int or row["revision"] != revision:
            raise Conflict("工作區已更新，請重新讀取後再操作。")

    def propose(self, key, revision, changes, *, preview=False):
        with self._db(not preview) as db:
            if preview:
                db.execute("BEGIN")
            row = self._row(db, key)
            self._check(row, revision)
            current = json.loads(row["state"])
            anchor = json.loads(row["symbols"])
            planned = apply_changes(current, changes, anchor, db, available=set(anchor).union(used_symbols(current)))
            _require(planned != current, "設定沒有變更")
            result = dict(profile=key, revision=revision, before=current, after=planned)
            if not preview:
                if row["pending"] is not None:
                    raise Conflict("已有待審提案，請先在工作台處理。")
                result["id"] = secrets.token_hex(12)
                db.execute(
                    "UPDATE profiles SET pending=? WHERE id=?",
                    (_json(dict(id=result["id"], after=planned)), key),
                )
            return result

    def create_and_open(self, key, revision, definition):
        """Append one immutable library version and show it in just this profile."""
        with self._db(True) as db:
            row = self._row(db, key)
            self._check(row, revision)
            if row["pending"]:
                raise Conflict("已有待審版面，請先在工作台處理。")
            current = json.loads(row["state"])
            item = library.create(db, definition)
            # A complete new row keeps the original panels in their columns.
            blocks = definition["blocks"]
            height = max((2 + len(b["panes"]) for b in blocks if b["type"] == "chart"), default=2)
            if len(blocks) > 1 and any(b["type"] in ("heatmap", "chart") for b in blocks):
                height = min(4, height + 1)
            new = dict(kind="custom", **item, width=12, height=height)
            # Reuse the layout validator. An invalid/full layout rolls back the
            # library insertion as well. Only existing symbols may be retained.
            after = apply_changes(current, {"panels": [new, *current["panels"]]},
                                  used_symbols(current), db)
            db.execute(
                "UPDATE profiles SET revision=revision+1,previous=state,state=? WHERE id=?",
                (_json(after), key),
            )
            return dict(item, appliedRevision=revision + 1)

    @staticmethod
    def _select_layout(db, key, choice):
        db.execute("INSERT OR REPLACE INTO layout_selection(profile,choice) VALUES(?,?)", (key, choice))

    def edit(self, key, obj, *, available=None, direct=False):
        _require(type(obj) is dict, "工作區操作必須是物件")
        op = obj.get("op")
        _require(op in ("edit", "undo", "accept", "discard", "save", "load", "forget"), "未知工作區操作")
        keys = {"op", "revision"}
        if op == "edit":
            keys.add("changes")
        elif op == "save":
            keys.add("name")
        elif op != "undo":
            keys.add("id")
        _require(set(obj) == keys, "工作區操作欄位不符")
        with self._db(True) as db:
            row = self._row(db, key)
            self._check(row, obj["revision"])
            state = self._state(row)
            previous = row["state"]
            if direct and state["pending"]:
                raise Conflict("本窗已有待審版面，請先處理。")
            if op in ("save", "forget"):
                layouts = state["layouts"]
                if op == "save":
                    name = obj["name"]
                    _require(
                        type(name) is str
                        and re.fullmatch(r"[\w .（）()-]{1,24}", name)
                        and name.strip(),
                        "名稱限 1 至 24 字，可使用中英文、數字、空格、括號、底線及連字號",
                    )
                    name = name.strip()
                    _require(
                        not any(t["name"].casefold() == name.casefold() for t in layouts),
                        "已有同名版面，請換個名稱",
                    )
                    _require(len(layouts) < 12, "已儲存 12 組版面，請先移除不再使用的版面。")
                    layouts.append(
                        dict(id=secrets.token_hex(8), name=name, panels=state["current"]["panels"])
                    )
                    self._select_layout(db, key, layouts[-1]["id"])
                else:
                    layouts = [t for t in layouts if t["id"] != obj["id"]]
                    _require(len(layouts) < len(state["layouts"]), "找不到這個版面。")
                    db.execute("DELETE FROM layout_selection WHERE profile=? AND choice=?", (key, obj["id"]))
                db.execute(
                    "INSERT OR REPLACE INTO layouts(profile,entries) VALUES(?,?)", (key, _json(layouts))
                )
                db.execute("UPDATE profiles SET revision=revision+1,pending=NULL WHERE id=?", (key,))
                return self._state(self._row(db, key))
            if op in ("edit", "load"):
                if op == "load":
                    item = next((t for t in state["layouts"] if t["id"] == obj["id"]), None)
                    _require(item is not None, "找不到這個版面。")
                    changes = {"panels": item["panels"]}
                else:
                    changes = obj["changes"]
                if direct:
                    available = set(json.loads(row["symbols"])).union(used_symbols(state["current"]))
                reset = type(changes) is dict and set(changes) == {"chart", "reset"} and changes["reset"] is True
                reset_desk = reset and changes["chart"] == "desk"
                if reset or type(changes) is dict and set(changes) == {"chart", "items"}:
                    changes = indicator_changes(state["current"], changes["chart"], changes.get("items"), db,
                                                reset=reset)
                next_state = apply_changes(
                    state["current"], changes, json.loads(row["symbols"]), db, available=available
                )
                if reset_desk:
                    next_state.pop("deskIndicators", None)
                choice = obj["id"] if op == "load" else changes.get("template")
                # A template and a saved layout can have identical panels. Changing only
                # the label must reach other windows without consuming the undo snapshot.
                if choice and choice != row["choice"] and any(
                    t["panels"] == next_state["panels"] for t in state["layouts"]
                ):
                    self._select_layout(db, key, choice)
                    if next_state == state["current"]:
                        db.execute("UPDATE profiles SET revision=revision+1,pending=NULL WHERE id=?", (key,))
                        return self._state(self._row(db, key))
                if next_state == state["current"]:
                    return state
            elif op == "undo":
                _require(row["previous"] is not None, "沒有可復原的版面設定")
                next_state = json.loads(row["previous"])
                previous = None
            else:
                if not state["pending"] or state["pending"]["id"] != obj["id"]:
                    raise Conflict("提案已失效，請重新檢視。")
                if op == "discard":
                    db.execute("UPDATE profiles SET pending=NULL WHERE id=?", (key,))
                    return self._state(self._row(db, key))
                next_state = apply_changes(
                    {}, state["pending"]["after"], json.loads(row["symbols"]), db, available=available
                )
            # A human edit always invalidates proposals based on the older revision.
            db.execute(
                "UPDATE profiles SET revision=revision+1,state=?,previous=?,pending=NULL WHERE id=?",
                (_json(next_state), previous, key),
            )
            return self._state(self._row(db, key))
