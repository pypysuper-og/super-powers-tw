"""Portable, declarative settings and read-only records. No login or execution imports.

The web client seals private snapshots before storage and encrypts the entire
file before download. No password, file name or arbitrary database reaches here.
"""

import base64
import hashlib
import json
import math
import re
import secrets
import unicodedata
from time import time

from . import library, scenes
from .appearance import THEMES
from .instruments import MAX_QUOTES
from .instruments import etf, listed, remembered_codes
from .limits import OrderLimits, SAFE_INTEGER
from .links import check_groups
from .portable_replay import all_clips, clip_sizes, insert_clips
from .replay import SOURCES
from .workspace import Conflict, KINDS, STOCKS, _json, apply_changes, scope_key

FORMAT = "super-powers/1"
MAX_BYTES = 64 * 1024 * 1024  # Entire uncompressed JSON request, on this endpoint only.
BATCH_BYTES = 24 * 1024 * 1024  # Leave room for the other category and settings.
LIMIT_KEYS = ("lots", "amount", "orders", "capital")
SNAPSHOT_FIELDS = "created source mode symbols positions orders fills"


def require(ok, message="換機檔格式不符，請使用工作台匯出的檔案"):
    if not ok:
        raise ValueError(message)


def fields(obj, names):
    require(type(obj) is dict and set(obj) == set(names.split()))


def array(items, maximum=None):
    require(type(items) is list and (maximum is None or len(items) <= maximum))
    return items


def matches(pattern, text):
    return type(text) is str and re.fullmatch(pattern, text)


def number(n, lo=0, hi=SAFE_INTEGER):
    require(type(n) is int and lo <= n <= hi)


def unique(seen, key):
    require(key not in seen, "換機檔內有重複項目")
    seen.add(key)


def pick(row, names):
    return {k: row.get(k, "CASH") if k == "condition" else row[k] for k in names.split()}


def snapshot(engine):
    # Read a single published immutable frame on the HTTP worker. Do not block
    # the quote producer, query the SDK, or serialize the live ledger wholesale.
    frame = engine.frame
    require(frame is not None, "等待工作台完成初始化")
    ledger = frame.data["paper"]
    broker = ledger.get("broker")
    header = dict(created=frame.data["sent"], source=engine.source, mode="broker" if broker else "paper",
                  symbols=len(frame.details), positions=len(ledger["positions"]),
                  orders=len(ledger["orders"]), fills=len(ledger["fills"]))
    quotes = []
    for code, detail in frame.details.items():
        quote = frame.data["quotes"][code]
        quotes.append(dict(
            **pick(quote, "symbol day second ref price volume total open high low"),
            **pick(detail, "bids asks bookSecond bars tape tapeReasons restart gap partial barStart"),
            tickValid=not quote["tickProblem"] and not frame.data["issue"],
            bookValid=not quote["bookProblem"] and not frame.data["issue"],
        ))
    return dict(
        header=header, quotes=quotes,
        inventoryReady=not broker or broker["inventoryReady"],
        inventoryTime=broker["inventoryTime"] if broker else "",
        synced=not broker or broker["synced"],
        orderCount=ledger.get("orderCount"), fillCount=ledger["fillCount"],
        positions=[pick(p, "symbol condition qty cost realized sellable") for p in ledger["positions"]],
        orders=[pick(o, "symbol condition side price qty tif second day status filled trigger direction")
                for o in ledger["orders"]],
        fills=[pick(f, "symbol condition side price qty second day") for f in ledger["fills"]],
    )


def store_snapshot(db, item):
    fields(item, "header sealed")
    meta = item["header"]
    fields(meta, SNAPSHOT_FIELDS)
    number(meta["created"], 1, 8_640_000_000_000_000)
    for field in ("positions", "orders", "fills"):
        number(meta[field])
    number(meta["symbols"], 1, 100_000)
    require(meta["source"] in SOURCES and meta["mode"] in ("paper", "broker"))
    require(meta["mode"] != "broker" or meta["source"] == "superpy-readonly")
    sealed = item["sealed"]
    require(type(sealed) is str)
    raw = base64.b64decode(sealed, validate=True)
    require(raw.startswith(b"SPH1") and len(raw) >= 4 + 16 + 12 + 16,
            "歷史快照格式不符")
    key = hashlib.sha256(raw).hexdigest()
    saved = db.execute("SELECT header FROM saved_snapshots WHERE id=?", (key,)).fetchone()
    if saved:
        require(json.loads(saved[0]) == meta, "同一快照的摘要不符")
        return 0
    db.execute("INSERT INTO saved_snapshots VALUES(?,?,?,?)",
               (key, meta["created"], _json(meta), sealed))
    return 1


