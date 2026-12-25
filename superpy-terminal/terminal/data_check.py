"""Data contracts for display recipes and signal-only alerts. Never return quote values."""

from .studies import INPUTS, INTERVALS

GUIDE = (
    "製作面板及提醒前先讀隨附 skills/super-powers/SKILL.md 與 references/superpy-data.md，"
    "已安裝 kgi-superpy-tw 時先讀其 SKILL.md，再按行情、產業資料或授權需求對照 quotes、data-and-backtest 或 agent-mcp-design。"
    "先查 read_workspace，再用 check_data_requirements 如實申報使用者需要的來源、範圍、欄位、週期和筆數。"
    "非 ready 或缺工具時先說明缺口、可行替代和差異，等本人確認，不可先做介面、擅換樣本或把模擬當實況。"
    "通過後再 preview，提案時帶 checkId。檢查結果不授予任何操作權限。"
)
FIELDS = {
    "ohlcv": "本交易日有量的分 K（開高低收為元，量沿用來源）",
    "tick": "本次串流成交，非回補或快照",
    "reference": "行情參考價，漲跌幅的分母",
    "total": "當日累計量，不是單量或成交額",
    "book": "五檔報價",
    "sector": "商品分類，非官方產業成分、指數或資金流",
}


def warmup(block):
    """Minimum observations to reach each plotted output, including chained windows."""
    widths = dict.fromkeys(INPUTS, 1)
    for step in block["series"]:
        n = widths[step["input"]]
        if "period" in step:
            n += step["period"] - (0 if step["op"] in ("rsi", "change") else 1)
        elif isinstance(step.get("other"), str):
            n = max(n, widths[step["other"]])
        widths[step["id"]] = n
    plots = [*block["overlays"], *(p for pane in block["panes"] for p in pane["plots"])]
    return max((widths[p[k]] for p in plots for k in ("value", "base") if k in p), default=1)


def panel_needs(spec):
    needs = set()
    interval = count = 1
    for block in spec["blocks"]:
        kind = block["type"]
        if kind in ("chart", "threeLineBreak"):
            needs.add("ohlcv")
            if kind == "chart":
                interval, count = block["interval"], max(count, warmup(block))
            else:
                count = max(count, 2)
        elif kind in ("ladder", "bookShare"):
            needs.add("book")
        else:
            needs.add("tick")
            if kind in ("breadth", "rank", "heatmap") or set(block.get("fields", ())) & {"changePct", "ref"}:
                needs.add("reference")
            if kind == "heatmap" and block["groupBy"] == "sector":
                needs.add("sector")
            if block.get("sizeBy") == "volume" or block.get("sortBy") == "total" or "total" in block.get("fields", ()):
                needs.add("total")
    return dict(scope=spec["source"], fields=sorted(needs), interval=interval, minBars=count)


def alert_needs(cards):
    fields = {"tick"}
    if any(c["card"] == "TW-C03" for c in cards):
        fields.add("reference")
    if any(c["card"] == "TW-C02" for c in cards):
        fields.add("total")
    return dict(scope="alerts", symbols=sorted({c["symbol"] for c in cards}), fields=sorted(fields))


