"""Local display and alert proposals, historical replays. No approval or trading interface."""

import argparse
import json
import sqlite3
import sys

from . import __version__, library, replay
from .accounts import ENTRY_SOURCES
from .steamer import KINDS as CARDS, MAX_RULES, RECORDABLE
from . import data_check, indicators, studies
from .links import GROUPS
from .workspace import KINDS, MAX_PANELS, TEMPLATES, VIEWS, Store

VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")
MAX_INPUT = 32768
PROFILE = {"type": "string", "maxLength": 64}
SYMBOL = {"type": "string", "pattern": "^[0-9]{4}[0-9A-Z]{0,2}$"}
PANEL_ID = {"type": "string", "pattern": "^" + library.ID_PATTERN + "$"}
VERSION = {"type": "integer", "minimum": 1, "maximum": library.VERSION_LIMIT}


def _object(properties, required=()):
    return dict(
        type="object", properties=properties, required=list(required), additionalProperties=False
    )


PANEL = _object(
    {
        "kind": {"type": "string", "enum": [*KINDS, "custom"]},
        "panelId": PANEL_ID,
        "version": VERSION,
        "width": {"type": "integer", "minimum": 3, "maximum": 12},
        "height": {"type": "integer", "minimum": 1, "maximum": 4},
        "symbol": SYMBOL,
        "start": {
            "type": "string",
            "description": "僅 relative 三股相對強弱，起點 HH:mm（09:00–13:30）",
        },
        "group": {
            "type": "string",
            "enum": list(GROUPS),
            "description": "單股面板可跨窗跟隨群組，與 symbol 擇一",
        },
    },
    ["kind"],
)
CHANGES = _object(
    {
        "template": {"type": "string", "enum": list(TEMPLATES)},
        "panels": {"type": "array", "items": PANEL, "minItems": 1, "maxItems": MAX_PANELS},
        "symbol": SYMBOL,
        "view": {"type": "string", "enum": list(VIEWS)},
        "sparks": {"type": "boolean", "description": "自選迷你走勢"},
        "target": {
            "type": "string",
            "enum": ["", *GROUPS],
            "description": "工作區點選自選股送往哪一組，空字串表示本窗",
        },
        "watchlist": {"type": "array", "items": SYMBOL, "uniqueItems": True},
    }
)
CHANGES["minProperties"] = 1
CHANGES["description"] = "只填要改的欄位。自選與面板是完整的有序清單。template 與 panels 擇一。"
ARGS = {"profile": PROFILE, "revision": {"type": "integer", "minimum": 0}, "changes": CHANGES}


def _tool(name, description, props, read_only=True, required=None):
    return dict(
        name=name,
        description=description,
        inputSchema=_object(props, props if required is None else required),
        annotations={"readOnlyHint": read_only, "destructiveHint": False, "openWorldHint": False},
    )


def _block(key, **fields):
    return _object({"type": {"type": "string", "enum": [key]}, **fields}, ["type", *fields])


def _study_schema():
    name = {"type": "string", "pattern": studies.IDENT}
    label = {"type": "string", "minLength": 1, "maxLength": 24}
    number = {"type": "number", "minimum": -1000000, "maximum": 1000000}

    def record(**props):
        return _object(props, props)

    def array(item, limit, minimum=0):
        return dict(type="array", items=item, maxItems=limit, minItems=minimum)

    def plots(overlay):
        common = dict(value=name, color={"enum": list(studies.COLORS)}, label=label)
        return array({"anyOf": [
            record(mark={"enum": ["line"] if overlay else ["line", "histogram"]}, **common),
            record(mark={"enum": ["band"]}, base=name, **common),
        ]}, studies.MAX_PLOTS, 0 if overlay else 1)

    calc = {"anyOf": [
        record(id=name, op={"enum": list(studies.WINDOWS)}, input=name,
               period=dict(type="integer", minimum=1, maximum=250)),
        record(id=name, op={"enum": list(studies.BINARY)}, input=name, other={"anyOf": [name, number]}),
        record(id=name, op={"enum": ["abs"]}, input=name),
    ]}
    pane = record(title=label, bounds=array(number, 2), levels=array(number, 4), plots=plots(False))
    return _block("chart", interval={"enum": list(studies.INTERVALS)}, series=array(calc, studies.MAX_SERIES),
                  overlays=plots(True), panes=array(pane, studies.MAX_PANES))