def client_display(client):
    fields(client, "layout recent")
    layout = client["layout"]
    require(type(layout) is dict and set(layout) <= {"left", "right", "bottom"})
    for v in layout.values():
        require(type(v) in (int, float) and math.isfinite(v) and abs(v) <= 131072)
    for name in array(client["recent"], 8):
        require(type(name) is str and (name in KINDS or matches("[a-f0-9]{16}-[1-9][0-9]?", name)))
    return client


def startup(store, scope):
    with store._db() as db:
        row = db.execute("SELECT stamp,data FROM portable_display").fetchone()
        draft = db.execute("SELECT data FROM limit_drafts WHERE scope=?", (scope,)).fetchone()
        return dict(display=dict(json.loads(row[1]), stamp=row[0]) if row else None,
                    draft=json.loads(draft[0]) if draft else {})


def settings(db, theme, client):
    panels = []
    for key, version, archived in db.execute("SELECT * FROM panel_heads ORDER BY id"):
        bodies = [library.resolve(db, key, n) for n in range(1, version + 1)]
        panels.append(dict(id=key, archived=bool(archived), versions=bodies))
    profiles = []
    for key, source, symbols, state, entries in db.execute(
        "SELECT id,source,symbols,state,entries FROM profiles LEFT JOIN layouts ON profile=id ORDER BY profiles.rowid"
    ):
        profiles.append(dict(id=key, source=source, symbols=json.loads(symbols),
                             state=json.loads(state), layouts=json.loads(entries or "[]")))
    groups = [dict(scope=row[0], items=json.loads(row[1]))
              for row in db.execute("SELECT scope,items FROM scenes ORDER BY scope")]
    drafts = {key: json.loads(data) for key, data in db.execute("SELECT * FROM limit_drafts")}
    for row in db.execute("SELECT * FROM personal_limits ORDER BY scope"):
        # A transfer can only suggest amounts. A checkmark or a ledger
        # revision is never a portable preference.
        active = {k: row[k] for k in LIMIT_KEYS if row[k] is not None}
        if active:
            drafts.setdefault(row["scope"], dict.fromkeys(LIMIT_KEYS)).update(active)
    return dict(theme=theme, client=client_display(client), panels=panels, profiles=profiles,
                scenes=groups, drafts=drafts)


def batches(index):
    # Plan from byte lengths. Avoid buffering years of saved shots just to
    # discover that the JSON request would be too large to import on B.
    rows, size = [], 0
    for key, created, length in sorted(index, key=lambda row: (row[1], row[0])):
        if rows and size + length + 512 > BATCH_BYTES:
            yield rows
            rows, size = [], 0
        rows.append((key, created))
        size += length + 512
    if rows:
        yield rows


def batch_key(rows):
    return hashlib.sha256(_json(rows).encode()).hexdigest()


def history_index(db):
    return db.execute("SELECT id,created,length(sealed) FROM saved_snapshots")


def parts(index):
    return [dict(key=batch_key(rows), first=rows[0][1], last=rows[-1][1], count=len(rows))
            for rows in batches(index)]


def select(index, choice):
    groups = list(batches(index))
    if choice is True:
        require(len(groups) <= 1, "已存紀錄較多，請重新開啟匯出畫面並分批選取。")
        return {key for group in groups for key, _ in group}
    for rows in groups:
        if choice == batch_key(rows):
            return {key for key, _ in rows}
    raise Conflict("這批記錄有變動，請重新開啟匯出畫面。")


def export_file(store, engine, obj):
    fields(obj, "op client settings clips history")
    require(type(obj["settings"]) is bool and all(
        type(obj[k]) is bool or matches("[a-f0-9]{64}", obj[k]) for k in ("clips", "history")))
    with store._db() as db:
        db.execute("BEGIN")
        prefs = settings(db, engine.appearance.current["name"], obj["client"]) if obj["settings"] else None
        clips, history = [], []
        if obj["clips"]:
            selected = select(clip_sizes(db, store.path), obj["clips"])
            clips = all_clips(db, store.path, selected)
        if obj["history"]:
            selected = select(history_index(db), obj["history"])
            for key, in db.execute("SELECT id FROM saved_snapshots ORDER BY created,id"):
                if key in selected:
                    row = db.execute("SELECT header,sealed FROM saved_snapshots WHERE id=?", (key,)).fetchone()
                    history.append(dict(header=json.loads(row[0]), sealed=row[1]))
    return dict(format=FORMAT, created=int(time()*1000), settings=prefs, clips=clips, snapshots=history)


