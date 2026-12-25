"""Forward complete, masked SDK lines to the private desktop pipe during sign-in."""

import re
from contextlib import contextmanager, redirect_stderr, redirect_stdout
from threading import RLock


_LIMIT = 8192
_MASK = "••••"
_ANSI = re.compile(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|$))")
# The SDK prints dictionaries (including group/trader) before returning rows.
_ROW = re.compile(r"""['"](?:account|account_flag|broker_id|person_id|trader|group|user_id|account_name)['"]\s*:""", re.I)
_PRIVATE = re.compile(
    r"""(?ix)(?<![\w])((?:person[_ -]?(?:id|pwd)|user(?:[_ -]?(?:name|id))?|uid|idno|id|name|pwd|pass(?:word)?|"""
    r"""(?:access[_ -]?|refresh[_ -]?)?token|api[_ -]?key|secret|authorization|cookie|account(?:[_ -]?(?:id|no|name))?|"""
    r"""broker[_ -]?id|group|trader|身[分份]證(?:字號)?|帳[戶號]|密碼|姓名|憑證路徑)['"]?\s*[:=：]\s*).*"""
)
_PATH = re.compile(r"""(?i)(?:[a-z]:[\\/]|\\\\|/home/|/Users/)[^\r\n\]\[]*[\\/]""")
_IDENT = re.compile(r"(?i)[A-Z][A-Z0-9]\d{8}|\d{6,}|[\w.+-]+@[\w.-]+|[A-Za-z0-9_+/=-]{32,}")


class _Lines:
    encoding = "utf-8"
    errors = "replace"

    def __init__(self, owner, stream):
        self.owner = owner
        self.stream = stream
        self.pending = ""
        self.overflow = False

    def isatty(self):
        return False

    def flush(self):
        # Logging handlers can flush between writes in the middle of a secret.
        pass

    def write(self, data):
        with self.owner.lock:
            if self.owner.send is not None:
                for piece in data.splitlines(keepends=True):
                    if len(piece) + len(self.pending) > _LIMIT:
                        self.overflow = True
                        self.pending = ""
                    if not self.overflow:
                        self.pending += piece
                    if piece.endswith(("\r", "\n")):
                        self.finish()
        return len(data)

    def finish(self):
        if self.overflow:
            self.owner.send(self.stream, "〔過長的 SDK 訊息已隱藏〕")
        elif self.pending.strip():
            self.owner.send(self.stream, self.owner.mask(self.pending.rstrip("\r\n")))
        self.pending = ""
        self.overflow = False


class LoginOutput:
    """Some SDK loggers keep their stream forever. Retire it without retaining the window or secrets."""

    def __init__(self, send):
        self.send = send
        self.lock = RLock()
        self.secrets = set()
        self.out = _Lines(self, "stdout")
        self.err = _Lines(self, "stderr")

    def protect(self, *values):
        with self.lock:
            self.secrets.update(v for v in values if isinstance(v, str) and v)

    def mask(self, text):
        line = _ANSI.sub("", text)
        if _ROW.search(line):
            return "〔SDK 帳戶資料已遮蔽〕"
        line = _PRIVATE.sub(lambda m: m[1] + _MASK, line)
        for secret in sorted(self.secrets, key=len, reverse=True):
            line = re.sub(re.escape(secret), _MASK, line, flags=re.I)
        line = _PATH.sub("…/", line)
        line = _IDENT.sub(_MASK, line)
        return "".join(c for c in line if c == "\t" or c.isprintable())

    @contextmanager
    def capture(self):
        # Desktop sign-in is single-owner and precedes all HTTP/quote workers.
        with redirect_stdout(self.out), redirect_stderr(self.err):
            try:
                yield
            finally:
                with self.lock:
                    try:
                        if self.send is not None:
                            self.out.finish()
                            self.err.finish()
                    finally:
                        self.send = None
                        self.secrets.clear()
