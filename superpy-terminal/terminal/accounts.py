"""Interactive SuperPy login. Neither credentials nor raw account rows reach HTTP."""

import os
import re
from contextlib import contextmanager, nullcontext, redirect_stderr, redirect_stdout

from .login_output import LoginOutput


# Sources offered by interactive entry points. Archive readers also understand
# older profile identifiers so historical data does not require a migration.
ENTRY_SOURCES = ("demo", "superpy-readonly")


class LoginError(RuntimeError):
    """Only messages created here are safe for display."""


@contextmanager
def quiet_sdk():
    # The SDK prints the identity and all accounts during initialization.
    with open(os.devnull, "w") as sink, redirect_stdout(sink), redirect_stderr(sink):
        yield


def _ident(row):
    if not isinstance(row, dict) or row.get("account_flag") != "證券":
        return None
    account, broker = row.get("account"), row.get("broker_id")
    if not all(
        isinstance(v, str) and re.fullmatch(r"[A-Za-z0-9-]{2,24}", v.strip()) for v in (account, broker)
    ):
        return None
    return account.strip(), broker.strip()


def _accounts(rows):
    if not isinstance(rows, (tuple, list)):
        raise LoginError("無法讀取證券帳號清單，請重新登入。")
    entries = []
    for row in rows:
        key = _ident(row)
        if not key:
            continue
        # 2.1.4 indexes by account only, including accounts from other markets.
        # Do not let two different rows silently resolve to the same SDK key.
        matches = sum(isinstance(r, dict) and str(r.get("account", "")).strip() == key[0] for r in rows)
        if matches == 1:
            entries.append((key, row["account"]))
    if not entries:
        raise LoginError("找不到可明確辨識的證券帳號，請核對開戶類別與權限。")
    return entries


def _label(key):
    account, broker = key
    return f"證券　分公司 {broker}　帳號 ••••{account[-3:] if len(account) > 4 else account[-1:]}"


def connect_account(source, credentials, choose, progress, *, verified=None, screen=None):
    output = LoginOutput(screen)
    with output.capture() if screen is not None else nullcontext():
        return _connect(source, credentials, choose, progress, verified, output)


def _connect(source, credentials, choose, progress, verified, output):
    muted = quiet_sdk if output.send is None else nullcontext
    if source not in ("superpy-sim", "superpy-readonly"):
        raise ValueError("未知的行情來源")
    api = None
    keep = False
    try:
        progress("正在載入 SuperPy SDK…")
        try:
            with muted():
                import kgisuperpy as kgi
        except ImportError:
            raise LoginError("目前的 Python 環境沒有可用的 kgisuperpy，請參閱 README") from None
        uid, pwd = credentials()
        try:
            uid = uid.strip()
            if not uid or not pwd:
                raise LoginError("未提供登入資料")
            progress("正在登入並初始化 SuperPy…")
            output.protect(uid, pwd)
            with muted():
                api = kgi.login(uid, pwd, simulation=source == "superpy-sim")
        finally:
            del uid, pwd
        if api is None or getattr(api, "Quote", None) is None:
            raise LoginError("登入或加值行情初始化失敗，請核對帳密與行情權限。")
        progress("正在取得可選證券帳號…")
        with muted():
            rows = api.show_account()
            entries = _accounts(rows)
            for row in rows:
                if isinstance(row, dict):
                    output.protect(*(row.get(k) for k in ("account", "trader", "group", "account_name")))
            output.protect(*(key[0] for key, _ in entries))
        labels = [_label(key) for key, _ in entries]
        if len(set(labels)) != len(labels):
            raise LoginError("遮蔽後的帳號無法區分，已取消登入。")
        index = choose(labels)
        if type(index) is not int or not 0 <= index < len(entries):
            raise LoginError("未選擇有效的證券帳號，已取消登入。")
        expected, raw = entries[index]
        progress("正在設定證券帳號、補檔並核對登入資訊…")
        with muted():
            api.set_Account(raw)
            current = api.login_info()
        if not isinstance(current, dict) or _ident(current.get("證券")) != expected:
            raise LoginError("帳號或分公司核對失敗，已停止連線。")
        progress("已核對 " + labels[index] + "，準備訂閱加值行情。")
        if verified is not None:
            verified(api, kgi, expected, labels[index])
        keep = True
        return api, labels[index]
    except LoginError:
        raise
    except (KeyboardInterrupt, EOFError):
        raise LoginError("已取消登入") from None
    except Exception:
        raise LoginError("SuperPy 登入或行情初始化失敗，請核對環境與權限。") from None
    finally:
        if api is not None and not keep and hasattr(api, "logout"):
            try:
                with quiet_sdk():
                    api.logout()
            except Exception:
                raise LoginError("無法確認已完成登出，請核對 SDK 連線。") from None
