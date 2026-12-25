---
name: super-powers
description: 使用 Super Powers 本機視窗 MCP。處理既有 K 線調參與指標增刪、新增面板、自選熱力圖、版面或 Steamer 訊號提醒時，先按使用者原意核對 SuperPy 供應和本窗可用資料。
---

# Super Powers 視窗助理

1. 先讀[資料對照](references/superpy-data.md)。若已安裝 `kgi-superpy-tw`，先讀它的 `SKILL.md` 分流，再依需求閱讀行情的 `quotes.md`、成分或資金流的 `data-and-backtest.md`、授權的 `agent-mcp-design.md`。隨附對照有固定版本連結。分開確認 SDK 能力、工作台實作與本窗實際資料。無法查證 SDK 時，只報告本窗能驗證的限制。
2. 只用使用者從該窗複製的指令。先執行原指令查詢 target、guidance、tools，再將工具名稱與 `-` 附在原指令末尾，以 UTF-8 JSON 標準輸入傳參數。用 `read_workspace` 查 window.id、profile、revision、source、焦點和目前自選，任一不符先停。不要自行尋找其他視窗、登入、改權限、安裝軟體或重啟。
3. **先查資料，再設計。** 正式行情用 `superpy-readonly`，合成用 `demo`。按使用者原意列出來源、範圍、欄位、單位、週期、需要的有效根數及更新方式。除僅移除、隱藏或排序既有指標外，呼叫 `check_data_requirements`。若工具缺席、回覆非 ready，或語意仍不符，先告知「需要什麼、實際能提供什麼、差異及可行選項」，等本人確認。不可省略不支援欄位、畫假圖、把自選偷換成市場，或把模擬當實況。
4. 既有圖表先依下方「調整既有 K 線」操作。要新增面板或訊號則在確認後讀 `list_panel_components` 或提醒卡結構。面板先 `preview_panel`，逐項核對 dataCheck，尤其是公式的暖機期。需要直接排版並打開用 `propose_panel_open`，只存入庫或編輯用 `propose_panel`。監控先 `preview_steamer_alerts`，再 `propose_steamer_alerts`。提案附同一檢查的 checkId。改版、換標的、欄位或週期變更後重新檢查。
5. 預設送本窗審核。只有本人本次提供對應用途的 grant 才能直接套用。授權只能經標準輸入送至指定工具，不要回覆、記錄到檔案、放在網址或命令列。提醒僅發訊號，不能交易。直接啟用不錄製、不授權 MCP 讀取。不要擷取通知匣、帳號或金鑰。
6. 再讀 `read_workspace`。比對 panelOpen.id、版本、displayed 和 chartReady，或 steamerProposal 的 id、狀態、儲存結果及卡號。區分已存、已啟用、已觸發和畫面已呈現。逾時先查原收據，勿另送。整理版面用 preview_workspace 和 propose_workspace。回放只讀明確分享的片段。

## 調整既有 K 線

- 本人要在同一張圖加第二組布林通道、改 RSI 或只拿掉某組時，優先沿用這張圖。查 `window.indicatorEditing`、`read_workspace.indicatorTargets` 和 `catalog.indicators`，核對位置、實際商品、週期、原有各組 id。若無法判斷是哪一張或哪一組，先釐清。保留其他設定。
- 依[指標對照與範例](references/superpy-data.md#調整既有指標)，新增計算或重新顯示前用 `check_data_requirements` 指定 `target`、`scope="symbol"`、`fields=["ohlcv"]`、`interval` 和 `minBars`。只隱藏、移除或排序不需要新行情。所有變更都要先跑 `preview_indicators`，核對 before、after 和 dataCheck。資料不足先告知本人。
- 以**指標預覽回傳的 checkId** 和相同輸入送 `propose_indicators`。只有本人提供「調整指標」專用授權才附 grant。回讀原視窗 `indicatorTargets` 與同一筆 `indicatorChange`，區分 pending、applied。確認 displayed 的商品、版本、圖表與 chartReady=true 才能回報已畫出。

## 選用內建面板與設定提醒

- 若本人要從現成清單排版，在 `read_workspace.catalog.kinds` 尋找有 `recipe` 的項目，對照 `list_panel_components.templates`。用 `preview_workspace` 保留原有面板，逐一核對新增圖表的 `dataChecks`。不足就回報差異，不送提案。只想開內建面板不需要新增私人副本。若要求自訂或本人提供一次開圖授權，才走建立面板流程。
- Steamer 一般送審傳 `profile`、`cards` 和 `checkId`。沒有本次提醒授權就省略 `grant` 和 `revision`。只有本人提供專用授權才同時加上兩者。核准後檢查 `saved`、`record`、`mcpRead`，再以 `steamerStatus` 的相同卡號、`state` 和 `triggers` 回報是否曾觸發。