def validate_profile(p):
    fields(p, "id source symbols state layouts")
    symbols = array(p["symbols"], 20 if p["source"] == "demo" else MAX_QUOTES)
    require(p["source"] in SOURCES and symbols and
            all(matches("[0-9]{4}", code) or (type(code) is str and etf(code)) for code in symbols) and len(set(symbols)) == len(symbols))
    if p["source"] == "demo":
        require(all(s in STOCKS or etf(s) for s in symbols))
    group = scope_key(p["source"], symbols)
    require(matches(group + r"(?:-[wp](?:[1-9]|10))?", p["id"]))
    return group


def validate_state(db, symbols, state):
    require(type(state) is dict and {"symbol", "watchlist", "view", "panels"} <= set(state))
    require("template" not in state)
    return apply_changes({}, state, symbols, db)


def validate_layouts(db, symbols, rows):
    names, keys = set(), set()
    for row in array(rows, 12):
        fields(row, "id name panels")
        require(matches("[a-f0-9]{16}", row["id"]) and
                matches(r"[\w .（）()-]{1,24}", row["name"]) and row["name"].strip())
        unique(keys, row["id"])
        unique(names, row["name"].casefold())
        row["panels"] = apply_changes({}, {"panels": row["panels"]}, symbols, db)["panels"]


def validate_scenes(db, symbols, rows):
    names, keys = set(), set()
    for scene in array(rows, scenes.LIMIT):
        fields(scene, "id name windows groups")
        name = scene["name"]
        require(matches("[0-9a-f]{20}", scene["id"]) and type(name) is str and
                1 <= len(name.strip()) <= 28 and
                all(ch not in "<>" and not unicodedata.category(ch).startswith("C") for ch in name))
        unique(keys, scene["id"])
        unique(names, name)
        check_groups(scene["groups"], symbols)
        slots = set()
        for window in array(scene["windows"], 10):
            fields(window, "slot placement state")
            number(window["slot"], 1, 10)
            unique(slots, window["slot"])
            placement = scenes.placement(window["placement"])
            require(not any(unicodedata.category(c).startswith("C") for c in placement["display"]))
            window["state"] = validate_state(db, symbols, window["state"])
        require(slots)


def validate_drafts(drafts):
    require(type(drafts) is dict)
    for key, limits in drafts.items():
        require(key == "demo" or matches(r"superpy-(?:readonly|sim)/(?:broker|paper)/[a-f0-9]{64}", key))
        fields(limits, " ".join(LIMIT_KEYS))
        OrderLimits().updated(dict(revision=0, **limits), "/broker/" in key)


def merge_panels(db, panels, replace, summary):
    ids = set()
    changed = False
    for panel in array(panels, library.PANEL_LIMIT):
        fields(panel, "id archived versions")
        key, archived = panel["id"], panel["archived"]
        require(matches(library.ID_PATTERN, key) and type(archived) is bool)
        unique(ids, key)
        versions = array(panel["versions"], library.VERSION_LIMIT)
        require(versions)
        old = db.execute("SELECT version,archived FROM panel_heads WHERE id=?", (key,)).fetchone()
        current = old[0] if old else 0
        for version, item in enumerate(versions, 1):
            require(type(item) is dict)
            body = library.validate_definition(item)
            if version <= current:
                require(library.resolve(db, key, version) == body,
                        "兩機有同編號、同版本但內容不同的面板。請保留兩份換機檔，可先只匯入歷史。")
            else:
                db.execute("INSERT INTO panel_history VALUES(?,?,?)", (key, version, _json(body)))
        head = max(len(versions), current)
        hidden = archived if not old or replace else bool(old[1])
        if not old or head != current or old[1] != hidden:
            db.execute("INSERT OR REPLACE INTO panel_heads VALUES(?,?,?)", (key, head, hidden))
            changed = True
            summary["changedPanels"] += 1
    if changed:
        require(not library._pending(db), "面板庫有待審提案，請先處理或只匯入歷史。")
        require(db.execute("SELECT count(*) FROM panel_heads").fetchone()[0] <= library.PANEL_LIMIT,
                "合併後超出面板庫容量。請先只匯入歷史。")
        db.execute("UPDATE panel_state SET revision=revision+1 WHERE singleton=1")


