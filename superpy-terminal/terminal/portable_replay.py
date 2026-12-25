"""Validation and merging for user-approved, read-only imported market replays."""

import json
import re

from . import replay
from .recording import AFTER, BEFORE
from .steamer import RECORDABLE, number
from .workspace import _json


def check(ok):
    if not ok:
        raise ValueError("換機檔中的回放片段格式或事件順序不符")


def fields(obj, names):
    check(type(obj) is dict and set(obj) == set(names.split()))


def integer(value, lo=0, hi=2**53 - 1):
    check(type(value) is int and lo <= value <= hi)


def trade(tick):
    fields(tick, "second price qty total ref")
    integer(tick["second"], 0, 86399)
    for k in ("qty", "price", "total", "ref"):
        integer(tick[k], 1)
    check(tick["total"] >= tick["qty"])


def validate_clip(clip):
    fields(clip, "signal created coverage steps")
    integer(clip["created"], 1)
    s, c, steps = clip["signal"], clip["coverage"], clip["steps"]
    fields(s, "id symbol card second day price total config replayId source count previous peak "
              "stateBefore stateAfter evaluator")
    check(s["source"] in replay.SOURCES and s["card"] in RECORDABLE and
          re.fullmatch(replay.ID, s["replayId"]) and re.fullmatch(r"[0-9]{4}[0-9A-Z]{0,2}", s["symbol"]) and
          re.fullmatch(r"[0-9]{8}", s["day"]))
    check(s["stateBefore"] == "armed" and s["stateAfter"] == "fired")
    check(s["evaluator"] is None or re.fullmatch("[a-f0-9]{64}", s["evaluator"]))
    for name in ("id", "price", "total", "count"):
        integer(s[name], 1)
    integer(s["second"], 0, 86399)
    for name in ("previous", "peak"):
        if s[name] is not None:
            trade(s[name])
    cfg = s["config"]
    trailing = s["card"] in ("TW-C06", "TW-C07")
    fields(cfg, "direction threshold activation" if trailing else "direction threshold")
    check(cfg["direction"] in ("lte", "gte"))
    floor = number(cfg["threshold"])
    check((s["card"] == "TW-C03" or floor > 0) and (s["card"] != "TW-C02" or floor % 1 == 0))
    if trailing:
        check(cfg["direction"] == "lte" and number(cfg["activation"]) > 0 and
              (s["card"] != "TW-C07" or floor <= 100))
    fields(c, "before after status prefixLost")
    integer(c["before"], 0, BEFORE)
    integer(c["after"], 0, AFTER)
    check(c["status"] in replay.STATUS and type(c["prefixLost"]) is bool)
    check(type(steps) is list and len(steps) == c["before"] + 1 + c["after"])
    last = 0
    for pos, row in enumerate(steps, -c["before"]):
        fields(row, "offset cardState kind second elapsedMs tick book")
        integer(row["offset"], pos, pos)
        integer(row["second"], 0, 86399)
        integer(row["elapsedMs"], last)
        last = row["elapsedMs"]
        state = row["cardState"]
        fields(state, "state count peakCents")
        check(state["state"] in ("unobserved", "armed", "fired"))
        integer(state["count"])
        if state["peakCents"] is not None:
            integer(state["peakCents"], 1)
        tick, book = row["tick"], row["book"]
        if tick is not None:
            trade(tick)
        if book is not None:
            fields(book, "second bids asks")
            integer(book["second"], 0, 86399)
            for side in (book["bids"], book["asks"]):
                check(type(side) is list and len(side) <= 5)
                for level in side:
                    check(type(level) is list and len(level) == 2)
                    integer(level[0])
                    integer(level[1])
        check(row["kind"] in ("tick", "book") and row[row["kind"]] is not None and
              row["second"] == row[row["kind"]]["second"])
        if pos == 0:
            check(row["kind"] == "tick" and all(s[k] == tick[k] for k in ("second", "price", "total")))
    if c["status"] == "recording":
        c["status"] = "unfinished"  # No recorder on this machine owns the imported tail.
    return s["replayId"]


def local_clips(path, *, sizes=False):
    archive = replay.Archive(path, include_private=True)
    if archive.path.is_file():
        with archive._db() as rd:
            if rd.execute("SELECT 1 FROM sqlite_master WHERE name='clips'").fetchone():
                recordings = archive._recordings(rd)
                if sizes:
                    yield from rd.execute(f"SELECT id,created,length(CAST(data AS BLOB)) FROM {recordings}")
                else:
                    yield from rd.execute(f"SELECT id,data FROM {recordings} ORDER BY serial")


def clip_sizes(db, path):
    sizes = {key: (json.loads(raw)["created"], size) for key, raw, size in db.execute(
        "SELECT id,summary,length(CAST(data AS BLOB)) FROM portable_clips")}
    sizes.update((key, (created, size)) for key, created, size in local_clips(path, sizes=True))
    return [(key, created, size) for key, (created, size) in sizes.items()]


def all_clips(db, path, selected):
    unique = {key: raw for key, raw in db.execute("SELECT id,data FROM portable_clips ORDER BY serial")
              if key in selected}
    unique.update((key, raw) for key, raw in local_clips(path) if key in selected)
    check(set(unique) == selected)
    result = [json.loads(raw) for raw in unique.values()]
    for clip in result:
        validate_clip(clip)
    return sorted(result, key=lambda clip: clip["created"])


def insert_clips(db, path, clips):
    if not clips:
        return 0
    seen = set()
    local = {key for key, _ in local_clips(path)}
    added = 0
    for clip in sorted(clips, key=lambda item: item["created"]):
        key = validate_clip(clip)
        check(key not in seen)
        seen.add(key)
        s = clip["signal"]
        if key in local:
            continue
        existing = db.execute("SELECT data FROM portable_clips WHERE id=?", (key,)).fetchone()
        if existing:
            old = json.loads(existing[0])
            if old == clip:
                continue
            # A second export can complete a fragment saved while A was still recording.
            check(s == old["signal"] and old["created"] == clip["created"])
            if old["coverage"]["status"] != "unfinished":
                check(clip["coverage"]["status"] == "unfinished")
                continue
            if len(old["steps"]) > len(clip["steps"]):
                continue
            check(clip["steps"][:len(old["steps"])] == old["steps"])
        db.execute(
            "INSERT OR REPLACE INTO portable_clips(id,source,symbol,card,day,summary,data) "
            "VALUES(?,?,?,?,?,?,?)",
            (key, s["source"], s["symbol"], s["card"], s["day"],
             _json(replay.clip_summary(clip)), _json(clip)),
        )
        added += 1
    return added
