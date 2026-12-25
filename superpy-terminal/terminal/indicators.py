"""Per-chart indicator settings. Only the server expands them into drawing recipes."""
import re

from . import studies

MAX_OVERLAYS, MAX_PANES = 6, studies.MAX_PANES
MAX_ITEMS = MAX_OVERLAYS + MAX_PANES
INTERVALS = studies.INTERVALS


def _field(label, value, low=1, high=250, step=1):
    return dict(label=label, default=value, min=low, max=high, step=step)


def _option(label, slot, color, **fields):
    return dict(label=label, slot=slot, color=color, fields=fields)


OPTIONS = {
    "bb": _option("布林通道", "overlay", "blue", period=_field("期數", 20),
                  multiplier=_field("標準差倍數", 2, 0.1, 10, 0.1)),
    "sma": _option("SMA 簡單均線", "overlay", "gold", period=_field("期數", 5)),
    "ema": _option("EMA 指數均線", "overlay", "teal", period=_field("期數", 20)),
    "rsi": _option("RSI", "pane", "violet", period=_field("期數", 14),
                   low=_field("下界", 30, 0, 99), high=_field("上界", 70, 1, 100)),
    "macd": _option("MACD", "pane", "teal", fast=_field("快線", 12), slow=_field("慢線", 26),
                    signal=_field("訊號線", 9)),
    "range": _option("高低價差比", "pane", "blue", period=_field("平滑期數", 7)),
    "deviation": _option("價差動能", "pane", "teal", period=_field("平滑期數", 7)),
}
CATALOG = dict(kinds=OPTIONS, colors=studies.COLORS, maxOverlays=MAX_OVERLAYS, maxPanes=MAX_PANES)
DESK = [dict(id="ma5", kind="sma", period=5, color="gold"),
        dict(id="ma20", kind="sma", period=20, color="blue")]
TEMPLATES = studies.templates("superpy.panel/1")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def _original(block):
    """Address non-standard plots independently without rewriting the shared library version."""
    out = {}
    for slot, plots in (("overlay", block["overlays"]), ("pane", block["panes"])):
        for i, plot in enumerate(plots):
            key = f"base_{slot}{i + 1}"
            out[key] = dict(slot=slot, label=plot.get("label") or plot.get("title"), plot=plot)
    return out


def _initial(block):
    if not block:
        return []
    if block == TEMPLATES["rangeMomentum"]["blocks"][0]:
        return [dict(id="range", kind="range"), dict(id="deviation", kind="deviation")]
    # Recognise the column dependencies rather than relying on a user-visible name.
    by_name = {step["id"]: step for step in block["series"]}
    items = []

    def matches(name, op, source, other=None):
        s = by_name.get(name, {})
        return s.get("op") == op and s.get("input") == source and s.get("other") == other

    def band(plot, mid):
        if (plot["mark"] != "band" or mid.get("mark") != "line"
                or not matches(mid["value"], "sma", "close")):
            return None
        avg = mid["value"]
        period = by_name[avg]["period"]
        width = by_name.get(plot["value"], {}).get("other")
        product = by_name.get(width, {})
        deviation, factor = product.get("input"), product.get("other")
        if (matches(plot["value"], "add", avg, width) and matches(plot["base"], "sub", avg, width)
                and product.get("op") == "mul" and matches(deviation, "stdev", "close")
                and by_name[deviation]["period"] == period and type(factor) in (int, float)
                and 0.1 <= factor <= 10 and round(factor, 1) == factor):
            return dict(kind="bb", period=period, multiplier=factor, color=plot["color"])

    def oscillator(pane):
        plots = pane["plots"]
        if (len(plots) == 1 and plots[0]["mark"] == "line" and pane["bounds"] == [0, 100]
                and len(pane["levels"]) == 2 and matches(plots[0]["value"], "rsi", "close")):
            low, high = pane["levels"]
            if type(low) is int and type(high) is int and low < high:
                return dict(kind="rsi", period=by_name[plots[0]["value"]]["period"],
                            low=low, high=high, color=plots[0]["color"])
        if (not pane["bounds"] and pane["levels"] == [0] and
                [p["mark"] for p in plots] == ["histogram", "line", "line"]):
            hist, diff, signal = (p["value"] for p in plots)
            pair = by_name.get(diff, {})
            a, b = pair.get("input"), pair.get("other")
            if (matches(hist, "sub", diff, signal) and matches(signal, "ema", diff)
                    and pair.get("op") == "sub" and matches(a, "ema", "close")
                    and matches(b, "ema", "close") and by_name[a]["period"] < by_name[b]["period"]):
                return dict(kind="macd", fast=by_name[a]["period"], slow=by_name[b]["period"],
                            signal=by_name[signal]["period"], color=plots[0]["color"])

    plots = block["overlays"]
    i = 0
    while i < len(plots):
        p = plots[i]
        item = band(p, plots[i + 1]) if i + 1 < len(plots) else None
        if not item and p["mark"] == "line":
            s = by_name.get(p["value"], {})
            if s.get("input") == "close" and s["op"] in ("ema", "sma"):
                item = dict(kind=s["op"], period=s["period"], color=p["color"])
        items.append(dict(item, id=f"overlay{i+1}") if item else dict(kind="original", id=f"base_overlay{i+1}"))
        i += 2 if item and item["kind"] == "bb" else 1
    for i, pane in enumerate(block["panes"], 1):
        item = oscillator(pane)
        items.append(dict(item, id=f"pane{i}") if item else dict(kind="original", id=f"base_pane{i}"))
    return items