def _bar_count(bars, quote, series, step):
    # Match history.chartSeries: same day only, observed stream owns overlapping minutes.
    back = ()
    if series and (not quote.get("day") or quote["day"] == series["today"]):
        back = series["days"].get(series["today"], ())
    gaps = list(quote.get("chartGaps", ())) if bars else []
    if back and bars and back[-1][0] + 1 < bars[0][0]:
        gaps.append((back[-1][0] + 1, bars[0][0]))
    by_minute = {b[0]: b[5] for b in back}
    by_minute.update({b[0]: b[5] for b in bars})
    after = max((end for _, end in gaps), default=540)
    return len({(m - 540) // step for m, volume in by_minute.items()
                if volume and 540 <= m <= 810 and 540 + ((m - 540) // step) * step >= after})


def observe(engine, symbols, fields, interval):
    """Read a published frame once. No subscription, SDK calls, account or side effects."""
    frame = engine.frame
    rows = []
    for code in symbols:
        q = frame.data["quotes"].get(code, {}) if frame else {}
        connected = bool(frame and not frame.data.get("issue"))
        tick = connected and bool(q.get("price") and not q.get("tickProblem"))
        found = dict(tick=tick, reference=tick and bool(q.get("ref")), total=tick and bool(q.get("total")),
                     book=connected and bool(q) and not q.get("bookProblem"),
                     sector=engine.symbols.get(code, ("", ""))[1].strip() not in ("", "未分類"))
        row = dict(symbol=code, missing=[f for f in fields if f in found and not found[f]],
                   streamingTrade=tick)
        if "ohlcv" in fields:
            series = engine.history.cache.get(code) if engine.history else None
            bars = frame.details.get(code, {}).get("bars", ()) if frame else ()
            row.update(bars=_bar_count(bars, q, series, interval),
                       day=q.get("day") or (series and series.get("today")),
                       historyRestricted=bool(series and series.get("restricted")))
        rows.append(row)
    return rows


def inspect(state, request, observer):
    scope, fields = request.get("scope"), request.get("fields")
    step, minimum = request.get("interval", 1), request.get("minBars", 1)
    if (type(scope) is not str or type(request.get("source")) is not str or
            type(fields) is not list or not 1 <= len(fields) <= 20 or
            not all(type(f) is str and 0 < len(f) <= 64 for f in fields) or len(fields) != len(set(fields)) or
            type(step) is not int or type(minimum) is not int or minimum < 1):
        raise ValueError("請列出來源、資料範圍、所需欄位及有效的週期與根數。")
    current = state["current"]
    watch = current["watchlist"]
    codes = [current["symbol"]] if scope == "symbol" else watch
    if scope == "alerts":
        codes = request.get("symbols", [])
        if (type(codes) is not list or not codes or not all(type(c) is str and c in watch for c in codes) or
                len(set(codes)) != len(codes)):
            raise ValueError("監控請逐一指定本窗自選中的商品，代碼不可重複。")
    elif "symbols" in request:
        raise ValueError("只有 alerts 可指定商品。其他範圍依本窗焦點或目前自選。")
    result = dict(source=state["source"], revision=state["revision"], scope=scope,
                  supportedFields=FIELDS, intervals=INTERVALS, status="unsupported")
    reasons = []
    if request["source"] != state["source"]:
        reasons.append("要求的來源與本窗不同，模擬行情無法驗證 SuperPy 實際供應或權限。")
    if scope not in ("symbol", "watchlist", "alerts"):
        reasons.append("本窗只支援焦點商品、目前自選或自選中的監控商品，不能以自選代替全市場。")
    unknown = [f for f in fields if f not in FIELDS]
    if unknown:
        reasons.append("本窗未接入指定欄位。市值、全市場成分、法人或產業資金流不可用成交量或等權報酬代替。")
    if step not in INTERVALS or ("ohlcv" not in fields and (step != 1 or minimum != 1)):
        reasons.append("只有 ohlcv 可用本交易日的 1、5、15、30、60 分 K，不提供日線或跨日指標。")
    elif minimum > 270 // step + 1:
        reasons.append("本交易日無法累積要求的分 K 根數。")
    if scope == "alerts" and set(fields) - {"tick", "reference", "total"}:
        reasons.append("目前 Steamer 只監控串流成交、漲跌幅和累計量，分 K、五檔或衍生指標無法直接觸發。")
    if reasons:
        return dict(result, reasons=reasons, unsupportedFields=unknown)
    if not observer or not codes:
        return dict(result, status="waiting", reasons=["本窗尚無可核對的商品或資料來源。"])
    rows = observer(codes, fields, step)
    for row in rows:
        if "ohlcv" in fields and row["bars"] < minimum:
            row["missing"].append("ohlcv")
    good = sum(not row["missing"] for row in rows)
    if good != len(codes):
        reasons.append("部分商品缺欄位或尚未累積足夠有效分 K。請說明缺少的項目，待資料就緒再檢查。")
    return dict(result, status="ready" if good == len(codes) else "partial" if good else "waiting",
                rows=rows, covered=good, requested=len(codes), reasons=reasons,
                interval=step, minBars=minimum, fields=fields,
                note="只核對本窗目前資料。分 K 含未收線，空分鐘不計，缺口後重算。顯示仍需查回 chartReady。"
                     "產業僅指自選分類與等權漲跌幅，面積可用檔數或累計量。")
