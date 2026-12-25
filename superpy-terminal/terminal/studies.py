"""Bounded chart recipes shared by the editor, MCP and versioned panel library."""

import re
import unicodedata

INPUTS = ("open", "high", "low", "close", "volume")
WINDOWS = ("sma", "ema", "rma", "stdev", "highest", "lowest", "rsi", "change")
BINARY = ("add", "sub", "mul", "div", "min", "max")
COLORS = ("blue", "gold", "violet", "teal", "red", "green")
INTERVALS = (1, 5, 15, 30, 60)
MAX_SERIES, MAX_PLOTS, MAX_PANES = 20, 6, 2
IDENT = r"^[a-zA-Z][a-zA-Z0-9_]{0,23}$"

BOLLINGER = {
    "interval": 1,
    "series": [
        dict(id="mid", op="sma", input="close", period=20),
        dict(id="sd", op="stdev", input="close", period=20),
        dict(id="width", op="mul", input="sd", other=2),
        dict(id="upper", op="add", input="mid", other="width"),
        dict(id="lower", op="sub", input="mid", other="width"),
    ],
    "overlays": [
        dict(mark="band", value="upper", base="lower", color="blue", label="BB 20, 2"),
        dict(mark="line", value="mid", color="gold", label="中軌"),
    ],
    "panes": [],
}
RSI = {
    "interval": 1,
    "series": [dict(id="strength", op="rsi", input="close", period=14)],
    "overlays": [],
    "panes": [
        dict(title="RSI 14", bounds=[0, 100], levels=[30, 70],
             plots=[dict(mark="line", value="strength", color="violet", label="RSI")]),
    ],
}
DEFAULT_CHART = dict(BOLLINGER, series=BOLLINGER["series"] + RSI["series"], panes=RSI["panes"])
DEFAULT_HEATMAP = {"groupBy": "sector", "sizeBy": "count"}


def templates(fmt):
    def panel(title, source, kind, spec):
        return dict(format=fmt, title=title, source=source, blocks=[dict(type=kind, **spec)])

    return {
        "studies": panel("布林通道與 RSI", "symbol", "chart", DEFAULT_CHART),
        "bollinger": panel("布林通道", "symbol", "chart", BOLLINGER),
        "rsi": panel("RSI 相對強弱", "symbol", "chart", RSI),
        "lineBreak": panel("新三價線", "symbol", "threeLineBreak", {}),
        "momentum": panel("雙均線動能", "symbol", "chart", dict(
            interval=1,
            series=[
                dict(id="fast", op="ema", input="close", period=12),
                dict(id="slow", op="ema", input="close", period=26),
                dict(id="dif", op="sub", input="fast", other="slow"),
                dict(id="signal", op="ema", input="dif", period=9),
                dict(id="hist", op="sub", input="dif", other="signal"),
            ],
            overlays=[dict(mark="line", value="fast", color="blue", label="EMA 12"),
                      dict(mark="line", value="slow", color="gold", label="EMA 26")],
            panes=[dict(title="MACD", bounds=[], levels=[0], plots=[
                dict(mark="histogram", value="hist", color="teal", label="柱差"),
                dict(mark="line", value="dif", color="blue", label="DIF"),
                dict(mark="line", value="signal", color="gold", label="訊號線")])],
        )),
        "sectors": panel("自選股產業漲跌", "watchlist", "heatmap", DEFAULT_HEATMAP),
        "rangeMomentum": panel("高低價差比與動能", "symbol", "chart", dict(
            interval=1,
            series=[
                dict(id="range", op="sub", input="high", other="low"),
                dict(id="ratio", op="div", input="range", other="close"),
                dict(id="spread", op="mul", input="ratio", other=100),
                dict(id="smooth", op="ema", input="spread", period=7),
                dict(id="force", op="sub", input="spread", other="smooth"),
            ],
            overlays=[],
            panes=[
                dict(title="價差 / 收盤 %", bounds=[], levels=[], plots=[
                    dict(mark="line", value="spread", color="blue", label="價差 / 收盤"),
                    dict(mark="line", value="smooth", color="gold", label="EMA 7")]),
                dict(title="偏離", bounds=[], levels=[0], plots=[
                    dict(mark="histogram", value="force", color="teal", label="價差")]),
            ],
        )),
    }