def merge_settings(db, prefs, replace, summary):
    fields(prefs, "theme client panels profiles scenes drafts")
    require(prefs["theme"] in THEMES)
    client_display(prefs["client"])
    merge_panels(db, prefs["panels"], replace, summary)
    scopes, keys, seen = {}, set(), set()
    for p in array(prefs["profiles"]):
        scope = validate_profile(p)
        key, symbols = p["id"], p["symbols"]
        available = scopes.setdefault(scope, set(symbols).union(listed()[1]))
        # Importing an old favorite must not depend on today's market listing.
        # Missing instruments will only be retained as inactive references.
        available.update(remembered_codes(p))
        unique(keys, key)
        state = validate_state(db, available, p["state"])
        validate_layouts(db, available, p["layouts"])
        summary["layouts"] += len(p["layouts"])
        row = db.execute("SELECT revision,state,pending FROM profiles WHERE id=?", (key,)).fetchone()
        if row:
            layouts = db.execute("SELECT entries FROM layouts WHERE profile=?", (key,)).fetchone()
            if state == json.loads(row[1]) and p["layouts"] == (json.loads(layouts[0]) if layouts else []):
                continue
            if row[0] or row[2] or layouts:
                summary["conflicts"] += 1
                if not replace:
                    continue
                require(not row[2], "本機有待審版面，請先處理或選擇保留本機設定。")
            db.execute("UPDATE profiles SET revision=revision+1, previous=state, state=? WHERE id=?",
                       (_json(state), key))
        else:
            db.execute("INSERT INTO profiles VALUES(?,?,?,1,?,NULL,NULL)",
                       (key, p["source"], _json(symbols), _json(state)))
        db.execute("INSERT OR REPLACE INTO layouts VALUES(?,?)", (key, _json(p["layouts"])))
        summary["changedProfiles"] += 1
    for group in array(prefs["scenes"]):
        fields(group, "scope items")
        key = group["scope"]
        unique(seen, key)
        require(key in scopes)
        validate_scenes(db, scopes[key].union(remembered_codes(group["items"])), group["items"])
        summary["scenes"] += len(group["items"])
        prior = db.execute("SELECT items FROM scenes WHERE scope=?", (key,)).fetchone()
        if prior and json.loads(prior[0]) == group["items"]:
            continue
        if prior:
            summary["conflicts"] += 1
            if not replace:
                continue
        db.execute(
            "INSERT INTO scenes VALUES(?,1,?,NULL) ON CONFLICT(scope) DO UPDATE SET "
            "items=excluded.items, revision=revision+1, previous=NULL",
            (key, _json(group["items"])),
        )
        summary["changedScenes"] += 1
    validate_drafts(prefs["drafts"])
    for key, values in prefs["drafts"].items():
        prev = db.execute("SELECT data FROM limit_drafts WHERE scope=?", (key,)).fetchone()
        if prev and json.loads(prev[0]) != values:
            summary["conflicts"] += 1
            if not replace:
                continue
        db.execute("INSERT OR REPLACE INTO limit_drafts VALUES(?,?)", (key, _json(values)))
    # Deliberately no write to personal_limits, active rules, trading sessions,
    # recent replay cues, pending AI proposals, confirmations or login settings.
    summary.update(profiles=len(keys), panels=len(prefs["panels"]), drafts=len(prefs["drafts"]))


def workspace_stamp(db, engine, client, payload):
    # Recheck both ends of a preview without hashing the changing live quote stream.
    digest = hashlib.sha256(_json([engine.appearance.current, client, payload]).encode())
    for query in (
        "SELECT id,revision,pending FROM profiles ORDER BY id",
        "SELECT scope,revision FROM scenes ORDER BY scope",
        "SELECT * FROM panel_state",
        "SELECT * FROM limit_drafts ORDER BY scope",
        "SELECT * FROM portable_display",
        "SELECT id FROM saved_snapshots ORDER BY id",
        "SELECT serial,id FROM portable_clips ORDER BY serial",
    ):
        for row in db.execute(query):
            digest.update(_json(list(row)).encode())
    return digest.hexdigest()