DEFINITION = _object(
    {
        "format": {"type": "string", "enum": [library.FORMAT]},
        "title": {"type": "string", "minLength": 1, "maxLength": 28},
        "source": {"type": "string", "enum": ["symbol", "watchlist"]},
        "blocks": {
            "type": "array",
            "minItems": 1,
            "maxItems": max(map(len, library.BLOCKS.values())),
            "items": {
                "anyOf": [
                    _block(
                        "metrics",
                        fields={
                            "type": "array",
                            "items": {"type": "string", "enum": list(library.FIELDS)},
                            "minItems": 1,
                            "maxItems": 6,
                            "uniqueItems": True,
                        },
                    ),
                    _block("bookShare"),
                    _block("ladder", levels={"type": "integer", "minimum": 1, "maximum": 5}),
                    _block("trend"),
                    _block("threeLineBreak"),
                    _study_schema(),
                    _block("heatmap", groupBy={"enum": ["sector", "symbol"]}, sizeBy={"enum": ["count", "volume"]}),
                    _block("trades", limit={"type": "integer", "minimum": 1, "maximum": 12}),
                    _block("breadth"),
                    _block(
                        "rank",
                        sortBy={"type": "string", "enum": ["changePct", "total"]},
                        limit={"type": "integer", "minimum": 1, "maximum": 20},
                    ),
                ]
            },
        },
    },
    ["format", "title", "source", "blocks"],
)
CHECK_ID = {"type": "string", "pattern": "^[0-9a-f]{24}$",
            "description": "本窗 check_data_requirements 通過時取得，限同版同需求，5 分鐘內有效。"}
PANEL_ARGS = {"definition": DEFINITION, "panelId": PANEL_ID, "baseVersion": VERSION, "checkId": CHECK_ID}
REPLAY_ID = {"type": "string", "pattern": "^" + replay.ID + "$"}
OFFSET = {
    "type": "integer",
    "minimum": -80,
    "maximum": 80,
    "description": "0 為觸發成交，負數為觸發前事件。可用範圍見 coverage。",
}
TOOLS = [
    _tool(
        "list_steamer_signals",
        "依最新錄製排序，只含使用者允許 MCP 讀取的片段。先核對來源、日期和商品。coverage.status 為 recording 時仍在收錄，請稍後重讀同一 replayId。可用 nextBefore 分頁。",
        {
            "source": {"type": "string", "enum": list(ENTRY_SOURCES)},
            "symbol": SYMBOL,
            "day": {"type": "string", "pattern": "^[0-9]{8}$"},
            "card": {"type": "string", "enum": list(RECORDABLE)},
            "limit": {"type": "integer", "minimum": 1, "maximum": 50},
            "before": {"type": "integer", "minimum": 1},
        },
        required=[],
    ),
    _tool(
        "replay_steamer_signal",
        "依引擎接收順序逐筆回放成交與五檔。預設從片段開頭開始，接續傳入 nextOffset。不改變工作台。",
        {
            "replayId": REPLAY_ID,
            "offset": OFFSET,
            "limit": {"type": "integer", "minimum": 1, "maximum": 40},
        },
        required=["replayId"],
    ),
    _tool(
        "analyze_steamer_signal",
        "解釋卡片觸發與前一筆狀態、重算當次判斷並統計後續成交。先檢查 coverage 及 verification。",
        {"replayId": REPLAY_ID},
    ),
    _tool(
        "cue_steamer_replay",
        "使用者要求在畫面上回放時，將片段定位提示送到指定工作區。本人點選才開啟，十分鐘後失效。",
        {
            "profile": PROFILE,
            "replayId": REPLAY_ID,
            "offset": OFFSET,
            "speed": {"type": "number", "enum": [0.5, 1, 2, 4]},
        },
        read_only=False,
        required=["profile", "replayId"],
    ),
    _tool("list_workspaces", "列出這台電腦曾開啟的工作區。核對來源與股票後選擇 profile。", {}),
    _tool(
        "read_workspace",
        "讀取版面、自選、版本、已啟用的商品、面板規格、範本與待審提案。"
        "調整既有 K 線請看 indicatorTargets 和 catalog.indicators，使用 preview_indicators / propose_indicators。",
        {"profile": PROFILE},
    ),
    _tool(
        "preview_workspace",
        "比較套用前後的版面，不儲存。新增內建圖表先按原需求查 check_data_requirements，核對回覆的 dataChecks。"
        "自訂面板需 kind=custom、panelId 和已核准的 version。",
        ARGS,
    ),
    _tool(
        "propose_workspace",
        "只在使用者要求時送出一份展示提案，需由使用者在工作台確認。不能登入、改訂閱、設定策略或交易。",
        ARGS,
        False,
    ),
    _tool(
        "list_panel_components",
        "設計面板前讀取元件、資料欄位、來源限制與範例。無需取得帳號或即時行情。",
        {},
    ),
    _tool("list_panels", "列出已核准的個人面板、最新版、封存狀態及是否有待審提案。", {}),
    _tool("read_panel", "讀取本機面板的指定版本。", {"panelId": PANEL_ID, "version": VERSION}),
    _tool(
        "preview_panel",
        "先 check_data_requirements。檢查規格與資料需求，不寫入。編輯另傳 panelId 和 baseVersion。",
        PANEL_ARGS,
        required=["definition"],
    ),
    _tool(
        "propose_panel",
        "使用者要求時送出面板規格，等待本人在工作台預覽和核准。傳入與 preview_panel 相同的欄位。無核准權限。",
        PANEL_ARGS,
        False,
        ["definition"],
    ),
]


