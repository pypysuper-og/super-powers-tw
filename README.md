# Super Powers · feat. SuperPy

**[下載 Windows 版（ZIP）](https://github.com/pypysuper-og/super-powers-tw/releases/latest/download/Super-Powers-Windows.zip)**　·　[專案介紹網站](https://pypysuper-og.github.io/super-powers-tw/)　·　[圖文快速上手](https://pypysuper-og.github.io/super-powers-tw/guide.html)　·　[版本說明](https://github.com/pypysuper-og/super-powers-tw/releases/latest)

<picture>
  <source media="(prefers-color-scheme: light)" srcset="pages/assets/cover-light.png">
  <img src="pages/assets/cover-dark.png" alt="Super Powers｜想怎麼看盤，就跟 AI 說。工作區左邊放自選股，中間看布林通道與 RSI，右邊看產業熱力圖。" width="100%">
</picture>

**Super Powers 是可以用 AI 自訂版面的 Windows 台股看盤工作台。** 點一下自選股，K 線、技術指標和五檔同步換股。想等股價從高點回落？設一則盤中提醒，收到通知後用「盤中時光機」回放觸發前後的逐筆成交。

你可以用滑鼠排版，也能請自己的 AI 助手調整圖表。工作台可連接凱基 SuperPy 行情，或使用內建的 **20 檔合成行情**。

[試試 AI 排版](https://pypysuper-og.github.io/super-powers-tw/#agent)　·　[設定高點回落提醒](https://pypysuper-og.github.io/super-powers-tw/guide.html#rule)　·　[回放觸發前後的成交](https://pypysuper-og.github.io/super-powers-tw/guide.html#replay)

## 三步開始

1. **[下載 Windows 版（ZIP）](https://github.com/pypysuper-og/super-powers-tw/releases/latest/download/Super-Powers-Windows.zip)**，將整份 ZIP 解壓縮到可寫入的本機資料夾。首次啟動可能需要連網準備幾分鐘。
2. 雙擊 **`Start-Desktop.cmd`**，選擇「離線模擬」、「正式行情＋模擬」或「券商實單」。[比較三種模式](#選擇使用模式)
3. 你可以在「交易台」搜尋股票，點星號加入自選股。也可以到「工作區 → 面板庫」加入圖表，或在「Steamer」設定盤中提醒。

[跟著圖解操作](https://pypysuper-og.github.io/super-powers-tw/guide.html#open)　·　[在網頁體驗 AI 排版](https://pypysuper-og.github.io/super-powers-tw/#agent)　·　[閱讀 GitHub 版教學](docs/quick-start.md)

## 把常看的圖排在一起

<picture>
  <source media="(prefers-color-scheme: light)" srcset="pages/assets/workspace-light.png">
  <img src="pages/assets/workspace-dark.png" alt="合成行情示範。自選股、K 線、成交量、RSI 與自選股產業熱力圖並排。" width="100%">
</picture>

| 你想做的事 | 在工作台這樣做 |
| --- | --- |
| [比較兩組布林通道](https://pypysuper-og.github.io/super-powers-tw/guide.html#indicators) | 在 K 線按右鍵，按「＋ 布林通道」。兩組可以分開調整期數、倍數和線色，也能只隱藏或移除其中一組。 |
| [找出自選股裡的強勢產業](https://pypysuper-og.github.io/super-powers-tw/guide.html#sectors) | 加入「自選股產業熱力圖」。點色塊展開成分，再點個股切換連動圖表。統計只涵蓋這組自選股。 |
| [存下常用版面](https://pypysuper-og.github.io/super-powers-tw/guide.html#panels) | 點右上角的版面名稱，在「我的版面」輸入名稱，按「儲存目前版面」。下次載入會顯示這個名稱，面板也會隨視窗大小調整。 |

## 盤中提醒，條件到了再回來看

> 「這檔股票到 100 元後，從高點回落 2 元就通知我。」

打開 **Steamer（盤中提醒）**，選一檔股票，新增「高點回落金額」條件卡。填入啟動價 100 元、回落金額 2 元，按「儲存並啟用」。工作台開著時就會監控這檔股票。

假設股價最高到 105 元，提醒門檻就是 103 元。如果成交價從 104 元直接跳到 102 元，**102 元這筆就會觸發通知**。點開通知看原因，讀完可以封存。設定單次提醒時勾選錄製，還能用「盤中時光機」逐筆核對成交和五檔。

<picture>
  <source media="(prefers-color-scheme: light)" srcset="pages/assets/replay-light.png">
  <img src="pages/assets/replay-dark.png" alt="盤中時光機的合成行情範例，可核對高點、回落門檻和觸發成交。" width="100%">
</picture>

**提醒觸發後會自動賣出嗎？** 不會。Steamer 是內建的盤中提醒工具，不會送出委託。「高點回落金額」等單次提醒可勾選錄製。「到價重複提醒」（C23）只會留下通知，無法回放。[查看與封存通知](https://pypysuper-og.github.io/super-powers-tw/guide.html#inbox)

## 試著這樣交代 AI

> 幫我在目前的 K 線保留原來的布林通道，再加一組 10 期、1.5 倍的，用金色。下面保留 RSI，其他圖不要動。

在要調整的視窗按 **AI MCP → 調整指標**，改寫需求，再按「複製提示詞」，貼給同一台電腦上能執行本機工具的 Agent。預設由你看過差異再套用，也可以授權它這次直接調整一張圖。

先請 Agent 核對資料。舉例來說，如果你想看全市場，但目前只有自選股報價，Agent 應先說明缺少哪些資料，讓你決定是否改看自選股。

開新面板、調整指標、設定提醒分別授權。**工作台的 MCP 沒有下單工具。** [跟著圖解操作](https://pypysuper-og.github.io/super-powers-tw/guide.html#ai)　·　[連線與授權說明](superpy-terminal/docs/agent.md)

想讓 AI 整理看盤畫面，用工作台內建的 MCP 即可。若想在 Codex 對話中跨帳戶查持股，可另看 [SuperPy MCP Lab 的庫存查詢範例](https://github.com/pypysuper-og/superpy-mcp-lab#readme)。兩個專案的工具與權限分開設定。

## 選擇使用模式

| 模式 | 行情 | 委託去向 |
| --- | --- | --- |
| 離線模擬 | 本機合成，免登入 | 本機模擬 |
| 正式行情＋模擬 | 登入 SuperPy，依帳號權限取得正式行情 | 本機模擬 |
| 券商實單 | 登入 SuperPy，依帳號權限取得正式行情 | **送往券商，可能真實成交** |

使用正式行情時，請依畫面提示確認同意事項、登入並核對證券帳號。若想在瀏覽器看合成行情，可雙擊 `Start-Browser.cmd`，免登入。

上圖中的商品、代號和行情皆為示範。模擬撮合不計費稅、排隊順位或實際成交延遲。本版已驗證離線流程，尚未以正式帳號驗證行情連線或實單。

## 安裝與資料

- Windows 包含啟動工具與原始碼，請保留完整目錄。桌面版會檢查 Python 3.13、SuperPy、.NET 8 和 WebView2。若裝置原則阻擋啟動，請保留原則並向管理員確認。
- 訊號與設定保存在本機。重新開啟後，請到「Steamer → 已存規則」重新啟用。請分享原始 ZIP，避免連同使用紀錄一起傳出。
- 取得完整專案後，可直接用瀏覽器開啟 `pages/index.html` 體驗互動範例，或開啟 `pages/guide.html` 按圖操作。

## 授權

Super Powers 的專案程式碼採用 [MIT License](LICENSE)，© 2026 pypysuper-og。隨附的 [Steamer 元件](steamer-card-engine/LICENSE) 和 [網站字型](pages/assets/OFL.txt) 各依其授權條款使用。

## 開源致謝

盤中提醒採用 [phenomenoner/steamer-card-engine](https://github.com/phenomenoner/steamer-card-engine) 的條件判斷程式。原專案以「策略卡」描述台股日內策略。Super Powers 選用其中六種條件，提供本機通知與封存。勾選錄製的單次提醒可逐筆回放。

[策略卡設計](https://github.com/phenomenoner/steamer-card-engine/blob/main/docs/CARD_SPEC.md) · [本版採用的程式碼](https://github.com/phenomenoner/steamer-card-engine/blob/29a23053c2295ac89d08a6fcb23035db0447e61f/src/steamer_card_engine/standard_cards.py) · [元件的 MIT 授權](https://github.com/phenomenoner/steamer-card-engine/blob/29a23053c2295ac89d08a6fcb23035db0447e61f/LICENSE)
