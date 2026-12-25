# SuperPy 與本窗資料對照

工作台鎖定 kgisuperpy 2.1.4。此對照依據 [kgi-superpy-tw 1.40.0](https://github.com/pypysuper-og/kgi-superpy-tw/blob/7ad3dfba478a7f471d6fe4840d797a21b492a127/SKILL.md) 以及工作台的 SuperPy、History 和 Market 配接。可離線核對下表。SDK 可能提供其他資料集，仍須有對應工作台接線、本人的資料權限及實際樣本才能使用。MCP 不代為查詢券商、訂閱或回傳行情值。

| 需求 | check_data_requirements 參數與語意 | 必須說明的限制 |
| --- | --- | --- |
| 焦點 K 線與指標 | scope 為 symbol，fields 含 ohlcv，interval 以分鐘計，minBars 為最少有效棒數 | 當日 1、5、15、30、60 分。當日回補與觀察到的逐筆依分鐘合併，重疊時以串流為準。含未收線，沒有跨日或日 K 指標。 |
| 盤中價格、漲跌幅、量 | tick 為串流成交，reference 為行情參考價，total 為當日累計量，book 為五檔 | 不用快照假裝收到逐筆，不用五檔代替成交。價格以元呈現。量沿用來源單位，別擅自把股、張、口換算。 |
| 自選產業熱力圖 | watchlist，tick、reference、sector。面積用累計量時加 total。按個股分組時去掉 sector | 依商品 category 或 sub_category 分組。顏色是組內成分股相對參考價的等權平均漲跌幅。面積依檔數或量，不能代表市值。報告實際納入檔數。 |
| Steamer 到價或回落 | alerts，symbols 填本窗自選中的商品代碼，fields 含 tick。漲跌幅加 reference，累計量加 total | 只看啟用後收到的有效成交，歷史回補不觸發。冷卻到價卡 TW-C23 以成交時間秒數計。不能綁指標、自訂公式或下單動作。 |

## 操作範例

沿用 read_workspace 的 profile 與 revision。若本人要測模擬資料上的布林通道與 RSI，可用下列需求檢查。

```json
{"profile":"<本窗工作區>","revision":0,"source":"demo","scope":"symbol","fields":["ohlcv"],"interval":1,"minBars":20}
```

BB(20, 2) 使用 20 根收盤價，RSI(14) 用 14 次變動，至少 15 根。同圖需要 20 根。EMA(26) 再算 EMA(9) 要 34 根。空分鐘不增加根數，已知缺口後重新累積。通過僅代表輸入條件足夠，除數為零等情況仍有空值。圖表回讀應檢查 chartReady。

若本人要看 SuperPy 的全市場市值加權熱力圖，保留原需求 `source=superpy-readonly`、`scope=market`、`fields=["tick","reference","sector","marketCap"]`。目前收到 unsupported 時可說「這個視窗只能計算目前自選股的等權漲跌，未接全市場成分或市值。可以先看自選等權版，或等資料串接完成再做。你想選哪一種？」在取得同意前不要送面板。

ready 才會有 checkId。partial 表示只有部分商品符合，waiting 表示尚無足夠樣本，unsupported 表示需求超出本窗可用的資料或範圍。先列出 rows 的 missing、bars 和 historyRestricted 或 reasons。安靜盤與連線失效需分開判讀。

### 內建面板

| 工作區 kind | 公式範例鍵 | 核對條件 |
| --- | --- | --- |
| bbRsi | studies | 1 分 K 至少 20 根，布林通道疊圖和 RSI 副圖 |
| bollinger | bollinger | 1 分 K 至少 20 根 |
| rsi | rsi | 1 分 K 至少 15 根 |
| macd | momentum | 1 分 K 至少 34 根 |
| threeLineBreak | lineBreak | 1 分 K 至少 2 根，還需已收盤且價格有突破才會有線體 |
| rangeMomentum | rangeMomentum | 1 分 K 至少 7 根，收盤價不可為零 |
| sectorHeatmap | sectors | 本組自選全部核對 tick、reference、sector，面積依檔數 |

版面預覽的 `dataChecks` 以提案中的焦點、固定商品、連動群組當時選定的商品及自選名單核對新增圖表。調整順序和尺寸會保留原有項目。確認前後若變更商品或群組，重新核對。使用者能自行在面板庫加入現成項目，沒有足夠樣本時圖表會等待資料。

### 調整既有指標

1. `read_workspace.indicatorTargets` 以 `desk` 或 `panel:1` 等鍵指定一張圖，面板順序從 1 開始。每個項目有 `symbol`、`interval`、`items`、`defaults`。固定股票和 A／B／C 組須用目標圖實際的商品。商品、工作區版本或排列改變後重新讀取。重排版面時保留每張圖既有的 `indicators` 欄位。
2. 新增、修改計算或重新顯示前，先以 `check_data_requirements` 傳本窗 `profile`、`revision`、使用者所需的 `source`、`target`、`scope="symbol"`、`fields=["ohlcv"]`、對應的 `interval` 及 `minBars`。正式行情來源是 `superpy-readonly`，合成用 `demo`。布林通道至少要該期數的有效棒，RSI 多一根，MACD 為慢線期數加訊號期數減一。純移除、隱藏、改排序不新增資料需求，仍須預覽。
3. `preview_indicators` 必填 `profile`、`revision`、`source`、`target`、`edits`。按使用者意思對照 `catalog.indicators.kinds` 的欄位和範圍。同一種類可有多組，以每組 `id` 區分。每次最多 16 個操作，同一張圖整批生效。6 組主圖、2 格副圖分開計算，成交量另計，隱藏保留名額。

| 操作 | 一個 edits 項目的例子 |
| --- | --- |
| 新增另一組布林通道 | `{"op":"add","id":"bbSlow","kind":"bb","period":35,"multiplier":2.5}` |
| 只改其中一組的倍數 | `{"op":"update","id":"bbSlow","multiplier":2.1}` |
| 隱藏或顯示 | `{"op":"update","id":"bbSlow","visible":false}`，恢復改用 `true` |
| 移到另一組前面 | `{"op":"move","id":"bbSlow","before":"bbFast"}` |
| 單獨移除 | `{"op":"remove","id":"bbSlow"}` |

4. 新增可使用 `bb`、`sma`、`ema`、`rsi`、`macd`、`range`、`deviation`。RSI 可改 `period`、`low`、`high`。MACD 可改 `fast`、`slow`、`signal`。既有的 `original` 表示保留的自訂圖層，請從 `originals` 讀名稱，只能隱藏、再顯示、排序或移除。不可猜測它等於某種標準指標。
5. 核對 `before`、`after`、`symbol`、`requirements` 和 `dataCheck`。有缺口先解釋。通過後 `propose_indicators` 複用完全相同輸入並加上 **preview_indicators 回傳的 checkId**。一般送審不傳 grant。只有本次「調整指標」授權才能直接套用，開圖和提醒授權不可替代。回讀同一 `indicatorChange.id`、狀態、`displayed` 的圖表位置、商品、版本與 `chartReady`，以及 `indicatorTargets` 的實際清單。若畫面未確認，只能回報已套用或待審。

## SuperPy 延伸核對

- [行情欄位與連線](https://github.com/pypysuper-og/kgi-superpy-tw/blob/7ad3dfba478a7f471d6fe4840d797a21b492a127/references/quotes.md) 和 [低成交頻率的判斷](https://github.com/pypysuper-og/kgi-superpy-tw/blob/7ad3dfba478a7f471d6fe4840d797a21b492a127/references/cases/quiet-market.md)
- [台股產業、成分與資金流資料集](https://github.com/pypysuper-og/kgi-superpy-tw/blob/7ad3dfba478a7f471d6fe4840d797a21b492a127/references/data-and-backtest.md#taiwan-sector-and-stock-flow)。產業分類標籤無法直接當成分股查詢參數。
- [資料來源與版本查證](https://github.com/pypysuper-og/kgi-superpy-tw/blob/7ad3dfba478a7f471d6fe4840d797a21b492a127/references/source-verification.md) 和 [MCP 授權、預覽與逾時查詢](https://github.com/pypysuper-og/kgi-superpy-tw/blob/7ad3dfba478a7f471d6fe4840d797a21b492a127/references/agent-mcp-design.md)
