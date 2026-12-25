"""One desktop palette, independent of accounts, execution authority and saved layouts."""

from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock

THEMES = ("dark", "light")


class Appearance:
    def __init__(self, workspace=None):
        self.lock = Lock()
        self.on_change = None
        self.path = Path(str(workspace) + ".theme") if workspace else None
        try:
            saved = self.path.read_text(encoding="ascii").strip() if self.path else None
        except (OSError, UnicodeError):
            saved = None
        self.current = dict(name=saved if saved in THEMES else "dark", revision=0)

    def select(self, name):
        if name not in THEMES:
            raise ValueError("請選擇暗色或亮色")
        notify = None
        with self.lock:
            if name != self.current["name"]:
                if self.path:
                    with NamedTemporaryFile(dir=self.path.parent, delete_on_close=False) as f:
                        f.write(name.encode("ascii"))
                        f.close()
                        Path(f.name).replace(self.path)
                self.current = dict(name=name, revision=self.current["revision"] + 1)
                notify = self.on_change
            selected = self.current
        if notify is not None:
            notify()
        return selected
