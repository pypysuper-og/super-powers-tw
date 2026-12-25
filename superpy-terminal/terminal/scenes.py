"""Named sets of screens. Only the desktop owner can collect or restore them."""

import hashlib
import json
import secrets
import unicodedata
from concurrent.futures import Future, wait

from .links import check_groups
from .workspace import Conflict, _json, _require, apply_changes, scope_key

SCENE_ACTIONS = ("scenes", "saveScene", "replaceScene", "deleteScene", "restoreScene")
LIMIT = 12


def placement(value):
    # Geometry comes from the native window, never from an HTTP or MCP argument.
    text = "視窗尚未就緒，請等所有視窗載入完成"
    numbers = {"x", "y", "width", "height", "areaWidth", "areaHeight"}
    _require(type(value) is dict and set(value) == numbers | {"display", "maximized"}, text)
    _require(
        type(value["display"]) is str
        and 0 < len(value["display"]) <= 128
        and type(value["maximized"]) is bool,
        text,
    )
    for k in numbers:
        v = value[k]
        _require(type(v) is int and (-131072 if k in ("x", "y") else 1) <= v <= 131072, text)
    return value


def assign(entries, active, origin):
    # Keep the requesting shell alive, even if it was opened after the scene
    # was saved. Prefer the old slot numbers, then reuse other open shells.
    slots = [w["slot"] for w in entries]
    pool = sorted(active, key=lambda i: (i != origin, i not in slots, i))[: len(slots)]
    chosen = [i if i in pool else None for i in slots]
    spare = iter(i for i in pool if i not in slots)
    chosen = [i if i else next(spare, slot) for i, slot in zip(chosen, slots)]
    return dict(zip(chosen, entries, strict=True)), sorted(set(active) - set(chosen))