def restore(store, engine, obj, retired):
    require(engine.source == "demo" and engine.live is None,
            "請在新電腦開啟離線模擬再匯入。此操作不會中斷目前的連線。")
    commit = obj["op"] == "import"
    fields(obj, "op file replace client stamp" if commit else "op file replace client")
    file, replace, client = obj["file"], obj["replace"], client_display(obj["client"])
    require(type(replace) is bool and type(file) is dict and file.get("format") == FORMAT,
            "不支援此換機檔版本")
    fields(file, "format created settings snapshots clips")
    number(file["created"], 1, 8_640_000_000_000_000)
    shots, clips = array(file["snapshots"]), array(file["clips"])
    prefs = file["settings"]
    require(prefs is not None or shots or clips, "換機檔沒有可匯入的項目")
    summary = dict(created=file["created"], profiles=0, layouts=0, panels=0, scenes=0, drafts=0,
                   changedProfiles=0, changedPanels=0, changedScenes=0, conflicts=0,
                   snapshots=len(shots), clips=len(clips), newSnapshots=0, newClips=0,
                   applyDisplay=False, displayConflict=False, theme=None)
    with store._db(True) as db:
        stamp = workspace_stamp(db, engine, client, [replace, file])
        if commit and obj["stamp"] != stamp:
            raise Conflict("預覽後資料有變動，請重新預覽再匯入。")
        if not commit:
            db.execute("SAVEPOINT preview")
        if prefs is not None:
            merge_settings(db, prefs, replace, summary)
            theme = engine.appearance
            previous = db.execute("SELECT data FROM portable_display").fetchone()
            summary["theme"] = prefs["theme"]
            differs = prefs["theme"] != theme.current["name"] or client != prefs["client"]
            customized = bool((theme.path and theme.path.is_file()) or previous or
                              client["layout"] or client["recent"])
            summary["displayConflict"] = bool(differs and customized)
            summary["applyDisplay"] = bool(replace or not summary["displayConflict"])
            if summary["applyDisplay"] and (not previous or json.loads(previous[0]) != prefs["client"]):
                db.execute("INSERT OR REPLACE INTO portable_display VALUES(1,?,?)",
                           (secrets.token_hex(12), _json(prefs["client"])))
        summary["newClips"] = insert_clips(db, store.path, clips)
        summary["newSnapshots"] = sum(store_snapshot(db, item) for item in shots)
        require(not retired.is_set() and not engine.closed.is_set(), "工作台已關閉")
        if not commit:
            db.execute("ROLLBACK TO preview")
            return dict(summary, stamp=stamp)
        if engine.products is not None and (summary["changedProfiles"] or summary["changedScenes"]):
            saved = store.saved_codes(engine.source, engine.anchor, db)
        else:
            saved = set()
    if saved:
        engine.retain_missing(saved)
    if summary["applyDisplay"]:
        try:
            engine.appearance.select(prefs["theme"])
        except OSError:
            summary["warning"] = "資料已匯入。主題未能寫入，請從設定重新選取。"
    return summary


def handle(store, engine, obj, retired):
    try:
        op = obj.get("op")
        if op == "capture":
            fields(obj, "op")
            return snapshot(engine)
        if op == "export":
            return export_file(store, engine, obj)
        if op in ("preview", "import"):
            return restore(store, engine, obj, retired)
        if op == "save":
            fields(obj, "op snapshot")
            with store._db(True) as db:
                return dict(added=store_snapshot(db, obj["snapshot"]))
        with store._db() as db:
            if op == "parts":
                fields(obj, "op")
                return dict(history=parts(history_index(db)), clips=parts(clip_sizes(db, store.path)))
            if op == "list":
                fields(obj, "op")
                return dict(items=[dict(id=key, header=json.loads(header)) for key, header in db.execute(
                    "SELECT id,header FROM saved_snapshots ORDER BY created DESC,id")])
            if op == "read":
                fields(obj, "op id")
                require(matches("[0-9a-f]{64}", obj["id"]))
                row = db.execute("SELECT header,sealed FROM saved_snapshots WHERE id=?", (obj["id"],)).fetchone()
                require(row, "找不到這筆歷史快照")
                return dict(header=json.loads(row[0]), sealed=row[1])
        raise ValueError("不支援此換機操作")
    except (KeyError, TypeError, IndexError, AttributeError, OverflowError, RecursionError,
            UnicodeError, ArithmeticError) as exc:
        raise ValueError("換機檔內容不完整或格式不符，請重新匯出。") from exc