CHART_TARGET = {
    "type": "string", "pattern": r"^(desk|panel:[1-9][0-9]?)$",
    "description": "照抄 read_workspace.indicatorTargets 的鍵。desk 是交易台，panel:1 是版面第一張（從 1 起算）。",
}
INDICATOR_FIELDS = {
    "id": {"type": "string", "pattern": studies.IDENT},
    "kind": {"type": "string", "enum": list(indicators.OPTIONS)},
    "period": {"type": "integer", "minimum": 1, "maximum": 250},
    "multiplier": {"type": "number", "minimum": 0.1, "maximum": 10, "multipleOf": 0.1},
    "color": {"type": "string", "enum": list(studies.COLORS)},
    "visible": {"type": "boolean"},
    **{k: {"type": "integer", "minimum": 1, "maximum": 250} for k in ("fast", "slow", "signal")},
    "low": {"type": "integer", "minimum": 0, "maximum": 99},
    "high": {"type": "integer", "minimum": 1, "maximum": 100},
}
PANEL["properties"]["indicators"] = {
    "type": "array", "maxItems": indicators.MAX_ITEMS,
    "description": "重排時照抄該圖原有設定。需調參請用 preview_indicators 及 propose_indicators。",
    "items": _object({**INDICATOR_FIELDS, "kind": {"enum": [*indicators.OPTIONS, "original"]}}, ["id", "kind"]),
}
INDICATOR_ARGS = {
    "profile": PROFILE, "revision": {"type": "integer", "minimum": 0}, "target": CHART_TARGET,
    "source": {"type": "string", "description": "按需求填寫，如正式 superpy-readonly 或合成 demo"},
    "edits": {"type": "array", "minItems": 1, "maxItems": 16,
              "items": _object({**INDICATOR_FIELDS,
                                "op": {"enum": ["add", "update", "remove", "move"]},
                                "before": INDICATOR_FIELDS["id"]}, ["op", "id"])},
}
INDICATOR_TOOLS = [
    _tool("preview_indicators",
          "在既有 K 線上預覽成批指標變更，不儲存。先讀 read_workspace.indicatorTargets 和 catalog.indicators，"
          "檢查本窗資料。add 給唯一 id、kind、參數，可疊同類多組。update 只列 id 和要改的欄位，"
          "visible=false 隱藏。remove 只給 id，move 用 before 指定另一組 id。限 6 組疊圖和 2 格副圖，成交量另計。"
          "必須檢查 dataCheck 和 before、after。若非 ready，先說明資料缺口，不送提案。", INDICATOR_ARGS),
    _tool("propose_indicators",
          "調整本窗一張 K 線的指標。照抄 preview_indicators 的輸入與該預覽的 checkId。"
          "預設送審，只有本人此次專用指標授權才加 grant，不可替用開圖或提醒授權。"
          "回讀 read_workspace.indicatorChange.displayed.chartReady 及 indicatorTargets 核對。"
          "授權值僅用標準輸入，勿記錄或放命令列。",
          {**INDICATOR_ARGS, "checkId": {"type": "string", "pattern": "^[0-9a-f]{24}$",
                                         "description": "必須來自本次 preview_indicators"},
           "grant": {"type": "string"}}, False, [*INDICATOR_ARGS, "checkId"]),
]