def normalize(items, block=None):
    require(type(items) is list and len(items) <= MAX_ITEMS, "請提供本張圖的指標清單，限 6 組疊圖與 2 格副圖")
    originals = _original(block) if block else {}
    result, ids = [], set()
    counts = dict(overlay=0, pane=0)
    used_colors = {"overlay": set(), "pane": set()}
    for item in items:
        require(type(item) is dict, "請逐組指定指標")
        key, kind = item.get("id"), item.get("kind")
        require(type(key) is str and re.fullmatch(studies.IDENT, key) and key not in ids, "指標識別碼無效或重複")
        ids.add(key)
        require(type(kind) is str and (kind in OPTIONS or kind == "original" and key in originals),
                "找不到指定指標，請重新讀取圖表")
        original = kind == "original"
        spec = originals[key] if original else OPTIONS[kind]
        slot = spec["slot"]
        counts[slot] += 1
        fields = spec.get("fields", {})
        allowed = {"id", "kind", "visible", *fields}
        if not original:
            allowed.add("color")
        require(set(item) <= allowed, "不支援的指標參數")
        row = dict(id=key, kind=kind, visible=item.get("visible", True))
        require(type(row["visible"]) is bool, "顯示狀態需為布林值")
        if not original:
            palette = (spec["color"], *studies.COLORS)
            automatic = next((c for c in palette if c not in used_colors[slot]), spec["color"])
            row["color"] = item.get("color", automatic)
            require(row["color"] in studies.COLORS, "不支援的指標顏色")
            used_colors[slot].add(row["color"])
        for k, rule in fields.items():
            v = item.get(k, rule["default"])
            require((type(v) is int or rule["step"] < 1 and type(v) is float and round(v, 1) == v)
                    and rule["min"] <= v <= rule["max"],
                    f"{spec['label']}的{rule['label']}需介於 {rule['min']} 與 {rule['max']}，間隔 {rule['step']}")
            row[k] = v
        if kind == "rsi":
            require(row["low"] < row["high"], "RSI 下界必須低於上界")
        if kind == "macd":
            require(row["fast"] < row["slow"], "MACD 快線期數必須小於慢線")
        result.append(row)
    require(counts["overlay"] <= MAX_OVERLAYS, "每張圖最多 6 組疊圖")
    require(counts["pane"] <= MAX_PANES, "每張圖最多 2 格副圖，成交量另計")
    return result


def settings(block, *, desk=False):
    originals = _original(block) if block else {}
    return dict(defaults=normalize(DESK if desk else _initial(block), block),
                originals={k: dict(label=v["label"], slot=v["slot"]) for k, v in originals.items()})


