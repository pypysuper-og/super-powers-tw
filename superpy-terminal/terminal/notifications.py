"""Private signal inbox. The market loop never connects to SQLite. No MCP read API."""

import json
import re
import sqlite3
from contextlib import closing, contextmanager
from decimal import Decimal
from pathlib import Path
from queue import Empty, Full, Queue
from threading import Lock
from time import time

from .steamer import card_settings

PAGE = 25
FOLDERS = {"inbox": "archived=0", "unread": "archived=0 AND seen=0", "archive": "archived=1"}


def _encode(item):
    return json.dumps(item, sort_keys=True, separators=(",", ":"), allow_nan=False)


class NoticeStore:
    def __init__(self, workspace, source):
        path = Path(workspace)
        self.path = path.with_name(path.name + ".signals.sqlite3")
        self.source = source
        self.revision = self.errors = self.dropped = 0
        self.pending = Queue(2048)
        self.lock = Lock()

    @contextmanager
    def _transaction(self, write=True):
        with self.lock, closing(sqlite3.connect(self.path, timeout=1)) as db:
            db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            db.execute("CREATE TABLE IF NOT EXISTS notices (seq INTEGER PRIMARY KEY, source TEXT NOT NULL, "
                       "id TEXT UNIQUE NOT NULL, body TEXT NOT NULL, seen INTEGER DEFAULT 0, archived INTEGER DEFAULT 0)")
            db.execute("CREATE INDEX IF NOT EXISTS folder ON notices(source, archived, seq)")
            db.execute("CREATE TABLE IF NOT EXISTS saved_rules (seq INTEGER PRIMARY KEY AUTOINCREMENT, "
                       "source TEXT NOT NULL, body TEXT NOT NULL, saved INTEGER NOT NULL, UNIQUE(source, body))")
            yield db
            db.commit()
            if write:
                self.revision += 1

    def save_rules(self, cards):
        # Store only normalized rule inputs. No consent, grant, execution state or future start.
        rows = []
        for card in cards:
            spec = dict(symbol=card["symbol"], card=card["card"], **card_settings(card, [card["symbol"]]))
            for field in ("threshold", "activation"):
                if field in spec:
                    value = Decimal(spec[field])
                    spec[field] = format(value.normalize(), "f") if value else "0"
            rows.append((self.source, _encode(spec), int(time() * 1000)))
        with self._transaction() as db:
            db.executemany("INSERT OR REPLACE INTO saved_rules(source, body, saved) VALUES (?, ?, ?)", rows)

    def enqueue(self, signal):
        try:
            self.pending.put_nowait(signal)
        except Full:
            self.dropped += 1

    def flush(self, closing=False):
        batch = []
        while closing or len(batch) < 128:
            try:
                batch.append(self.pending.get_nowait())
            except Empty:
                break
        if not batch:
            return
        try:
            with self._transaction() as db:
                db.executemany("INSERT INTO notices(source, id, body) VALUES (?, ?, ?)",
                               [(self.source, s["noticeId"], _encode(s)) for s in batch])
        except (sqlite3.Error, OSError, ValueError, TypeError):
            self.errors += len(batch)
        finally:
            for _ in batch:
                self.pending.task_done()

    def _listing(self, folder, page):
        if type(page) is not int or not 0 <= page <= 10 ** 7 or folder not in (*FOLDERS, "saved"):
            raise ValueError("請指定通知資料夾和頁碼")
        source = (self.source,)
        with self._transaction(False) as db:
            counts = {name: db.execute(f"SELECT count(*) FROM notices WHERE source=? AND {where}", source).fetchone()[0]
                      for name, where in FOLDERS.items()}
            counts["saved"] = db.execute("SELECT count(*) FROM saved_rules WHERE source=?", source).fetchone()[0]
            page = min(page, max(0, (counts[folder] - 1) // PAGE))
            params = (self.source, PAGE, page * PAGE)
            if folder == "saved":
                rows = [dict(json.loads(body), savedAt=saved) for body, saved in db.execute(
                    "SELECT body, saved FROM saved_rules WHERE source=? ORDER BY seq DESC LIMIT ? OFFSET ?", params)]
            else:
                rows = [dict(json.loads(body), seen=bool(seen), archived=bool(archived)) for body, seen, archived in
                        db.execute("SELECT body, seen, archived FROM notices WHERE source=? AND " +
                                   FOLDERS[folder] + " ORDER BY seq DESC LIMIT ? OFFSET ?", params)]
            return dict(folder=folder, counts=counts, page=page, hasMore=counts[folder] > (page + 1) * PAGE,
                        rows=rows, revision=self.revision, source=self.source)

    def handle(self, obj):
        op = obj.get("op")
        if op == "list" and set(obj) == {"op", "folder", "page"}:
            return self._listing(obj["folder"], obj["page"])
        key = obj.get("noticeId")
        if (op not in ("read", "archive", "restore") or set(obj) != {"op", "noticeId"} or
                type(key) is not str or not re.fullmatch("[0-9a-f]{24}", key)):
            raise ValueError("請核對通知編號及操作")
        with self._transaction() as db:
            keypair = (self.source, key)
            row = db.execute("SELECT body, archived FROM notices WHERE source=? AND id=?", keypair).fetchone()
            if not row:
                raise ValueError("找不到這則通知，請確認行情來源或等候寫入。")
            archived = bool(row[1]) if op == "read" else op == "archive"
            db.execute("UPDATE notices SET seen=1, archived=? WHERE source=? AND id=?", (archived, *keypair))
            return dict(json.loads(row[0]), seen=True, archived=archived)