DATA_CHECK = _tool(
    "check_data_requirements",
    "製作前核對使用者指定的來源、範圍、欄位和現有樣本。正式用 superpy-readonly，合成用 demo。不能自行縮小需求。"
    "scope 用 symbol、watchlist、alerts 或實際要求（如 market）。alerts 另給 symbols。"
    "fields 用 ohlcv、tick、reference、total、sector、book，其他需求照填如 marketCap。"
    "分 K 填 interval（分鐘）與 minBars。非 ready 停止並說明，禁止替代。無行情值、無交易。",
    {"profile": PROFILE, "revision": {"type": "integer", "minimum": 0}, "source": {"type": "string"},
     "scope": {"type": "string"}, "fields": {"type": "array", "items": {"type": "string"}, "minItems": 1,
     "maxItems": 20, "uniqueItems": True}, "interval": {"type": "integer"}, "minBars": {"type": "integer", "minimum": 1},
     "symbols": {"type": "array", "items": SYMBOL, "uniqueItems": True}, "target": CHART_TARGET},
    required=["profile", "revision", "source", "scope", "fields"],
)

OPEN_PANEL = _tool(
    "propose_panel_open",
    "在本視窗建立並開啟一張純顯示面板。先查 read_workspace，check_data_requirements，再 preview_panel。"
    "使用本窗核對通過的 checkId。"
    "預設只送本窗預覽。只有使用者這次提供的一次授權可傳 grant。"
    "回讀 panelOpen.displayed 核對實際呈現，逾時勿換版本重送。",
    {"profile": PROFILE, "revision": {"type": "integer", "minimum": 0}, "definition": DEFINITION, "checkId": CHECK_ID,
     "grant": {"type": "string", "description": "僅限本次提示詞的授權，請勿保存或回覆"}},
    False, ["profile", "revision", "definition"],
)


ALERT_NUMBER = {"type": "string", "maxLength": 14, "description": "十進位字串，最多四位小數"}
ALERT_ARGS = {"profile": PROFILE, "cards": {
    "type": "array", "minItems": 1, "maxItems": MAX_RULES, "uniqueItems": True,
    "items": _object({
        "symbol": SYMBOL, "card": {"type": "string", "enum": list(CARDS)},
        "direction": {"type": "string", "enum": ["gte", "lte"]},
        "threshold": ALERT_NUMBER, "activation": ALERT_NUMBER,
        "cooldown": {"type": "integer", "minimum": 1, "maximum": 86400},
    }, ["symbol", "card", "direction", "threshold"]),
}}
ALERT_TOOLS = [
    _tool("preview_steamer_alerts", "先 check_data_requirements 再檢查本窗自選股的訊號卡，不啟用。"
          "TW-C23 到價可重複提醒，須填 cooldown 秒數，不可錄製。TW-C01 到價（元）、TW-C02 累計量（整數）、"
          "TW-C03 漲跌幅（%）用 gte 或 lte。TW-C06 金額回落及 TW-C07 百分比回落須 activation（啟動價）及 lte。",
          ALERT_ARGS),
    _tool("propose_steamer_alerts", "送出已預覽的監控提案及 checkId。預設由本人在原視窗決定啟用、錄製和 MCP 讀取。"
          "一般送審只需 profile、cards、checkId。可附 revision 核對版面，未帶 grant 永遠不會直接啟用。"
          "本人這次授權直接儲存並啟用才傳 grant，須同時附 revision。僅通知，不含錄製、分享或交易。"
          "用 read_workspace 查 steamerProposal.saved、ids 及 steamerStatus 的狀態與觸發次數。"
          "重送沿用收據。只有本人明確要求再次建立相同提醒時，才傳上次 accepted 的 id 作 repeatAfter。",
          {**ALERT_ARGS, "repeatAfter": {"type": "string", "pattern": "^[0-9a-f]{24}$"}, "checkId": CHECK_ID,
           "grant": {"type": "string", "description": "只接受本人此次的監控授權，沒有時請省略此欄"},
           "revision": {"type": "integer", "minimum": 0, "description": "版本核對，直接啟用必填，與 checkId 對應"}},
          False, ["profile", "cards"]),
]