def edited(items, changes):
    """Change individual instances by ID. An error cancels the entire batch."""
    require(type(changes) is list and 1 <= len(changes) <= 16, "一次請傳入 1 至 16 個指標操作")
    result = list(items)
    for change in changes:
        require(type(change) is dict and type(change.get("id")) is str, "請以指標識別碼指定操作")
        op, key = change.get("op"), change["id"]
        index = next((i for i, item in enumerate(result) if item["id"] == key), None)
        args = {k: v for k, v in change.items() if k not in ("id", "op")}
        if op == "add":
            require(index is None and args.get("kind") != "original", "不能重複使用指標識別碼或新增未知公式")
            result.append(dict(args, id=key))
        else:
            require(index is not None, "找不到指定的指標，請先核對目前清單")
            if op == "remove" and not args:
                result.pop(index)
            elif op == "update" and args and "kind" not in args:
                result[index] = {**result[index], **args}
            elif op == "move" and set(args) == {"before"}:
                target = args["before"]
                require(target != key and any(x["id"] == target for x in result), "請指定要移到哪一組指標之前")
                item = result.pop(index)
                result.insert(next(i for i, x in enumerate(result) if x["id"] == target), item)
            else:
                raise ValueError("指標操作或參數不符")
    return result


def compile_chart(items, interval, block=None):
    """Build from trusted templates only. Raw custom series and plots keep their own namespace."""
    originals = _original(block) if block else {}
    live = [i for i in items if i["visible"]]
    series = list(block["series"]) if any(i["kind"] == "original" for i in live) else []
    prefix = "i"
    while any(x["id"].startswith(prefix) for x in series):
        prefix += "_"
    overlays, panes = [], []
    for i, row in enumerate(live):
        kind = row["kind"]
        if kind == "original":
            source = originals[row["id"]]
            (overlays if source["slot"] == "overlay" else panes).append(source["plot"])
            continue
        color, n = row["color"], row.get("period")
        stem = f"{prefix}{i}_"

        def steps(template, **values):
            ids = {s["id"]: stem + s["id"] for s in template["series"]}
            for s in template["series"]:
                step = {k: ids.get(v, v) if k in ("id", "input", "other") else v for k, v in s.items()}
                step.update(values.get(s["id"], {}))
                series.append(step)
            return ids

        def line(value, label, tint=color):
            return dict(mark="line", value=value, label=label, color=tint)

        if kind in ("sma", "ema"):
            series.append(dict(id=stem+"ma", op=kind, input="close", period=n))
            overlays.append(line(stem+"ma", f"{kind.upper()} {n}"))
        elif kind == "bb":
            k = row["multiplier"]
            names = steps(studies.BOLLINGER, mid=dict(period=n), sd=dict(period=n), width=dict(other=k))
            overlays.extend([dict(mark="band", value=names["upper"], base=names["lower"],
                                  label=f"BB {n}, {k:g}", color=color),
                             dict(line(names["mid"], f"中軌 {n}"), companion=True)])
        elif kind == "rsi":
            names = steps(studies.RSI, strength=dict(period=n))
            panes.append(dict(title=f"RSI {n}", levels=[row["low"], row["high"]], bounds=[0, 100],
                              plots=[line(names["strength"], "RSI")]))
        elif kind == "macd":
            fast, slow, signal = row["fast"], row["slow"], row["signal"]
            names = steps(TEMPLATES["momentum"]["blocks"][0], fast=dict(period=fast),
                          slow=dict(period=slow), signal=dict(period=signal))
            secondary = [c for c in studies.COLORS if c != color]
            panes.append(dict(title=f"MACD {fast}, {slow}, {signal}", bounds=[], levels=[0], plots=[
                dict(mark="histogram", value=names["hist"], color=color, label="柱差"),
                line(names["dif"], "DIF", secondary[0]), line(names["signal"], "訊號線", secondary[1])]))
        else:
            names = steps(TEMPLATES["rangeMomentum"]["blocks"][0], smooth=dict(period=n))
            plots = ([line(names["spread"], "價差 / 收盤"),
                      line(names["smooth"], f"EMA {n}", "gold" if color != "gold" else "blue")]
                     if kind == "range" else
                     [dict(mark="histogram", value=names["force"], color=color, label="價差")])
            panes.append(dict(title="價差 / 收盤 %" if kind == "range" else f"偏離 {n}", bounds=[],
                              levels=[] if kind == "range" else [0], plots=plots))
    return dict(type="chart", interval=interval, series=series, overlays=overlays, panes=panes)
