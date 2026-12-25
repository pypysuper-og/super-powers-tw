# Super Powers · feat. SuperPy

**想怎麼看盤，就跟 AI 說。**

[三步開始](#三步開始)　·　[圖文快速上手](docs/quick-start.md)　·　[盤中提醒](#盤中提醒條件到了再回來看)　·　[讓 AI 幫忙](superpy-terminal/docs/agent.md)　·　[選擇使用模式](#選擇使用模式)

左邊放自選股，中間看布林通道和 RSI，右邊一眼看出哪個產業在漲。用 **Super Powers**，你可以自己把台股看盤畫面排成這樣，也可以請自己的 AI Agent 幫你排。設好盤中提醒，股價到了、成交量達標了，工作台就會通知你。

**Windows x64**　·　**繁體中文**　·　**20 檔合成行情，免登入練習**

![自選股、布林通道、RSI 與自選股產業熱力圖並排，使用虛構商品及合成行情](pages/assets/workspace-dark.png)

## 三步開始

1. 取得 `Super-Powers-Windows.zip`，或在 GitHub 選 **Code → Download ZIP**。將整份 ZIP 解壓縮到可寫入的本機資料夾。第一次開啟可能需要連網準備環境。
2. 雙擊 **`Start-Desktop.cmd`**，選「離線模擬」，按「開啟離線模擬」。想先在瀏覽器練習，也可以雙擊 `Start-Browser.cmd`。
3. 進入 **工作區 → 面板庫**，在「布林通道與 RSI」旁按 **＋**。點另一檔自選股，看看 K 線和指標怎麼一起切換。

不需要先接 AI，也不用輸入券商帳密。想看每一步按哪裡，請開啟 Windows 版附的 **圖文快速上手.html**，或直接看[圖文說明](docs/quick-start.md)。

## 把常看的圖排在一起

| 你想做的事 | 在工作台這樣做 |
| --- | --- |
| 同時比較兩組布林通道 | 在 K 線按右鍵，再加一組。期數、倍數和顏色可以分開調，也能只隱藏其中一組。 |
| 找出自選股裡的強勢產業 | 加入「自選股產業熱力圖」，點色塊查看成分。統計只涵蓋這組自選股。 |

## 盤中提醒，條件到了再回來看

> 「這檔股票到 100 元後，從高點回落 2 元就通知我。」

在工作台點 **Steamer**，就能設定盤中提醒。一張「條件卡」就是一檔股票的一條提醒規則。選「高點回落金額」，填入啟動價 100 元、回落金額 2 元，按「儲存並啟用」。

假設最高成交到 105 元，提醒門檻就是 103 元。成交價從 104 元直接跳到 102 元，**102 元這筆就會觸發通知**。點開通知查看原因，讀完可以封存。啟用前勾選錄製，還能逐筆回放。

**盤中提醒不會下單，也不必另外安裝 Steamer。** [查看六種條件卡](docs/quick-start.md#盤中提醒的六種條件卡) · [跟著圖解設定](docs/quick-start.md#05-設定提醒)

![盤中時光機逐筆核對高點、回落門檻和觸發成交](pages/assets/replay-dark.png)

## 試著這樣交代 AI

> 幫我在目前的 K 線保留原來的布林通道，再加一組 10 期、1.5 倍的，用金色。下面保留 RSI，其他圖不要動。

在要調整的視窗按 **AI MCP → 調整指標**，改寫需求，再按「複製提示詞」，貼給同機能執行本機工具的 Agent。預設由你看過差異再套用，也可只授權這次直接調整一張圖。

先讓 Agent 核對資料。例如你想看全市場，但目前只有自選股報價，Agent 應先說明缺少哪些資料，讓你決定是否改看自選股。

開新面板、調整指標、設定提醒分別授權。**工作台的 MCP 沒有下單工具。** [查看連線、授權和回放說明](superpy-terminal/docs/agent.md)

## 選擇使用模式

| 模式 | 行情 | 委託去向 |
| --- | --- | --- |
| 離線模擬 | 本機合成，免登入 | 本機模擬 |
| 正式行情＋模擬 | 登入 KGI SuperPy 後依權限取得 | 本機模擬 |
| 券商實單 | 登入、同意並核對帳號 | **送往券商，可能真實成交** |

上圖中的商品、代號和行情皆為示範。模擬撮合不計費稅、排隊順位或實際成交延遲。本版已驗證離線流程，尚未以正式帳號驗證實單。請從離線模擬開始。

## 安裝與資料

- Windows 包含啟動工具與原始碼，請保留完整目錄。桌面版會檢查 Python 3.13、SuperPy、.NET 8 和 WebView2。若裝置原則阻擋啟動，請保留原則並向管理員確認。
- 訊號與設定保存在本機。重新開啟後，請到「Steamer → 已存規則」重新啟用。請分享原始 ZIP，避免連同使用紀錄一起傳出。
- 取得完整專案後，可直接用瀏覽器開啟 `pages/index.html` 體驗互動範例，或開啟 `pages/guide.html` 按圖操作。

## 開源致謝

盤中提醒採用 [phenomenoner/steamer-card-engine](https://github.com/phenomenoner/steamer-card-engine) 的條件判斷程式。原專案以「策略卡」描述台股日內策略。Super Powers 選用其中六種條件，提供本機通知與封存。勾選錄製的單次提醒可逐筆回放。

[策略卡設計](https://github.com/phenomenoner/steamer-card-engine/blob/main/docs/CARD_SPEC.md) · [本版採用的程式碼](https://github.com/phenomenoner/steamer-card-engine/blob/29a23053c2295ac89d08a6fcb23035db0447e61f/src/steamer_card_engine/standard_cards.py) · [元件的 MIT 授權](https://github.com/phenomenoner/steamer-card-engine/blob/29a23053c2295ac89d08a6fcb23035db0447e61f/LICENSE)