class Scenes:
    def __init__(self, desktop):
        self.owner = desktop
        self.store = desktop.store
        self.links = desktop.engine.links
        self.symbols = desktop.engine.symbols
        self.scope = scope_key(desktop.engine.source, desktop.engine.anchor)

    def read(self, db):
        item = db.execute("SELECT * FROM scenes WHERE scope=?", (self.scope,)).fetchone()
        rev, entries, previous = (
            (item["revision"], json.loads(item["items"]), json.loads(item["previous"] or "null"))
            if item
            else (0, [], None)
        )
        active = {}
        versions = []
        for slot, view in sorted(self.owner.views.items()):
            if view.server.flash:
                versions.append((slot, view.server.secret, "flash"))
                continue
            row = self.store._row(db, view.server.profile)
            active[slot] = self.store._state(row)
            versions.append((slot, view.server.secret, row["revision"], row["pending"]))
        key = _json([rev, self.links.current["revision"], versions])
        return hashlib.sha256(key.encode()).hexdigest(), active, entries, previous

    def capture(self):
        waiting = {}
        try:
            for slot, v in self.owner.views.items():
                if v.server.flash:
                    continue
                nonce = secrets.token_hex(12)
                waiting[slot] = Future()
                v.capture = (nonce, waiting[slot])
                v.window.send("capture", nonce=nonce)
            if wait(waiting.values(), timeout=2).not_done:
                raise Conflict("有視窗未回應，未切換情境。請確認視窗是否正常。")
            return {n: placement(f.result()) for n, f in waiting.items()}
        finally:
            for v in self.owner.views.values():
                v.capture = None

    def validate(self, db, scene):
        entries = scene["windows"]
        check_groups(scene["groups"], self.symbols)
        _require(1 <= len(entries) <= self.owner.limit, "情境視窗數量不符")
        occupied = set()
        for w in entries:
            slot = w["slot"]
            _require(
                type(slot) is int and 1 <= slot <= self.owner.limit and slot not in occupied,
                "情境視窗識別不符",
            )
            occupied.add(slot)
            placement(w["placement"])
            state = w["state"]
            _require({"symbol", "watchlist", "view", "panels"} <= set(state), "情境資料不完整")
            w["state"] = apply_changes({}, state, self.symbols, db)

    def inventory(self, origin, stamp, active, entries, previous):
        def summary(e):
            targets, closing = assign(e["windows"], active, origin)
            return dict(
                id=e["id"],
                name=e["name"],
                groups=e["groups"],
                closing=closing,
                windows=[
                    dict(
                        slot=i,
                        opening=i not in active,
                        view=w["state"]["view"],
                        symbol=w["state"]["symbol"],
                        panels=len(w["state"]["panels"]),
                        watch=len(w["state"]["watchlist"]),
                        placement=w["placement"],
                    )
                    for i, w in targets.items()
                ],
            )

        return dict(
            stamp=stamp,
            limit=LIMIT,
            active=list(active),
            flashCount=len(self.owner.views) - len(active),
            items=[summary(e) for e in entries],
            previous=summary(previous) if previous else None,
        )

    def perform(self, origin, obj):
        op = obj["op"]
        keys = {"op"} if op == "scenes" else {"op", "stamp", "name" if op == "saveScene" else "id"}
        _require(set(obj) == keys, "情境操作欄位錯誤")
        with self.store._db() as db:
            db.execute("BEGIN")
            stamp, active, entries, previous = self.read(db)
            if op == "scenes":
                return self.inventory(origin.slot, stamp, active, entries, previous)
            if stamp != obj["stamp"]:
                raise Conflict("視窗、群組或版面已變更，請重新檢視情境")
            if op == "saveScene":
                name = obj["name"]
                _require(
                    type(name) is str
                    and 1 <= len(name.strip()) <= 28
                    and all(
                        c not in "<>" and not unicodedata.category(c).startswith("C") for c in name
                    ),
                    "請輸入 1 至 28 字的情境名稱",
                )
                name = name.strip()
                _require(len(entries) < LIMIT, f"最多儲存 {LIMIT} 組情境")
                _require(
                    not any(e["name"] == name for e in entries), "名稱已使用。要替換內容請選「更新」。"
                )
                item = dict(name=name, id=secrets.token_hex(10))
            else:
                item = next((e for e in entries if e["id"] == obj["id"]), None)
                if op == "restoreScene" and previous and previous["id"] == obj["id"]:
                    item = previous
                _require(item is not None, "找不到此情境")
            if op == "restoreScene":
                self.validate(db, item)
                _require(
                    len(item["windows"]) + len(self.owner.views) - len(active) <= self.owner.limit,
                    "閃電下單窗會保留，請先關閉部分小窗再還原情境",
                )
                _require(
                    not any(w["pending"] for w in active.values()), "請先在各視窗處理待審的版面提案"
                )
        positions = {} if op == "deleteScene" else self.capture()
        staged = {}
        targets = {}
        closing = []
        try:
            if op == "restoreScene":
                targets, closing = assign(item["windows"], active, origin.slot)
                for i in targets:
                    if i not in active:
                        staged[i] = self.owner.prepare(i)
            # Never hold a SQLite transaction or a quote reader lock while a
            # native window is starting or reporting monitor coordinates.
            with self.links.writer:
                with self.store._db(True) as db:
                    if self.read(db)[0] != stamp:
                        raise Conflict("檢視後有變更，請重新選取情境")
                    if op == "deleteScene":
                        entries.remove(item)
                    else:
                        snapshot = dict(
                            groups=self.links.current["groups"],
                            windows=[
                                dict(slot=i, placement=positions[i], state=state["current"])
                                for i, state in active.items()
                            ],
                        )
                        self.validate(db, snapshot)
                        if op == "restoreScene":
                            previous = dict(snapshot, name="切換前的視窗", id="previous")
                            for i, w in targets.items():
                                key = (staged.get(i) or self.owner.views[i]).server.profile
                                if self.store._row(db, key)["pending"]:
                                    raise Conflict("目標視窗還有待審版面，請先開啟該視窗處理")
                                db.execute(
                                    """UPDATE profiles SET revision=revision+1,
                                              previous=state,state=? WHERE id=?""",
                                    (_json(w["state"]), key),
                                )
                        else:
                            item.update(snapshot)
                            if op == "saveScene":
                                entries.insert(0, item)
                    db.execute(
                        """INSERT INTO scenes VALUES(?,1,?,?)
                                  ON CONFLICT(scope) DO UPDATE SET revision=revision+1,
                                  items=excluded.items,previous=excluded.previous""",
                        (self.scope, _json(entries), _json(previous) if previous else None),
                    )
                if targets:
                    self.links.update(item["groups"], restored=True)
            # The snapshot and one level of recovery are durable before any
            # existing window can be retired. A shell failure keeps the origin.
            if targets:
                for i in list(staged):
                    self.owner.present(staged.pop(i), targets[i]["placement"])
                for i, w in targets.items():
                    if i in active:
                        self.owner.views[i].window.send("place", placement=w["placement"])
                for i in closing:
                    self.owner._retire(self.owner.views[i])
            return dict(name=item["name"], id=item["id"], windows=len(targets))
        finally:
            for v in staged.values():
                v.stop()