def _tools(profile, alerts, panels):
    if profile is None:
        return TOOLS
    return TOOLS + ([DATA_CHECK, OPEN_PANEL, *INDICATOR_TOOLS] if panels else []) + (ALERT_TOOLS if alerts else [])


def call(store, name, args, *, profile=None, alerts=None, panels=None):
    available = _tools(profile, alerts, panels)
    tool = next((t for t in available if t["name"] == name), None)
    if (
        not tool
        or type(args) is not dict
        or not (
            set(tool["inputSchema"]["required"]) <= set(args) <= set(tool["inputSchema"]["properties"])
        )
    ):
        raise ValueError("不支援的展示工具或參數")
    if profile is not None and args.get("profile", profile) != profile:
        raise ValueError("請使用這個視窗的工作區")
    if name == "check_data_requirements":
        return panels.check_data(args, alerts=alerts is not None)
    if name in ("preview_indicators", "propose_indicators"):
        return panels.change_indicators(args, preview=name == "preview_indicators")
    if name == "propose_panel_open":
        return panels.propose(args)
    if name in ("preview_steamer_alerts", "propose_steamer_alerts"):
        watch = store.read(profile)["current"]["watchlist"]
        if "repeatAfter" in args and type(args["repeatAfter"]) is not str:
            raise ValueError("再次提案須指定上次已啟用的提案識別碼")
        if name == "preview_steamer_alerts":
            preview = alerts.prepare(args["cards"], watch, preview=True)
            preview["requirements"] = data_check.alert_needs(preview["cards"])
            if panels:
                state = store.read(profile)
                preview["dataCheck"] = data_check.inspect(
                    state, dict(preview["requirements"], source=state["source"]), panels.observer)
            return preview
        if "grant" in args and "revision" not in args:
            raise ValueError("直接啟用需同時提供本窗版本及一次授權。請核對 revision。")
        if panels:
            return panels.propose_alerts(alerts, args)
        if "grant" in args or "checkId" in args or "revision" in args:
            raise ValueError("本窗未提供資料與版本核對或直接啟用")
        return alerts.prepare(args["cards"], watch, preview=False, repeat_after=args.get("repeatAfter"))
    if name == "list_steamer_signals":
        return replay.Archive(store.path).listing(args)
    if name in ("replay_steamer_signal", "analyze_steamer_signal", "cue_steamer_replay"):
        clip = replay.Archive(store.path).read(args["replayId"])
        if name == "analyze_steamer_signal":
            return replay.analyze(clip)
        if "offset" in args and type(args["offset"]) is not int:
            raise ValueError("回放位置需為整數")
        if name == "replay_steamer_signal":
            return replay.page(clip, args.get("offset"), args.get("limit", 20))
        offset, speed = args.get("offset", 0), args.get("speed", 1)
        replay.page(clip, offset, 1)
        if type(speed) not in (int, float) or speed not in (0.5, 1, 2, 4):
            raise ValueError("請選擇可用的回放速度")
        return store.cue(args["profile"], clip["signal"], offset, speed)
    if name == "list_panel_components":
        return dict(library.components(), dataRequirements=data_check.FIELDS, guidance=data_check.GUIDE)
    if name == "list_panels":
        return store.library.list()
    if name == "read_panel":
        return store.library.read(args["panelId"], args["version"])
    if name in ("preview_panel", "propose_panel"):
        if type(args["definition"]) is not dict:
            raise ValueError("definition 請傳入 JSON 物件")
        preview = name == "preview_panel"
        spec = library.validate_definition(args["definition"])
        advanced = any(b["type"] in ("chart", "heatmap") for b in spec["blocks"])
        check = None
        if panels and (panels.observer or preview or advanced or "checkId" in args):
            check = panels.prepare_panel(spec, args.get("checkId"), preview)
        elif not preview and advanced:
            raise ValueError("請從目標視窗的 AI MCP 先檢查資料，離線工具無法確認本窗行情。")
        plan = store.library.propose({k: v for k, v in args.items() if k != "checkId"}, preview=preview)
        if check:
            plan["dataCheck"] = check
        return plan
    if name == "list_workspaces":
        rows = store.profiles()
        if profile is not None:
            rows = [row for row in rows if row["profile"] == profile]
        return {"workspaces": rows}
    if name == "read_workspace":
        result = store.read(args["profile"], with_catalog=True)
        if panels is not None and profile is not None:
            result["window"] = panels.capabilities(alerts is not None)
            result["panelOpen"] = panels.receipt(result["revision"])
            result["indicatorTargets"] = panels.indicator_targets(result)
            result["indicatorChange"] = panels.indicator_receipt(result)
        if alerts is not None and profile is not None:
            result["steamerProposal"] = alerts.read()
            receipt = result["steamerProposal"]
            if receipt and receipt.get("ids") and panels and panels.alert_status:
                result["steamerStatus"] = panels.alert_status(receipt["ids"])
        return result
    layout = args["profile"], args["revision"], args["changes"]
    preview = name == "preview_workspace"
    changes = args["changes"]
    if type(changes) is dict:
        if "deskIndicators" in changes or "deskInterval" in changes:
            raise ValueError("調整既有 K 線請使用 preview_indicators 和 propose_indicators")
        if type(changes.get("panels")) is list:
            # A layout proposal may move existing settings, never introduce unchecked indicators.
            previous = None
            for p in changes["panels"]:
                if type(p) is not dict or "indicators" not in p:
                    continue
                if previous is None:
                    previous = list(store.read(args["profile"])["current"]["panels"])
                strip = lambda tile: {k: v for k, v in tile.items() if k not in ("width", "height")}
                match = next((tile for tile in previous if strip(p) == strip(tile)), None)
                if not match:
                    raise ValueError("請先沿用原圖設定，再用 preview_indicators 和 propose_indicators 調整")
                previous.remove(match)
    if panels and panels.observer and type(args["changes"]) is dict and "panels" in args["changes"]:
        draft = store.propose(*layout, preview=True)
        checks = panels.check_layout(draft)
        if preview:
            return dict(draft, dataChecks=checks) if checks else draft
        for check in checks:
            if check["status"] != "ready":
                raise ValueError(KINDS[check["kind"]]["name"] + "　" + " ".join(check["reasons"]))
    return store.propose(*layout, preview=preview)


