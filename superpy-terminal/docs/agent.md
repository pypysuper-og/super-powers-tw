# 連接 Super Powers 的 MCP，調整指標、製作面板與設定盤中提醒

在要調整的視窗按 **AI MCP**（窄視窗顯示 **AI**），看到「MCP 已就緒」後選擇一個範例，改成自己的需求，按 **複製提示詞**。貼給同一台電腦上能執行本機工具的 Agent 即可。工作台會準備好連線，不必自己開伺服器，也不需要在這裡填模型金鑰。

第一次連接可展開「查看完整提示詞」，按 **複製本窗指令**。在同機執行這行指令會列出工具，並讀回唯一目標 `target`。請核對視窗編號與短碼、行情來源、焦點和完整自選順序。短碼只供辨識，不能用來連線。若 Agent 只看到 `fixture_only` 示範連接器，請讓它改用本窗指令。不要靠同名工具、最近使用時間或股票代號猜視窗。

「整理版面」讀取目前設定。「調整指標」、「製作面板」和「監控提醒」會要求 Agent 先核對 SuperPy 及本窗的資料。載入標準卡後可設定單次或重複提醒。「解讀訊號」只使用已允許 MCP 讀取的錄製片段。若要問某一筆，在「盤中時光機」按「複製 AI 提問」，工作台也會自動準備連線。

![AI MCP 顯示本窗、行情來源和連線狀態。選「調整指標」後可選擇單次授權，預設不勾選。](evidence/ai-prompt.png)

### 已就緒代表什麼

- **MCP 已就緒** 表示本機服務已完成初始化並列出工具。這次自我檢查不列入 Agent 活動。純雲端聊天視窗無法直接連入。
- **Agent 已連入** 表示本窗仍有已初始化、最近 45 秒內有活動的用戶端工作階段。內附指令會在每次執行後結束連線，因此通常顯示 **Agent 上次使用**。滑鼠停在狀態上可看最後成功讀取工作區的時間。無活動紀錄時顯示 **尚無 Agent 連入**。這些資訊不代表某個特定 AI 的身分。
- 展開「查看完整提示詞」可看見你的需求、工作區識別碼、這台電腦的程式路徑和本窗連線代號。只貼給你信任的 Agent。工作台不會自行傳送資料。若 Agent 使用外部模型，請先確認它如何處理提示詞和工具回傳的內容。
- 同一個桌面工作階段共用一個本機服務。工作區的讀取、預覽和提案限於複製提示詞的視窗。面板庫與已授權的本機錄製仍是共用資源。MCP 不提供帳號、即時串流、下單或核准工具。
- 保持原視窗開啟即可關掉 AI 對話框。關閉原工作台視窗後，該連線代號失效。最後一個使用此連線服務的視窗關閉時，服務也會結束。瀏覽器版的生命週期跟著本機服務，關分頁後服務仍會執行。
- 看到「MCP 未就緒」可按「重試」。若 Agent 中途失去連線，先回原視窗看有沒有待審提案，避免重複送出。若無法自動寫入剪貼簿，工作台會選取完整提示詞供複製。

### 視窗版本與切換

在 `read_workspace` 查看 `window.id`、`window.slot`、`window.version` 與 `window.contract`。請同時核對實際工具清單、`window.dataCheck`、`window.panelOpen`、`window.threeLineBreak`、`window.chartRecipes`、`window.indicatorEditing`、`window.heatmap`、`window.steamerAlerts`、`window.directAlerts` 和 `window.separateReplayConsent`。軟體版本相同的兩個視窗也可能載入不同時期的程式。獨立 stdio 不提供本窗的一次授權。

若舊視窗沒有 `window` 或 `propose_panel_open`，保留原連線，查詢 `list_panel_components`。若缺少 `check_data_requirements`，先告知無法核對本窗實際涵蓋範圍，待本人決定。缺少調整指標、三價線或監控工具時，請明確告知使用者，不要自行換到另一個來源或重啟。

更新檔案或重新整理頁面不會替換既有後端。必須切換時，先儲存版面或整組視窗，視需要另存行情與部位快照，記下正在監控的卡片。退出最後一個桌面視窗會登出並中斷行情，模擬帳本與執行中的卡片不會自動恢復。等本人選擇合適時機重開，再由新視窗重新複製、核對來源和版面。快照只供查閱。

## 先看能否取得需要的資料

執行本窗指令後，`guidance.skill` 指向[隨附的 Super Powers skill](../skills/super-powers/SKILL.md)，`guidance.reference` 指向[SuperPy 資料對照](../skills/super-powers/references/superpy-data.md)。內含 `kgi-superpy-tw` 的行情、歷史資料、產業查詢及 MCP 操作說明。無須安裝新的全域 skill。

