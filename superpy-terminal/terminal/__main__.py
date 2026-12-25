import argparse
import re
import sys
import webbrowser
from pathlib import Path

from .accounts import ENTRY_SOURCES
from .engine import Engine
from .instruments import MAX_QUOTES
from .instruments import etf, tradable
from .market import STOCKS
from .server import LocalServer
from .workspace import Store
from .steamer import DEFAULT_PATH, Steamer
from .superpy import SuperPyFeed, login
from .market_clock import MarketClock


def choose_symbols(source, raw):
    if raw is None:
        return list(STOCKS) if source == "demo" else ["2330", "2317", "2454"]
    symbols = list(dict.fromkeys(s.strip().upper() for s in raw.split(",")))
    if source == "demo":
        if len(symbols) > 20 or any(s not in STOCKS and not etf(s) for s in symbols):
            raise ValueError("合成行情可選最多 20 檔台幣 ETF 或 " + ", ".join(STOCKS))
    elif len(symbols) > MAX_QUOTES or any(not tradable(s) for s in symbols):
        raise ValueError(f"請指定 1 至 {MAX_QUOTES} 檔普通股或台幣 ETF 代碼，以半形逗號分隔")
    return symbols


def main(argv=None):
    parser = argparse.ArgumentParser(description="Super Powers · 台股整股與本機模擬")
    parser.add_argument("--source", choices=ENTRY_SOURCES, default="demo")
    parser.add_argument("--symbols", help="選用舊版工作區的初始代碼，省略時自動載入自選股")
    parser.add_argument("--port", type=int, default=8784)
    parser.add_argument("--no-browser", action="store_true")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--steamer", type=Path, default=DEFAULT_PATH, help="已檢查的 standard_cards.py")
    group.add_argument("--no-steamer", action="store_true")
    args = parser.parse_args(argv)
    if not 0 <= args.port <= 65535:
        parser.error("連接埠超出範圍")
    try:
        symbols = choose_symbols(args.source, args.symbols)
    except ValueError as exc:
        parser.error(str(exc))
    plugin = Steamer(None if args.no_steamer else args.steamer)
    store = Store()
    if args.source != "demo" and not args.symbols:
        symbols = store.primary_symbols(args.source)
    engine = Engine(symbols, source=args.source, plugin=plugin, archive=store.path)
    engine.load_directory(store)
    try:
        with LocalServer(engine, args.port, store=store) as server:
            if args.source != "demo":
                def verified(*account):
                    engine.sync_clock(MarketClock(), lambda message: print(message, flush=True))
                    engine.configure_paper(*account)

                api = login(args.source, verified=verified)
                engine.feed = SuperPyFeed(api, engine.quote_symbols, engine.publish, clock=engine.market_clock)
                engine.attach_history(api)
            engine.start()
            print(f"Super Powers  {server.origin}/", flush=True)
            print(
                "關閉後清空模擬帳本，保留已錄製的訊號片段。按 Ctrl+C 或使用畫面上的關閉功能結束。",
                flush=True,
            )
            if not args.no_browser:
                webbrowser.open(server.origin + "/")
            server.serve_forever(poll_interval=0.2)
    except KeyboardInterrupt:
        pass
    except OSError as exc:
        print(f"本機服務無法啟動 ({exc.errno})，請確認連接埠或改用 --port 0。", file=sys.stderr)
        return 1
    except RuntimeError as exc:
        print(
            str(exc) if args.source == "demo" or engine.feed is None else "行情服務無法啟動",
            file=sys.stderr,
        )
        return 1
    except Exception:
        print("工作台初始化失敗，請檢查執行環境及行情權限。", file=sys.stderr)
        return 1
    finally:
        try:
            engine.close()
        except Exception:
            print("無法確認已完成登出，請核對 SDK 連線。", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