def _error(code, message):
    return {"error": {"code": code, "message": message}}


class DisplayMCP:
    def __init__(self, store, *, profile=None, alerts=None, panels=None):
        self.store = store
        self.profile = profile
        self.alerts = alerts if profile is not None else None
        self.panels = panels if profile is not None else None
        self.version = None
        self.ready = False

    def handle(self, msg):
        if type(msg) is not dict or msg.get("jsonrpc") != "2.0" or type(msg.get("method")) is not str:
            return {"jsonrpc": "2.0", "id": None, **_error(-32600, "Invalid Request")}
        method = msg["method"]
        if "id" not in msg:
            if method == "notifications/initialized" and self.version:
                self.ready = True
            return None
        if type(msg["id"]) not in (int, str):
            return {"jsonrpc": "2.0", "id": None, **_error(-32600, "Invalid id")}
        params = msg.get("params", {})
        root = {"jsonrpc": "2.0", "id": msg["id"]}
        if type(params) is not dict:
            return {**root, **_error(-32602, "Invalid params")}
        if method == "initialize" and not self.version:
            ver = params.get("protocolVersion")
            self.version = ver if ver in VERSIONS else VERSIONS[0]
            result = {
                "protocolVersion": self.version,
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": "superpy-terminal-display", "version": __version__},
                "instructions": data_check.GUIDE,
            }
        elif method == "ping":
            result = {}
        elif not self.ready:
            return {**root, **_error(-32002, "Initialize first")}
        elif method == "tools/list":
            result = {"tools": [
                dict(tool, description="列出這個視窗的工作區、來源、商品及版本。")
                if self.profile is not None and tool["name"] == "list_workspaces" else tool
                for tool in _tools(self.profile, self.alerts, self.panels)
            ]}
        elif method == "tools/call":
            try:
                output = call(
                    self.store, params.get("name"), params.get("arguments", {}),
                    profile=self.profile, alerts=self.alerts, panels=self.panels
                )
                value = json.dumps(output, ensure_ascii=False, separators=(",", ":"))
                failed = False
            except (ValueError, RuntimeError, sqlite3.Error) as exc:
                value = "無法存取工作區" if isinstance(exc, sqlite3.Error) else str(exc)
                failed = True
            result = {"content": [{"type": "text", "text": value}], "isError": failed}
        else:
            return {**root, **_error(-32601, "Method not found")}
        return {**root, "result": result}