1. 先問清楚本人需要的商品範圍、來源、欄位、更新頻率、單位和有效樣本數。使用 `read_workspace` 核對目標。若要正式資料，必須檢查 `superpy-readonly`，不可用 `demo` 通過後聲稱正式行情已驗證。
2. **先呼叫 `check_data_requirements`，再設計規格**。單純移除、隱藏或排序既有指標沒有新增行情需求，可直接做指標預覽。例如在合成行情上要做布林通道和 RSI，帶入本窗實際的 `profile`、`revision`，另填 `source: "demo"`、`scope: "symbol"`、`fields: ["ohlcv"]`、`interval: 1`、`minBars: 20`。工具只檢查已載入的資料，不登入、不訂閱、不回傳實際行情值。
3. `ready` 才繼續。若回覆 `partial`、`waiting`、`unsupported` 或缺工具，先說明所缺資料、能做的版本及差異，等本人決定。例「目前只取到你自選的 20 檔，沒有全市場成分及市值。能做的是自選股等權漲跌圖，不能代表整個產業。」不可先做出空面板或自行替換條件。
4. 檢查 `preview_panel.dataCheck` 或 `preview_steamer_alerts.requirements`，需要更多分 K 或其他欄位時重新核對。把 `checkId` 加在提案參數最外層，勿放進 `definition` 或 `cards`。本窗的面板提案、重複提醒及直接啟用監控均會驗證本窗、版本、範圍、欄位和現況。檢查有效 5 分鐘，本身不授予操作權。

## 選擇工作