def _require(ok, message):
    if not ok:
        raise ValueError(message)


def _label(value):
    return (type(value) is str and 1 <= len(value.strip()) <= 24 and len(value) <= 24
            and all(ch not in "<>" and not unicodedata.category(ch).startswith("C") for ch in value))


def _numeric(v):
    return type(v) in (int, float) and -1_000_000 <= v <= 1_000_000


def validate(block):
    if block["type"] == "heatmap":
        _require(block["groupBy"] in ("sector", "symbol") and block["sizeBy"] in ("count", "volume"),
                 "熱力圖可按產業或個股分組，面積依檔數或累計量")
        return
    _require(type(block["interval"]) is int and block["interval"] in INTERVALS, "請指定有效的分 K 週期")
    series = block["series"]
    _require(type(series) is list and len(series) <= MAX_SERIES, "每張圖表限 20 個計算步驟")
    names = set(INPUTS)
    for i, item in enumerate(series, 1):
        _require(type(item) is dict and type(item.get("id")) is str and re.fullmatch(IDENT, item["id"])
                 and item["id"] not in names, f"第 {i} 個序列代號無效或重複")
        op = item.get("op")
        _require(type(item.get("input")) is str and item["input"] in names, f"第 {i} 步只能引用行情或前面已定義的序列")
        if op in WINDOWS:
            _require(set(item) == {"id", "op", "input", "period"} and type(item["period"]) is int
                     and 1 <= item["period"] <= 250, f"第 {i} 步請指定 1 至 250 的整數期數")
        elif op in BINARY:
            other = item.get("other")
            _require(set(item) == {"id", "op", "input", "other"} and
                     (_numeric(other) or type(other) is str and other in names),
                     f"第 {i} 步的 other 必須為有效序列或數值")
            _require(op != "div" or other != 0, f"第 {i} 步不可指定零為除數")
        else:
            _require(op == "abs" and set(item) == {"id", "op", "input"}, f"第 {i} 步運算或欄位不支援")
        names.add(item["id"])

    def plots(items, overlay):
        _require(type(items) is list and (overlay or items) and len(items) <= MAX_PLOTS, "每區可放 1 至 6 個圖層")
        for p in items:
            _require(type(p) is dict and _label(p.get("label")) and p.get("color") in COLORS,
                     "圖層需指定短名稱與支援的顏色")
            keys = {"mark", "value", "color", "label"}
            if p.get("mark") == "band":
                keys.add("base")
                _require(type(p.get("base")) is str and p["base"] in names, "色帶需指定另一條有效序列")
            else:
                _require(p.get("mark") == "line" or (not overlay and p.get("mark") == "histogram"),
                         "主圖支援線或色帶，副圖另支援柱狀圖")
            _require(set(p) == keys and type(p.get("value")) is str and p["value"] in names, "繪圖欄位或序列無效")

    plots(block["overlays"], True)
    panes = block["panes"]
    _require(type(panes) is list and len(panes) <= MAX_PANES, "一張 K 線最多兩個同步副圖")
    for p in panes:
        _require(type(p) is dict and set(p) == {"title", "bounds", "levels", "plots"}
                 and _label(p["title"]), "副圖欄位或名稱無效")
        bounds, levels = p["bounds"], p["levels"]
        _require(type(bounds) is list and (not bounds or len(bounds) == 2 and all(map(_numeric, bounds))
                 and bounds[0] < bounds[1]), "副圖刻度請留空或指定遞增的上下界")
        _require(type(levels) is list and len(levels) <= 4 and all(_numeric(x) and
                 (not bounds or bounds[0] <= x <= bounds[1]) for x in levels), "副圖最多四條刻度內的參考線")
        plots(p["plots"], False)
    _require(bool(block["overlays"] or panes), "技術指標請至少指定一個疊圖或副圖")