def _emit(obj):
    if obj is not None:
        sys.stdout.buffer.write(
            json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode() + b"\n"
        )
        sys.stdout.buffer.flush()


def stdio(store):
    server = DisplayMCP(store)
    while line := sys.stdin.buffer.readline(MAX_INPUT + 1):
        try:
            if len(line) > MAX_INPUT:
                while line and not line.endswith(b"\n"):
                    line = sys.stdin.buffer.readline(MAX_INPUT + 1)
                raise ValueError
            reply = server.handle(library.strict_json(line.decode("utf-8")))
        except (ValueError, RecursionError):
            reply = {"jsonrpc": "2.0", "id": None, **_error(-32700, "Parse error")}
        _emit(reply)


def main():
    parser = argparse.ArgumentParser(description="Super Powers 版面、自選與 MCP 歷史訊號回放。")
    commands = parser.add_subparsers(dest="cmd", required=True)
    commands.add_parser("stdio", help="啟動 MCP stdio")
    commands.add_parser("list")
    commands.add_parser("components")
    commands.add_parser("panels")
    for action in ("read-panel", "preview-panel", "propose-panel"):
        commands.add_parser(action, help="從標準輸入讀取與 MCP 工具相同的 UTF-8 JSON 參數")
    for action in ("read", "preview", "propose"):
        sub = commands.add_parser(action)
        sub.add_argument("profile")
        if action != "read":
            sub.add_argument("revision", type=int)
            sub.add_argument("changes", nargs="?", default="-", help="JSON 物件，省略時讀 UTF-8 stdin")
    args = parser.parse_args()
    try:
        store = Store()
        if args.cmd == "stdio":
            stdio(store)
            return 0
        data = vars(args).copy()
        cmd = data.pop("cmd")
        if cmd in ("panels", "components") or cmd.endswith("-panel"):
            action = {"panels": "list_panels", "components": "list_panel_components"}.get(
                cmd, cmd.replace("-", "_")
            )
            if cmd.endswith("-panel"):
                raw = sys.stdin.buffer.read(MAX_INPUT + 1)
                if len(raw) > MAX_INPUT:
                    raise ValueError("輸入過長")
                data = library.strict_json(raw.decode("utf-8-sig"))
            _emit(call(store, action, data))
            return 0
        if "changes" in data:
            raw = (
                data["changes"].encode()
                if data["changes"] != "-"
                else sys.stdin.buffer.read(MAX_INPUT + 1)
            )
            if len(raw) > MAX_INPUT:
                raise ValueError("輸入過長")
            data["changes"] = library.strict_json(raw.decode("utf-8-sig"))
        _emit(call(store, "list_workspaces" if cmd == "list" else cmd + "_workspace", data))
        return 0
    except (ValueError, RecursionError, sqlite3.Error, OSError) as exc:
        _emit({"error": str(exc) if isinstance(exc, ValueError) else "無法讀取輸入或工作區"})
        return 1


if __name__ == "__main__":
    sys.exit(main())