- **修改一張既有 K 線**　使用[調整指標](#在同一張-k-線調整指標)。期數、倍數、顏色和顯示狀態都可以逐組設定。
- **建立並開啟**　用 `preview_panel` 驗證後送 `propose_panel_open`，預設由本人確認一次。也可在複製提示詞時選擇一次授權，詳見[三價線範例](#製作並開啟新三價線)。
- **只存入面板庫**　先取 `list_panel_components`，以 `preview_panel` 驗證，再送 `propose_panel`。使用者按「確認加入我的面板」後，所有視窗可選用，版面維持原狀。
- **調整某個視窗的版面與自選**。取 `list_workspaces` 和 `read_workspace`，只提需要修改的欄位。先 `preview_workspace`，再 `propose_workspace`。需要引用新面板時，等本人核准入庫後，再由 `list_panels` 取得 `panelId` 與 `version`。
- **更新已有面板**。查清楚最新版本，先 `read_panel`。以相同的 `panelId` 和相符的 `baseVersion` 提案。核准後會新增版本。先前的工作區及具名版面繼續使用原本版本。
- **設定提醒**　核對資料和條件後，預設送回原窗確認。本人也可以單獨授權一次，讓 Agent 儲存並啟用一批純訊號提醒。詳見[設定 Steamer 監控提醒](#設定-steamer-監控提醒)。
- **分析歷史訊號**。從「盤中時光機」的「複製 AI 提問」取得片段識別碼，或從 `list_steamer_signals` 選擇。可先閱讀[回放操作](#回放與分析-steamer-訊號)。

也可以把下面的需求貼到「製作面板」的提問欄。

> 請用 Super Powers 的展示工具，先列出可用元件。做一張「盤口強弱與成交」，從上到下顯示成交價、漲跌幅和累計量、五檔委買占比、前三檔買賣價量。先驗證規格，再送一份面板提案給我預覽。保留我目前的自選和版面。

在工作台按 **AI**，可切換台積電、鴻海及資料正常、缺五檔或串流中斷等情境。預覽只使用本機合成資料。核准後到「工作區 → 面板庫 → 我的面板」選用。面板設定可以切換版本、分別固定不同股票。也可直接在「建立面板」貼入 `definition` 內的物件，免設模型或 MCP。

## 在工作台核對變更

1. 開啟[桌面版](../Start-Desktop.cmd)，選「離線模擬」。按右上方 **AI**，展開「查看完整提示詞」可核對目標工作區識別碼。收到版面提案時，差異畫面會顯示工作區與版本。
2. 讓具備下列工具的 Agent 先讀取，再預覽。例如可以這樣要求它。

   > 以我指定的離線工作區為準。自選只保留 2454、2330、2317，依此排序。左邊放台積電分 K，右邊放聯發科分時走勢。先告訴我有哪些項目會被取代，我確認後再送提案。

3. 收到提案，點 **AI** 比對左側目前設定與右側預計結果。只有按「套用提案」才生效，也可以「捨棄提案」。工作區工具列與工作台設定可復原上一次展示變更。具名版面的儲存、刪除另行處理。
4. 工作台通常每 1.6 秒檢查一次展示設定。若剛才手動更動過，舊提案會失效。沒有提示時先核對識別碼、版本及 `pending`，不要反覆送出。

![工作台的 AI 提案審核畫面，兩側為套用前後的焦點、自選與面板](evidence/agent-proposal.png)

## 進階設定

工作台啟動的服務使用 [MCP Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports#streamable-http)，只監聽 `127.0.0.1` 的動態連接埠。提示詞內的本機用戶端透過 [Python 共用記憶體](https://docs.python.org/3.13/library/multiprocessing.shared_memory.html)取得該視窗的連線憑證，並完成 MCP 初始化與工具呼叫。連線憑證不會放進提示詞，也不會沿用交易工作台的權杖。選擇「授權並複製」時，複製的文字另含一次性的新增面板授權碼。這個用戶端不會改寫 Agent 的設定。

### 讓 Agent 自行管理 stdio

如果用戶端已能自行啟動 MCP，仍可沿用下列設定。這條路徑由用戶端管理程序，可在工作台尚未開啟時使用，也能列出同一份資料庫裡的其他工作區。只想複製提示詞時，跳過本節即可。

使用支援 MCP stdio 的本機用戶端。以含有 `terminal` 的 `superpy-terminal` 資料夾為工作目錄，在 Windows 以 `py -3.13 -B -m terminal.agent stdio` 啟動。下方是支援 `cwd` 的用戶端設定範例，將路徑換成實際的專案位置。其他用戶端可以在啟動設定中另指定同一個工作目錄。只有工具服務時不會啟動行情或桌面程式。

```json
{
  "mcpServers": {
    "superpy-terminal-display": {
      "command": "py",
      "args": ["-3.13", "-B", "-m", "terminal.agent", "stdio"],
      "cwd": "D:\\Projects\\superpy-terminal"
    }
  }
}
```

若電腦沒有 `py`，請先開啟桌面版完成環境準備。將 `command` 換成工作台使用的 `python.exe` 完整路徑，移除 `args` 的第一項 `-3.13`，其餘參數從 `-B` 開始。JSON 內的反斜線要寫成 `\\`。

- 沿用專案環境時，使用 `.venv\Scripts\python.exe`。
- 自動準備的專用環境位於 `.runtime\setup\tools`。專案路徑較長時，請到 `%LOCALAPPDATA%\SuperPowers` 下對應的專案資料夾，找到 `v-` 開頭的環境內的 `Scripts\python.exe`。

### 工具與命令列對照

使用工作台複製的提示詞時，`list_workspaces` 只列出本窗，其他工作區的識別碼會被拒絕。「視窗專用」工具須使用該窗連線。建立並開啟面板可獨立使用，兩個監控提案工具另需載入 Steamer 標準卡。請以目標視窗的工具清單為準。

| MCP 工具 | 命令列 | 效果 |
| --- | --- | --- |
| `list_workspaces` | `list` | 列出本機曾建立的工作區，含識別碼、來源、已啟用的商品及順序、版本。 |
| `read_workspace` | `read PROFILE` | 讀取 `current`、`pending`、已存版面、可否復原，以及 `catalog` 中的面板、範本、限制與商品。 |
| `check_data_requirements` | 視窗專用 | 比對原需求與本窗來源、商品、分 K 有效根數及欄位覆蓋。只在條件符合時提供 `checkId`。 |
| `preview_indicators` | 視窗專用 | 核對目標圖、前後差異、所需資料和有效根數。通過後回傳這次編輯專用的 `checkId`。 |
| `propose_indicators` | 視窗專用 | 送回本窗審核。提供一次指標授權可直接套用到該圖。 |
| `preview_workspace` | `preview PROFILE REVISION` | 回傳 `before` 和 `after`，不儲存變更。 |
| `propose_workspace` | `propose PROFILE REVISION` | 建立一份待審提案，附提案識別碼。工作台畫面負責核准。 |
| `list_panel_components` | `components` | 讀取可用資料來源、區塊種類、欄位、限制與範例。 |
| `list_panels` | `panels` | 列出已核准面板的識別碼、最新版本、封存狀態及全庫有無待審提案。 |
| `read_panel` | `read-panel` | 傳入 `panelId` 與整數 `version`，取得該版定義。 |
| `preview_panel` | `preview-panel` | 回傳正規化規格、版本與摘要值，不建立待審面板。 |
| `propose_panel` | `propose-panel` | 送出規格到共用面板庫，等待本人確認入庫或更新。版面不變。 |
| `propose_panel_open` | 視窗專用 | 在原視窗預覽新增面板，經本人確認或事先授權一次後，入庫並開啟。用 `read_workspace` 的 `panelOpen` 核對結果。 |
| `preview_steamer_alerts` | 視窗專用 | 檢查本窗自選股、標準卡與門檻，不建立監控。 |
| `propose_steamer_alerts` | 視窗專用 | 送一批提醒到原窗確認。另有本次監控授權時可直接儲存並啟用，不錄製、不分享。 |
| `list_steamer_signals` | 僅 MCP | 依錄製順序列出已允許 MCP 讀取的片段，可篩選來源、交易日、股票與卡片。 |
| `replay_steamer_signal` | 僅 MCP | 分頁讀取逐筆、五檔及卡片狀態。 |
| `analyze_steamer_signal` | 僅 MCP | 說明觸發條件，重算觸發當次判斷，彙整後續成交。 |
| `cue_steamer_replay` | 僅 MCP | 在指定工作區提示回放位置，使用者開啟後才會顯示。 |

工作區清單、面板清單與元件工具傳入 `{}`。讀取工作區時傳入 `{"profile":"…"}`，工作區預覽與提案則傳入 `profile`、整數 `revision` 及 `changes` 物件。MCP 結果在 `content[0].text`，成功時為 JSON 文字，失敗時檢查 `isError`。程式在標準輸入逐行接收 UTF-8 JSON-RPC 訊息。請讓用戶端做初始化協商，別在標準輸出插入啟動訊息。

## 設定 Steamer 監控提醒

工作台的 **Steamer** 頁籤用來設定盤中提醒。一張條件卡監控一檔股票的一項條件，例如股價到 100 元後開始追蹤，從高點回落 2 元就提醒。符合條件時只發通知，不會下單。

送回原視窗確認時，以 `profile`、`cards` 和 `checkId` 為主。可附上相同版本的 `revision` 核對版面是否變更。單有版面版本不授權啟用。只有本人提供本次提醒授權，才能加上 `grant`，此時也必須帶 `revision`。無效或過期的授權會被拒絕。

在合成行情中，先確認自選有 2330 和 2317。用 `check_data_requirements` 檢查 `scope: "alerts"`、`symbols: ["2330","2317"]` 和 `fields: ["tick"]`，再把下列物件交給 `preview_steamer_alerts`。請換成工作台實際回報的 `profile`。以下數字只用於測試。

```json
{
  "profile": "請換成本窗識別碼",
  "cards": [
    {"symbol":"2330","card":"TW-C01","direction":"gte","threshold":"1230"},
    {"symbol":"2317","card":"TW-C06","direction":"lte","activation":"200","threshold":"1"}
  ]
}
```

1. 請核對預覽，再把同一份內容交給 `propose_steamer_alerts`。每個視窗同時只能有一份監控提案，關閉原視窗後失效。只接受當前群組的自選股。門檻使用十進位字串，`gte` 為大於等於，`lte` 為小於等於。TW-C01 採元、TW-C02 採累計整張數、TW-C03 採漲跌百分比。TW-C06／07 分別採回落金額／百分比，兩者另需啟動價 `activation` 且方向為 `lte`。
2. 回原視窗按 **AI**。核對商品、門檻和行情來源後，決定是否錄製及是否允許 MCP 讀取，再按 **啟用並查看 Steamer**。原有卡片與新增卡片合計上限為 32 張。無法啟用時，請核對自選、門檻和剩餘容量。
3. 透過 `read_workspace` 的 `steamerProposal` 核對同一份提案的 `id`。`pending` 仍待確認，`accepted` 會列出已建立的卡號、`record` 與 `mcpRead`。實際觸發請看 Steamer 清單。若顯示 `applying`、`unknown` 或連線中斷，請先核對原視窗的監控清單。原窗保留最近一批的結果，重送同一批會沿用收據。本人確實要再新增一批相同提醒時，用上次 `accepted` 的識別碼作為 `repeatAfter`，重新核准。
4. 只有啟用後的有效成交會觸發，分 K 回補和盤中快照不會觸發。不錄製也能收到提醒。只勾錄製時仍可在工作台回放，MCP 無法讀取。

### 這次直接儲存並啟用

在 **AI MCP → 監控提醒** 勾選這次授權，再按「授權並複製」。僅在 `window.directAlerts` 為真且本人此次提供授權時，將 `revision`、`grant` 和 `checkId` 一起交給 `propose_steamer_alerts`。限同窗、同版、五分鐘內使用一次。面板與監控授權不能互用，產生新授權會取代前一份。直接啟用一律不錄製、不分享、不送單。要錄製請走原窗確認流程。

- 重複提醒可指定 `{"symbol":"2330","card":"TW-C23","direction":"gte","threshold":"1200","cooldown":60}`。首次符合條件後，依成交時間間隔至少 60 秒，下一筆符合的成交才會再提醒。間隔可設 1 至 86400 秒，含這張卡的整批只存通知。
- 核對 `steamerProposal.saved` 是否已存入本機，再查 `steamerStatus` 中的卡號、狀態和 `triggers` 次數。`accepted` 只代表已啟用。若 `saved` 為假，規則已在本次執行，請勿重送。卡片執行期間不依賴 Agent 連線。
- 觸發後點提示窗，或進 **Steamer → 訊號通知匣**。可查看未讀、點開觸發價格與條件、封存與還原。封存只整理通知。若要停止重複提醒，請從監控清單移除卡片。重開程式可在「已存規則」選「套用條件」，確認後再按「儲存並啟用」。

[查看合成行情的訊號彈窗](evidence/signal-popup.png)。點通知即可切到原工作台的 Steamer 檢視明細。

![合成行情中的 Steamer 通知明細及兩張監控卡](evidence/signal-inbox.png)

## 回放與分析 Steamer 訊號

MCP 送審的提醒在合成與正式行情皆預設不錄製。從 Steamer 手動建卡時，合成行情預設勾選錄製，SuperPy 正式行情需主動勾選。兩者都要另行允許 MCP 讀取。只錄製的片段仍可在工作台回放和重算，不提供「複製 AI 提問」。先前已同意 MCP 讀取的片段維持原授權。關閉工作台後，獨立 stdio 用戶端仍可查詢已授權片段。回放工具不會啟動行情或連入券商。

> 幫我找 2330 最近一次 TW-C06 觸發的片段。列出啟動價、峰值、前次判斷價與觸發價。比較觸發前後最近各五筆成交和買賣一檔的變化，註明缺漏、取樣範圍和卡片重算結果。把回放位置送到我指定的工作區，從觸發前五筆事件開始。

1. `list_steamer_signals` 可傳 `{"source":"demo","symbol":"2330","card":"TW-C06","limit":10}`。來源可選 `demo` 或 `superpy-readonly`，交易日 `day` 為八位字串 YYYYMMDD。省略來源會查所有來源。每頁 1–50 筆，預設 20，將 `nextBefore` 傳給下次的 `before`。先核對來源和日期，以 `items` 中實際的 `replayId` 取代下例的識別碼。
2. `analyze_steamer_signal` 傳 `{"replayId":"0123456789abcdef01234567"}`。檢查 `coverage`、`verification`、`reason` 與 `signal.config`。`matched` 表示以相符版本的標準卡和該次輸入重算相符，包含回落卡用到的先前高點。`mismatch`、`unverified` 或 `unavailable` 應明列，不能據此宣稱已驗證。重算範圍限觸發時的判斷。
3. `replay_steamer_signal` 傳 `{"replayId":"0123456789abcdef01234567","offset":-5,"limit":12}`。`offset` 以觸發成交為 0，範圍為 `-coverage.before` 到 `coverage.after`。省略時從第一筆開始。每頁 1–40 個事件，預設 20。將 `nextOffset` 傳給下次的 `offset`，直到回傳 null。`kind` 區分成交和五檔，兩者都占一筆事件。計算成交次數只計 `tick` 事件，避免重複計入五檔更新所附的最近成交。
4. 使用者想在桌面定位時，核對 `list_workspaces` 裡的來源及商品，再呼叫 `cue_steamer_replay`，例如 `{"profile":"請換成工作區識別碼","replayId":"0123456789abcdef01234567","offset":-5,"speed":2}`。預設定位到觸發點，速度可選 0.5、1、2 或 4。提示只給相同行情來源、包含該商品的工作區，最新一筆取代前一筆，10 分鐘後失效。本人按「AI → 開啟回放」後才會定位，按播放才開始。切到離線模擬查看其他來源時，直接從「盤中時光機 → 歷史來源」選擇。

`steps` 按引擎接收順序排列。行情價格與 `peakCents` 單位為分，`second` 是交易日內秒數，`elapsedMs` 從片段首筆起算，五檔列為價格與數量。`cardState` 記錄尚未觀測、監控中或已觸發，含已判斷成交數與回落卡監控高點。訊號只觸發一次，之後的事件只供觀察。每段最多收錄前後各 80 個事件，觸發後最多 8 秒。遇到 `recording` 可稍後再讀同一個識別碼。`gap`、`overrun`、`unfinished`、提早關閉或 `prefixLost` 都應標示，缺失欄位不能自行補值。後續最高、最低和變化幅度只涵蓋片段中觸發後的成交。

## 組合自訂面板

下方物件可以當作 `preview_panel` 或 `propose_panel` 的 `arguments`。命令列的 `read-panel`、`preview-panel`、`propose-panel` 從 UTF-8 標準輸入接收與 MCP 相同的參數物件。

```json
{
  "definition": {
    "format": "superpy.panel/1",
    "title": "盤口強弱與成交",
    "source": "symbol",
    "blocks": [
      { "type": "metrics", "fields": ["last", "changePct", "total"] },
      { "type": "bookShare" },
      { "type": "ladder", "levels": 3 }
    ]
  }
}
```

- 新建時預覽傳 `definition`，提案時另帶 `checkId`。修改時在同層再傳 `panelId` 與整數 `baseVersion`，兩者都要有。以 `list_panels` 傳回的識別碼為準，同名面板可能有不同識別碼。請勿猜測 ID。
- 一次只選一種 `source`。每種元件限一次，`blocks` 依陣列順序由上往下排列。名稱 1–28 字，定義大小上限 8,192 位元組。全庫最多 64 張，包含封存面板，每張最多 32 版。可在工作台封存與還原，封存會保留歷史版本。
- 面板只使用已接入的資料及允許的元件、序列運算和欄位。不接受 JS、HTML、URL、任意函式或交易動作。資料中斷時不以 0 取代未知值。
- 全庫只有一份面板提案。`reviewPending` 為真時先等使用者處理，避免重送。多個視窗同時審查，第一個決定生效。舊預覽不能核准新提案。另有每個工作區各自的版面提案。

| 來源 | `type` | 參數和效果 |
| --- | --- | --- |
| `symbol` | `metrics` | `fields` 由 `last`、`changePct`、`total`、`open`、`high`、`low`、`ref`、`volume` 選 1–6 個不重複欄位。`total` 是累計量，`volume` 是最近單量。 |
| `symbol` | `bookShare` | 依五檔掛單量計算委買及委賣占比，無額外參數。 |
| `symbol` | `ladder` | `levels` 為 1–5 的整數，列出買賣價量。 |
| `symbol` | `trend` | 以分鐘收盤價繪出分時走勢，無額外參數。 |
| `symbol` | `threeLineBreak` | 新三價線，採已完成的一分 K 收盤價，最多顯示最近 48 根線體。無額外參數。 |
| `symbol` | `trades` | `limit` 為 1–12 的整數，顯示最近幾筆成交。 |
| `watchlist` | `breadth` | 計算這個視窗自選的漲、平、跌家數，略過無效報價。 |
| `watchlist` | `rank` | `sortBy` 用 `changePct` 或 `total`，由大到小排序。`limit` 為 1–20 的整數。 |
| `watchlist` | `heatmap` | `groupBy` 用 sector 或 symbol。`sizeBy` 用 count 或 volume。 |
| `symbol` | `chart` | 可調分 K 週期、序列計算、主圖疊圖與最多兩個同步副圖。 |

### 在同一張 K 線調整指標

在**交易台**的 K 線按右鍵，或按工具列的 **指標**。在**工作區**，可於分 K 圖、內建指標面板或自訂面板的 K 線上按右鍵，也可以按面板標題列的折線圖按鈕。先核對上方的圖表位置、商品與週期，再調整。

![在同一張圖調整三組布林通道、RSI 和 MACD](evidence/indicator-manager.png)

1. **疊圖**　按一次「＋ 布林通道」就多一組，可重複加入。每組各自設定期數、標準差倍數和線色。SMA、EMA 也能重複加入。每張圖最多 6 組，原有均線也算在內。
2. **副圖**　成交量固定保留。另可加 2 格，支援 RSI、MACD、價差比和價差動能，同種也可重複加入。可只開一格 RSI，也可同時比較兩個週期。工作區需要更多高度時會加高該張圖。
3. **只改其中一組**　每列都可獨立改參數、用箭頭調整順序、隱藏或移除。隱藏會保留設定並占用名額，按「顯示」即可恢復。要騰出位置請按該列垃圾桶。「清除全部」只保留 K 線與量。「還原預設」回到這張圖原來的設定。
4. **儲存**　按「套用至本圖」才會生效，按「取消」保留原狀。設定跟著本窗的這一張圖，換股與重新整理後仍在。同一個面板加入多次，每份設定各自獨立。原本使用其他自訂公式的圖層可以保留、隱藏、移除或排序。要改未知公式本身，請在面板庫編輯版本。

![左圖調整兩組布林通道，右圖保留預設](evidence/indicator-twins.png)

**交給 Agent**　在目標視窗按 **AI MCP → 調整指標**，可以這樣交代。

> 在目前的交易台 K 線保留既有指標，再加三組布林通道，分別是 10 期 1.5 倍、20 期 2 倍和 35 期 2.5 倍。把 RSI 放在下方，不要動其他圖。

預設會在原窗列出變更前後的差異。若想直接完成，勾選本次授權並按「授權並複製」。授權只限這個視窗、同一版面版本、5 分鐘內的一張既有圖，可在一次操作內改多組。調整指標、開啟新面板與設定 Steamer 的授權各自獨立，換發時會取代前一份。

Agent 先看 `read_workspace.indicatorTargets` 與 `catalog.indicators`。交易台用 `desk`，工作區用回傳的 `panel:1` 等位置。先依[指標資料對照](../skills/super-powers/references/superpy-data.md#調整既有指標)核對來源、商品與有效分 K，再把目標與逐組操作傳給 `preview_indicators`。例如新增兩組，用下列 `edits`。

```json
[
  {"op":"add","id":"shortBB","kind":"bb","period":10,"multiplier":1.5,"color":"blue"},
  {"op":"add","id":"longBB","kind":"bb","period":35,"multiplier":2.5,"color":"gold"}
]
```

只在 `dataCheck.status` 為 `ready` 且前後差異正確時，將同一份輸入與**這次指標預覽**的 `checkId` 交給 `propose_indicators`。僅本人已提供本次指標授權時加 `grant`，私密值只經標準輸入傳遞。送出後用 `read_workspace` 核對目標、各組參數及 `indicatorChange`。狀態 `pending` 仍待確認，`applied` 代表已套用，還要確認相同圖表、版本與商品的 `displayed.chartReady=true` 才能說已畫出。

### 製作指標與熱力圖

要直接使用現成圖表，進入 **工作區 → 面板庫 → 內建面板 → 圖表與指標**。選名稱看合成預覽，按右邊的 **＋** 或「加入工作區」。拖曳標題排序，從右下角縮放。若想修改公式，用「複製並調整」另存。加入內建項目不會建立私人副本，也不會替換整個版面。

![內建面板與圖表預覽](evidence/preset-library.png)

Agent 可讀取 `read_workspace.catalog.kinds` 與[面板及需求對照](../skills/super-powers/references/superpy-data.md#內建面板)。保留目前的 `current.panels`，在完整陣列中加入所選的 `kind`。例如下方兩張圖並排時，`bbRsi` 使用寬 7 高 3，`sectorHeatmap` 使用寬 5 高 3。先依原意檢查資料，再用 `preview_workspace` 核對 `dataChecks` 與版面。新圖表缺資料時勿送出，資料充足才 `propose_workspace`，由本人回到原窗確認。個股圖表可固定股票或跟隨焦點與連動群組。

![布林通道與 RSI 搭配自選產業熱力圖，使用合成行情](evidence/preset-layout.png)

在交易台按 **指標**，可直接把布林通道疊到 K 線上，並在下方加入 RSI 或 MACD。要調整公式，從「我的面板」開啟範例，或讓 Agent 取得 `list_panel_components.templates` 的 `studies`、`momentum`、`sectors`。選用其中一份完整定義做修改即可。

- **計算**　`series` 最多 20 步。輸入選 open、high、low、close、volume 或先前定義的 id。週期 1 至 250。支援 sma、ema、rma、stdev、highest、lowest、rsi、change、abs 與加減乘除、min、max。雙元的 `other` 可為序列或常數。例如先減 high 與 low，除以 close，乘 100，再對結果取 EMA 7，就能畫出自訂振幅和均線。
- **呈現**　`overlays` 可放價格線或色帶。`panes` 各自有縱軸、參考線及數值，另支援柱狀圖。每區最多 6 層。主副圖共用時間、縮放、平移和十字游標。分 K 含形成中的棒，空分鐘不推進指標，缺口後重新累積。除數為零或資料不足會留白。
- **驗算**　布林通道範例用 20 期均線與兩倍母體標準差，RSI 以 14 次漲跌起算並用 Wilder 平滑。本例從當日資料開始，歷史範圍不同時數值可能有差異。

![布林通道與 RSI 共用時間游標，資料為合成行情](evidence/bb-rsi-shared-cursor.png)

也可以參考[高低價差比及 EMA 偏離的自訂雙副圖](evidence/custom-formula.png)。

熱力圖的顏色表示相對參考價的漲跌幅。同一產業用自選中有效報價的等權平均，面積可改依檔數或累計量。點選色塊看成分，點股票切換焦點。需要全市場、市值或資金流的需求須另接資料。

![合成自選股按產業分組的熱力圖](evidence/watch-sector-heatmap.png)

### 製作並開啟新三價線

在目標視窗按 **AI MCP → 製作面板**，輸入「幫我做一張新三價線並打開，連動焦點股票」。有兩種做法。

- **先看再開**　直接複製提示詞。收到提案後，回原視窗按 AI 檢視合成預覽，按一次 **建立並開啟**，或選擇稍後處理、捨棄。
- **本次直接開啟**　勾選「允許這次建立並開啟一張面板」，按 **授權並複製**。授權於複製時產生，限同窗、同版面版本，5 分鐘內最多新增一張內建元件組成的純顯示面板。請只交給信任的 Agent，不要記錄或轉貼授權碼。新授權會取代舊授權，可回 AI 按 **撤銷一次授權**。這不允許修改現有面板、重排自選、啟用提醒、錄製或下單。

Agent 先讀取本窗的 `profile`、`revision` 和行情來源。用 `check_data_requirements` 查焦點商品的 `scope: "symbol"`、`fields: ["ohlcv"]`、`interval: 1`、`minBars: 2`。收到 `ready` 後確認 `list_panel_components` 支援 `threeLineBreak`，再將下列內容傳給 `preview_panel`。樣本數包含形成中的棒，三價線只取已收盤的價格，因此還要核對實際線體。

```json
{"definition":{"format":"superpy.panel/1","title":"新三價線","source":"symbol","blocks":[{"type":"threeLineBreak"}]}}
```

接著將同一份 `definition` 加上本窗的 `profile`、`revision` 與資料核對取得的 `checkId` 送給 `propose_panel_open`。只有本次提示詞帶有一次授權時才加上 `grant`。請從標準輸入傳送 JSON，避免將授權碼放在命令列。未帶授權只產生本窗預覽，有誤或過期的授權不會自動改為套用。若版面已滿、已有待審版面或版本不符，工作區和面板庫都不會部分寫入。

以 `read_workspace.panelOpen` 核對同一個 `id`。`pending` 待本人決定，`discarded` 已捨棄，`applied` 表示入庫及版面已一起儲存。等 `displayed.panelId`、`version` 與目前版面相符，再回報畫面已顯示。`displayed.symbol` 是視窗焦點，`reportedAt` 是回報時間，`chartReady` 為真才代表三價線已有線體。若視窗在背景、仍在編排或等待行情，先回到原視窗核對，不要另取版本重送。每個視窗只保留最近一次開圖的回報。復原會還原上一次版面，已入庫的面板仍可重複選用。

![在原視窗檢視合成三價線並一次建立和開啟](evidence/agent-panel-review.png)

三價線採用當日一分 K 的收盤價。價格相同或未突破不新增線體。連續同向滿三線後，反轉須突破最近三線的另一端，未滿三線時看上一線。已知行情缺口後重新起算。水平位置依突破順序排列，滑鼠移到線體上可查看時間和起訖價。

入庫後要由 Agent 排版時，先以 `read_workspace` 取得 `current.panels`。在完整陣列加入 `{"kind":"custom","panelId":"0123456789abcdef","version":1,"symbol":"2317","width":6,"height":2}`，範例 ID 須換成實際值。`symbol` 來源可以省略商品跟隨焦點。`watchlist` 來源必須省略商品。預覽後另提版面變更，使用者仍須在目標視窗確認。

![同一個面板的版本可分別連動與固定商品](evidence/agent-my-workspace.png)

## 用命令列驗證

在 `superpy-terminal` 資料夾開啟 PowerShell 執行。這個例子只找預設 20 檔合成行情，找不到就停止。`preview` 不改畫面。範例完整取代自選與面板清單，僅想調某項時，請保留其他項目。

```powershell
$rows = (py -3.13 -B -m terminal.agent list | ConvertFrom-Json).workspaces
$demo = @($rows | Where-Object { $_.source -eq 'demo' -and $_.symbols.Count -eq 20 })
if ($demo.Count -ne 1) { throw '請先開啟預設離線模擬，在 AI 的「查看完整提示詞」中核對工作區識別碼。' }
$key = $demo[0].profile
$workspace = py -3.13 -B -m terminal.agent read $key | ConvertFrom-Json
$revision = $workspace.revision
$changes = @'
{
  "view":"studio",
  "symbol":"2454",
  "watchlist":["2454","2330","2317"],
  "panels":[
    {"kind":"candles","symbol":"2330","width":6,"height":2},
    {"kind":"trend","symbol":"2454","width":6,"height":2}
  ]
}
'@
$changes | py -3.13 -B -m terminal.agent preview $key $revision
```

已確認是預期的目標、商品及佈局，想送到工作台審核時，才在同一個 PowerShell 執行這一行。

```powershell
$changes | py -3.13 -B -m terminal.agent propose $key $revision
```

命令列預設從標準輸入讀取一份 UTF-8 JSON，失敗時回傳非零結束碼。若主控台中文輸出顯示異常，可在專用的 PowerShell 視窗執行 `$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)`。不需要調整系統語系。

## 只提交必要的 changes

- `view` 可選 `desk`、`studio`、`radar`、`cards`。`symbol` 必須是 `catalog.symbols` 內的代號字串，例如 `2330`、`00981A`。代號長度 4 至 6 碼，保留前導零與英文字尾。兩者都能單獨指定。
- `watchlist` 是完整、有順序且不重複的自選清單。商品必須出現在 `catalog.symbols`。若只想把 2330 移到第一個，先讀原順序，移除原本的 2330、放到開頭，再送出完整清單。不要用猜測的清單覆蓋其他自選。
- `template` 用 `focus`、`panorama`、`flow`、`compare`、`ledger`、`linked` 或 `strength` 整組更換面板。`panels` 則自行指定完整清單，兩者擇一。指定任一項會預設切到工作區，可用 `view` 明確指定其他頁籤。
- `panels` 要有 1–12 項，`kind` 從 `catalog.kinds` 選。寬 3–12 欄，高 1–4 格，省略時採各面板預設值。個股面板可選 `group` 跟隨 A、B 或 C 組，或指定 `symbol` 固定商品。兩者互斥，省略則跟隨本窗焦點。同一版面固定的不同商品最多 4 檔。內建面板需有 `pinnable`，自訂面板需為 `source: "symbol"`。
- `target` 是工作區的選股目標。`""` 代表本窗，`"A"`、`"B"`、`"C"` 代表共用群組。`linked` 三股連動與 `strength` 三股相對強弱範本預設選 A 組，其餘範本預設本窗。`sparks` 為布林值，控制本窗自選清單的迷你走勢，預設開啟。
- 相對強弱圖可用 `{"kind":"relative","start":"09:30","width":9,"height":2}`。`start` 限 09:00 至 13:30，省略採 09:00。圖表同時追蹤 A、B、C，不另外填 `symbol` 或 `group`。
- 版本衝突時重新讀取，再依最新狀態計算差異。已有待審提案時，保留原提案，請使用者在工作台處理。傳輸中斷時先檢查 `pending` 和 `current`。同一工作區只能有一份待審提案。

### 範例　把自訂面板接到 B 組

先用 `list_panels` 找到使用者已核准的個股面板，再用 `read_workspace` 確認目標視窗。若只需要快速排好三組圖表，`changes` 可直接用 `{"template":"linked","target":"B","sparks":true}`。下例則以完整的三個面板取代原排列。請將 `panelId` 和 `version` 換成實際取得的值。

```json
{
  "target": "B",
  "sparks": true,
  "panels": [
    {"kind": "watch", "width": 3, "height": 3},
    {"kind": "candles", "group": "B", "width": 5, "height": 3},
    {"kind": "custom", "panelId": "已核准面板的識別碼", "version": 1, "group": "B", "width": 4, "height": 3}
  ]
}
```

用相同的 `profile`、`revision` 與 `changes` 先呼叫 `preview_workspace`，核對後再以 `propose_workspace` 送審。使用者可在 AI 預覽比對選股目標、迷你走勢與個別面板群組。本人按「套用提案」才會生效。要把股票送到 B 組，由使用者在工作台點選，或按 Ctrl+P 輸入 `B 2317`。MCP 不能直接切換共用群組中的股票、還原整組視窗或送出委託。

## 資料與權限

- 工作區由來源與初次建立時的商品順序辨識，日後增減自選不改識別碼。工作區提案限原清單和當前使用中的商品。要選其他標的，可先在看盤畫面搜尋，再重新讀取工作區。主視窗保留原本的識別碼，額外的視窗帶 `-w2` 等編號，獨立面板視窗帶 `-p2` 等編號。獨立 stdio 的 `list_workspaces` 也包含已關閉的視窗，請以目標視窗「查看完整提示詞」中的識別碼為準。
- 預設資料庫在專案內的 `.runtime/workspaces-v3.sqlite3`。面板庫跨工作區共用，沒有依券商帳號區分。若另設 `TERMINAL_WORKSPACE_DB`，工作台與工具必須指到相同位置。空清單通常表示尚未建立工作區，或使用了不同的專案和資料庫。
- Agent 工具能看到自選、已啟用的股票、版面、提案及自取名稱。把工具接到雲端模型前，應先考慮這些內容是否適合交給該服務。只需設計面板時，可僅提供元件清單及所需規格。
- 回放工具只讀取已允許 MCP 讀取的歷史行情、五檔及卡片條件。若用戶端會把工具回傳交給外部模型，請先核對資料使用範圍。工具不回傳即時行情串流、券商帳密、帳號、帳務或模擬帳本。沒有登入、訂閱、交易、修改閃電確認開關、策略啟停、代替本人核准或任意執行程式的工具。一次授權限本人選擇的用途，可選擇調整一張既有圖表的指標、建立並開啟一張面板，或儲存並啟用一批純訊號提醒。監控回讀限原窗最近提案及對應的卡片狀態、觸發次數，無法讀取通知匣。若 Agent 已另有 Windows 桌面控制、終端機或檔案權限，這些權限不受本介面限制。應只授予需要的工具，不要將本機服務或資料庫公開。
- 進一步了解實作可參考 [MCP／CLI](../terminal/agent.py)、[工作區驗證與儲存](../terminal/workspace.py)和[面板規格](../terminal/library.py)。
