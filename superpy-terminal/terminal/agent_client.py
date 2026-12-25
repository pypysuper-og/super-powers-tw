"""Standalone local MCP client for an Agent with shell access. No application imports."""

import http.client
import json
import struct
import sys
from contextlib import closing, suppress
from multiprocessing.shared_memory import SharedMemory
from pathlib import Path

PROTOCOL = "2025-11-25"
LINK = struct.Struct("!H32s")
MAX_INPUT = 32768


def _overview(send, inventory, server):
    """Read the one eligible target. Do not guess when an older endpoint is ambiguous."""
    names = {t["name"] for t in inventory["tools"]}
    result = {"server": server}
    if not {"list_workspaces", "read_workspace"} <= names:
        return dict(result, notice="缺少工作區工具，請核對是否為目標視窗的本機 MCP。")

    def read(method, args, request_id):
        reply = send("tools/call", {"name": method, "arguments": args}, request_id)
        if reply.get("isError"):
            raise ConnectionError
        return json.loads(reply["content"][0]["text"])

    rows = read("list_workspaces", {}, 3)["workspaces"]
    if len(rows) != 1:
        return dict(result, notice="無法確認唯一目標，請在指定視窗按 AI MCP 重新複製。")
    profile = rows[0]["profile"]
    state = read("read_workspace", {"profile": profile}, 4)
    if state["profile"] != profile:
        raise ConnectionError
    window = state.get("window") or {}
    skill = Path(__file__).resolve().parents[1] / "skills" / "super-powers"
    result["guidance"] = {
        "skill": str(skill / "SKILL.md"), "reference": str(skill / "references" / "superpy-data.md"),
        "superpySkill": "kgi-superpy-tw",
        "beforeDesign": "先讀 skill、reference 和可用的 kgi-superpy-tw 對應章節，再依原需求跑 check_data_requirements。正式行情來源填 superpy-readonly。"
                        "缺資料先說明來源、範圍、欄位和替代差異，勿先產生介面。不能單憑本窗限制推論 SDK 不提供。",
    }
    if "preview_indicators" in names:
        result["guidance"]["indicators"] = ("調整現有 K 線請讀 read_workspace.indicatorTargets 與 catalog.indicators，"
                                            "以 target 和各組 id 在原圖操作。用 preview_indicators 檢查有效根數，"
                                            "再以相同 edits 和預覽的 checkId 送 propose_indicators。")
    result["target"] = dict(profile=profile, revision=state["revision"], source=state["source"],
                            symbol=state["current"]["symbol"], watchlist=state["current"]["watchlist"],
                            window=window)
    if window.get("contract") != 1 or not window.get("panelOpen") or "propose_panel_open" not in names:
        result["notice"] = (
            "此視窗未提供建立並開啟。先用 list_panel_components 確認元件，保留原視窗可沿用分步提案。"
            "更新需重啟程式，會中斷行情及監控。先儲存版面、行情與部位快照並記下提醒，待本人決定何時切換。"
        )
    return result


def request(name, tool=None, arguments=None, *, timeout=5, probe=False, overview=False):
    """Negotiate a fresh MCP session on the existing service; never retry a tool call."""
    with closing(SharedMemory(name, track=False)) as link:
        port, secret = LINK.unpack_from(link.buf)
    if not port:
        raise ConnectionError
    headers = {
        "Accept": "application/json, text/event-stream",
        "Content-Type": "application/json",
        "Authorization": "Bearer " + secret.hex(),
    }

    def send(method, params, request_id=None):
        msg = dict(jsonrpc="2.0", method=method, params=params)
        if request_id is not None:
            msg["id"] = request_id
        data = json.dumps(msg, ensure_ascii=False, separators=(",", ":")).encode()
        if len(data) > MAX_INPUT:
            raise ValueError("輸入過長")
        with closing(http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)) as conn:
            conn.request("POST", "/mcp", data, headers)
            with conn.getresponse() as response:
                if request_id is None and response.status == 202:
                    return
                if response.status != 200:
                    raise ConnectionError
                reply = json.loads(response.read())
                if reply.get("id") != request_id or "result" not in reply:
                    raise ConnectionError
                if method == "initialize":
                    session = response.getheader("Mcp-Session-Id")
                    if not session or reply["result"].get("protocolVersion") != PROTOCOL:
                        raise ConnectionError
                    headers["Mcp-Session-Id"] = session
                    headers["MCP-Protocol-Version"] = PROTOCOL
                return reply["result"]

    initialized = send("initialize", dict(
        protocolVersion=PROTOCOL, capabilities={},
        clientInfo=dict(name="super-powers-probe" if probe else "super-powers-local", version="1")
    ), 1)
    try:
        send("notifications/initialized", {})
        if tool is None:
            inventory = send("tools/list", {}, 2)
            if overview and not probe:
                return {**_overview(send, inventory, initialized.get("serverInfo")), **inventory}
            return inventory
        return send("tools/call", {"name": tool, "arguments": arguments}, 2)
    finally:
        # A cleanup failure must not mask a proposal that already succeeded.
        with suppress(OSError, http.client.HTTPException):
            with closing(http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)) as conn:
                conn.request("DELETE", "/mcp", headers=headers)
                conn.getresponse().close()


def main():
    argv = sys.argv[1:]
    if not 1 <= len(argv) <= 3:
        raise ValueError("請使用工作台提供的本機工具指令")
    if len(argv) == 1:
        return {
            "usage": "在原指令後加工具名稱。無參數時直接執行，有參數時再加 - 並從標準輸入傳 UTF-8 JSON 物件。",
            **request(argv[0], overview=True),
        }
    raw = argv[2] if len(argv) == 3 else "{}"
    if raw == "-":
        data = sys.stdin.buffer.read(MAX_INPUT + 1)
        if len(data) > MAX_INPUT:
            raise ValueError("輸入過長")
        raw = data.decode("utf-8-sig")
    args = json.loads(raw)
    if not isinstance(args, dict):
        raise ValueError("參數須為 JSON 物件")
    result = request(argv[0], argv[1], args)
    text = result["content"][0]["text"]
    if result["isError"]:
        raise ValueError(text)
    return json.loads(text)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        print(json.dumps(main(), ensure_ascii=False))
    except (ValueError, RecursionError) as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False))
        sys.exit(1)
    except (OSError, http.client.HTTPException):
        print(json.dumps({"error": "無法確認結果。請回到原視窗按 AI，先檢查有無待審提案，再複製提示詞。"},
                         ensure_ascii=False))
        sys.exit(1)
