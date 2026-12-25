// Only the catalog and the review dialog use these deterministic fixtures.
// No real watchlist, account details, quote stream or orders enter the preview.
import { drawPanel } from './panels.js'
import { drawCustom } from './custom.js'
import { table } from './ui.js'

const stocks = [
  ['2330', '台積電', 101000, 100000, 28406, 500, '半導體'],
  ['2317', '鴻海', 19500, 19700, 51637, 50, '電子零組件'],
  ['2454', '聯發科', 123000, 120000, 12026, 500, '半導體'],
  ['2308', '台達電', 40700, 40700, 17428, 50, '電子零組件'],
  ['2882', '國泰金', 6880, 6800, 22436, 10, '金融'],
]
const order = stocks.map((s) => s[0])
const quotes = {},
  details = {}
for (const [i, [symbol, , price, ref, total, step]] of stocks.entries()) {
  const bars = Array.from({ length: 66 }, (_, j) => {
    const n = (p) =>
      price + step * Math.round((p - 65) / 10 + Math.sin(p / 4 + i) * 2 + Math.cos(p * 0.5) * 1.2)
    const close = j === 65 ? price : n(j)
    const open = n(j - 1)
    return [
      540 + j,
      open,
      Math.max(open, close) + step,
      Math.min(open, close) - step,
      close,
      38 + Math.round(53 * (1 + Math.sin((j + i) * 1.7))),
    ]
  })
  const buy = [143, 286, 315, 193, 207],
    sell = [86, 119, 202, 187, 79]
  quotes[symbol] = {
    symbol,
    day: '20261217',
    price,
    ref,
    open: bars[0][1],
    high: Math.max(...bars.map((b) => b[2])),
    low: Math.min(...bars.map((b) => b[3])),
    volume: 34,
    total,
    second: 36300,
    revision: 65,
    bookRevision: 1,
    tickProblem: '',
    bookProblem: '',
  }
  details[symbol] = {
    bars,
    barStart: bars[0][0] * 60,
    bookSecond: 36300,
    bids: (i === 1 ? sell : buy).map((v, j) => [price - j * step, v]),
    asks: (i === 1 ? buy : sell).map((v, j) => [price + (j + 1) * step, v]),
    tape: bars
      .slice(-14)
      .reverse()
      .map((b, j) => [36300 - j, b[4], b[5], j % 2 ? 1 : -1]),
  }
}
const ctx = {
  name: (code) => stocks.find((q) => q[0] === code)?.[1] || code,
  sector: (code) => stocks.find((q) => q[0] === code)?.[6] || '其他',
  mark: () => 130000,
  signalsTable: () =>
    table(['時間', '商品', '訊號'], ['<tr><td>10:05:00</td><td>2330</td><td>TW-C01 到價</td></tr>']),
}
const paper = {
  positions: [{ symbol: '2330', qty: 2 }],
  orders: [{ symbol: '2330', side: 'buy', qty: 3, filled: 1, status: 'partial' }],
  fills: [{ symbol: '2317', side: 'buy', qty: 1, price: 19500, second: 36300 }],
}
const frame = {
  issue: '',
  stats: { rate: 70, latency: { p99: 2300 }, dropped: 0, backlog: 0 },
  steamer: { signals: [] },
}
export function sample(host, item, code = '2330', mode = 'normal') {
  const data = {
    symbol: code,
    config: { order, source: 'demo' },
    quotes,
    paper,
    frame,
    watch: order,
    connected: true,
    sampleDetails: details,
  }
  let detail = details[code]
  if (item.plan) {
    // The live renderer keeps the last observed values during a pause.
    // These previews represent missing data before the first observation.
    if (mode === 'missing' || mode === 'stale') {
      const quote = { ...quotes[code], bookProblem: '等待五檔' }
      detail = { ...detail, bids: [], asks: [], bookSecond: null }
      if (mode === 'stale') {
        data.connected = false
        quote.price = 0
        detail.bars = []
        detail.tape = []
      }
      data.quotes = { ...quotes, [code]: quote }
    }
    drawCustom(host, item.plan, data, code, detail, ctx, true)
  } else if (item.kind !== 'custom') drawPanel(host, item, data, detail, ctx)
  else host.textContent = '此版本無法預覽'
}
