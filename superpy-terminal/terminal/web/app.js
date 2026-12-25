import { Chart, chartDate } from './chart.js'
import { acceptSeries, retainSeries, seriesFor, chartSeries, syncDates, showTrades } from './history.js'
import { setupCondition, condName, tradeName, shortPosition } from "./ui.js"
import { priceBands, canOrder, missing, noDemo, searchProducts } from './products.js'
import { applyDisplay, openTransfer } from './transfer.js'
import { barScope, direction, flowGuide, flowSummary, hasRange, tapeScope, usableTick } from './market-view.js'
import { Studio } from './studio.js'
import { bindRecording } from './replay.js'
import { SignalInbox } from './notifications.js'
import { sparkRow, pauseSparks, acceptSparkHistory } from './sparks.js'
import {
  $,
  icon,
  txt,
  html,
  escape,
  select,
  empty,
  tint,
  fmt,
  money,
  price,
  entry,
  diff,
  pct,
  change,
  time,
  ymd,
  sideName,
  clockReading,
  sideTint,
  statusName,
  actionName,
  pendingText,
  active,
  facts,
  table,
  listen,
  click,
  toast,
  limitSummary,
  limitIssue,
  store,
  dialog,
  initUI,
} from './ui.js'

import { applyTheme, bindTheme, markTheme } from './theme.js'

initUI()
const sources = {
  demo: '合成行情',
  'superpy-readonly': 'SuperPy 正式 · 加值',
}
let studio, inbox, prefilledSymbol
const cardNames = {
  'TW-C01': '到價',
  'TW-C02': '累計成交量',
  'TW-C03': '漲跌幅',
  'TW-C06': '高點回落金額',
  'TW-C07': '高點回落比例',
  'TW-C23': '到價重複提醒',
}
const state = {
  config: null,
  symbol: '',
  frame: null,
  paper: null,
  bars: [],
  quotes: {},
  watch: [],
  view: 'desk',
  tab: 'tape',
  side: 'buy',
  type: 'limit',
  tif: 'ROD',
  mode: 'depth',
  rank: 'up',
  sort: null,
  connected: false,
  loading: true,
  seq: 0,
  last: 0,
  skipped: 0,
  requestId: 0,
  slowUntil: 0,
  resyncs: 0,
  slow: false,
  editable: false,
  lockVersion: 0,
  modeKey: '',
  speed: 1,
  stopped: false,
  priceSeeded: false,
  historyKey: '',
  chartKey: '',
}
const live = () => state.config?.execution === 'broker'
const modeName = () => live() ? '券商實單' : '本機模擬'
const orderName = o => o.brokerId || '#' + o.id
const controllable = o => active(o) && o.controllable !== false
const canReprice = o => controllable(o) && o.status !== 'waiting' && o.price && !state.paper?.locked && (!live() || o.tif === 'ROD')
const q = () => state.quotes[state.symbol] || {}
const name = (s) => state.config.symbols[s]?.[0] || '名稱未取得'
const sector = (s) => state.config.symbols[s]?.[1] ?? ''
const fullName = (s) => s + ' ' + name(s)
// The native title bar only needs identity changes, never the price stream.
function desktopTitle() {
  if (!state.config?.desktop || !state.symbol) return
  const page = { desk: '交易台', studio: '工作區', radar: '訂閱股排行', cards: 'Steamer' }[state.view]
  const title = `${page}　${fullName(state.symbol)} · Super Powers`
  if (document.title !== title) document.title = title
}
const condition = $('condition')
setupCondition(condition)
const position = (s, cond = condition.value) => state.paper?.positions.find((p) => p.symbol === s && (p.condition || 'CASH') === cond)
const hasInventory = () => !live() || (streamFresh() && state.paper?.broker?.inventoryReady)
const currentPrice = (s) => streamFresh() && !state.frame.issue && usableTick(state.quotes[s]) ? state.quotes[s].price : null
const mark = (p) => {
  if (!p.qty) return 0
  const px = currentPrice(p.symbol)
  return hasInventory() && p.cost != null && px ? (shortPosition(p.condition) ? -1 : 1) * (p.qty * px * state.config.lot - p.cost) : null
}
const stockClass = (p, ref) => (p && ref ? tint(p - ref) : '')
const stepFor = (p) => priceBands(state.config, state.symbol).find(([top]) => p < top)?.[1] ?? 500
const snap = (p) => Math.max(1, Math.round(p / stepFor(p)) * stepFor(p))
const chart = new Chart($('chart'), (p) => takePrice(p), snap, drawLevels)
const readPrice = (id) => {
  const n = $(id).valueAsNumber
  if (!(n > 0) || Math.abs(n * 100 - Math.round(n * 100)) > 1e-5) throw Error('價格須大於零，最多兩位小數')
  return Math.round(n * 100)
}
const streamFresh = () =>
  state.connected &&
  performance.now() - state.last < 2500 &&
  state.frame &&
  Date.now() - state.frame.sent < 2500
const orderIssue = () => {
  if (missing(state.config, state.symbol)) return '商品檔未收錄，已保留自選'
  if (noDemo(state.config, state.symbol)) return '離線無此商品的合成行情'
  if (!canOrder(state.config, state.symbol)) return '僅看盤，委託限普通股及符合條件的台幣 ETF'
  if (!streamFresh() || !state.frame || state.frame.symbol !== state.symbol) return '等待連線與新報價'
  return state.frame.issue || q().problem || state.paper.broker?.blocked[state.symbol] ||
    (state.paper.locked ? '已鎖定新單與改價' : '')
}
let stream,
  scheduled = false,
  renderWatchAt = 0,
  renderRadarAt = 0,
  holding = false
function renderSoon() {
  if (scheduled || document.hidden) return
  scheduled = true
  // Chromium can postpone animation frames even for a visible secondary window.
  // Coalesce the latest data and bound that wait for the other views.
  const draw = () => {
    cancelAnimationFrame(frame)
    clearTimeout(fallback)
    scheduled = false
    if (!document.hidden) render()
  }
  const frame = requestAnimationFrame(draw)
  const fallback = setTimeout(draw, 40)
}
async function action(data, path = '/api/action') {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Terminal-Token': state.config.token },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(path === '/api/realized' ? 9500 : 4800),
  }).catch(() => {
    if (path === '/api/realized') throw Error('未收到損益查詢結果')
    throw Error(path === '/api/limits' ? '設定狀態未明，請重新整理後核對' : '無法確認指令結果，請先核對明細，勿重複送出')
  })
  const result = await res.json()
  if (!res.ok) throw Error(result.error || '執行失敗')
  return result
}
async function execute(fn) {
  try {
    await fn()
  } catch (e) {
    if ($('modal').open && $('modalError')) txt('modalError', e.message)
    else toast(e.message, true)
  }
}
function connect(symbol) {
  if (!state.config.symbols[symbol]) return
  cancelDrag()
  const id = ++state.requestId
  pauseSparks(true)
  stream?.close()
  const changed = state.symbol !== symbol
  state.symbol = symbol
  desktopTitle()
  state.connected = false
  state.loading = true
  $('pause').disabled = $('speed').disabled = true
  state.bars = []
  state.seq = 0
  state.frame = null
  state.historyKey = state.chartKey = ''
  if (changed) {
    $('chartDate').value = ''
    $('chartDate').hidden = $('backfillTrades').hidden = true
    state.priceSeeded = false
    $('price').value = $('trigger').value = ''
    $('qty').value = '1'
    setType('limit')
    setTif('ROD')
    setSide(condition.value === 'CASH_SELLING' ? 'sell' : 'buy')
    if (!studio.syncing) studio.save({ symbol })
    chart.update(symbol, [], {}, [])
    html('bookRows', empty('等待五檔報價'))
    html('historyRows', empty('等待新商品資料'))
    txt('stockCode', symbol)
    txt('stockName', name(symbol))
    $('symbolPicker').title = fullName(symbol) + ' · 切換商品'
    const supported = canOrder(state.config, symbol)
    $('ticket').hidden = !supported
    txt('ticketTitle', supported ? live() ? '實單下單' : '模擬下單' : '商品資訊')
    $('flashOpen').hidden = !supported
    $('pick').disabled = !supported
    $('bookTabs').querySelector('[data-mode="ladder"]').hidden = !supported
    if (!supported) {
      state.mode = 'depth'
      select('bookTabs', 'mode', 'depth')
    }
    $('viewOnly').hidden = supported
    if (!supported) {
      const absent = missing(state.config, symbol)
      txt('viewOnlyTitle', absent ? '商品檔未收錄' : noDemo(state.config, symbol) ? '離線沒有這檔行情' : '此商品僅供看盤')
      txt('viewOnlyText', absent ? '已保留原本的代號。商品檔重新收錄前，暫時無法取得行情或下單。' : noDemo(state.config, symbol)
        ? '可以先加入自選股。要接收即時行情，請使用正式行情模式，並確認 SuperPy 有提供此商品。'
        : '目前開放普通股及符合條件的台幣 ETF 下單。此商品可以查看成交、五檔與走勢，也可以加入自選股。')
    }
    txt('ticketSymbol', symbol)
    for (const field of ['lastPrice', 'opening', 'high', 'low', 'reference', 'volume']) txt(field, '—')
    html('change', '')
    if (state.view === 'cards') resetCard()
  }
  $('submit').disabled = true
  $('watch').classList.remove('open')
  state.slow = performance.now() < state.slowUntil
  stream = new EventSource(
    '/api/stream?symbol=' +
      encodeURIComponent(symbol) +
      studio.openStream(symbol) +
      (state.slow ? '&pace=slow' : ''),
  )
  stream.addEventListener('sparkHistory', (e) => {
    if (id === state.requestId && !state.stopped) acceptSparkHistory(JSON.parse(e.data))
  })
  stream.addEventListener('history', (e) => {
    if (id !== state.requestId || state.stopped) return
    acceptSeries(JSON.parse(e.data))
    state.chartKey = ''
    if (state.frame) {
      if (state.view === 'studio') studio.render(true)
      else renderSoon()
    }
  })
  stream.addEventListener('links', (e) => {
    if (id === state.requestId && !state.stopped) studio.onLinks(JSON.parse(e.data))
  })
  stream.onerror = () => {
    if (id !== state.requestId || state.stopped) return
    state.connected = false
    state.loading = false
    pauseSparks()
    studio.render(true)
    drawStatus()
    orderSummary()
  }
  stream.onmessage = (e) => {
    if (id !== state.requestId || state.stopped) return
    const f = JSON.parse(e.data)
    if (f.symbol !== symbol) return
    // The host and page share a clock. Discard socket backlog, then request a fresh full view.
    if (!state.loading && Date.now() - f.sent > state.config.maxFrameAge) {
      state.resyncs++
      state.slowUntil = performance.now() + 30000
      connect(symbol)
      return
    }
    if (state.slow && performance.now() >= state.slowUntil) {
      connect(symbol)
      return
    }
    const initial = !state.frame
    if (state.seq && f.seq > state.seq + 1) state.skipped += f.seq - state.seq - 1
    state.seq = f.seq
    state.last = performance.now()
    state.loading = false
    state.connected = true
    state.frame = f
    applyTheme(f.theme)
    studio.tools.confirmation.receive(f.flashPolicy)
    studio.ingest(f)
    // Switch from an initial snapshot to live prices in the same paint as
    // the ticket. Normal watchlist changes keep their slower refresh cadence.
    if (!!state.quotes[symbol]?.snapshot !== !!f.quotes[symbol]?.snapshot) renderWatchAt = 0
    state.quotes = f.quotes
    if (f.full) {
      retainSeries([symbol, ...Object.keys(f.pinned || {})])
      syncUniverse(f.quotes)
    }
    if (f.paper) {
      state.paper = f.paper
      receiveLimits(f.paper.personal)
      applyLabels(f.paper.broker?.labels)
    }
    if (f.full) state.bars = f.detail.bars
    else
      for (const bar of f.detail.bars) {
        const tail = state.bars.at(-1)
        if (!tail || tail[0] < bar[0]) state.bars.push(bar)
        else if (tail[0] === bar[0]) state.bars[state.bars.length - 1] = bar
      }
    if (state.bars.length > 480) state.bars.splice(0, state.bars.length - 480)
    if (!state.priceSeeded && q().price) {
      state.priceSeeded = true
      $('price').value = entry(q().price)
      $('trigger').value = entry(q().price)
      if (state.view === 'cards' && prefilledSymbol !== symbol) resetCard()
    }
    inbox.sync(f.steamer)
    // Studio already coalesces updates with a per-window trailing timer.
    if (initial || state.view === 'studio') render()
    else renderSoon()
  }
}
function drawStatus() {
  const f = state.frame,
    ok = streamFresh()
  const issue = state.stopped
    ? '工作台已關閉，請重新啟動。'
    : !ok
      ? state.loading
        ? '正在連接行情…'
        : '工作台連線中斷，正在重連。畫面資料暫停更新。'
      : f?.issue
  $('banner').hidden = !issue
  txt('banner', issue ?? '')
  const paused = f?.speed === 0
  txt(
    'status',
    !ok
      ? '未連線'
      : issue
        ? '需檢查'
        : paused
          ? '已暫停'
          : q().problem
            ? missing(state.config, state.symbol) ? '未收錄' : noDemo(state.config, state.symbol) ? '離線無行情' : '等待報價'
            : state.slow
              ? '降頻同步'
              : '串流正常',
  )
  $('monitor').classList.toggle('gold', Boolean(issue || q().problem || paused))
  if (!f) return
  if (f.speed != null) {
    $('pause').disabled = $('speed').disabled = !ok
    $('pause').setAttribute('aria-pressed', String(paused))
    if (f.speed) state.speed = f.speed
    const playLabel = paused ? '繼續行情' : '暫停行情'
    $('pause').title = playLabel
    $('pause').setAttribute('aria-label', playLabel)
    html('pause', icon(paused ? 'play' : 'pause'))
    $('speed').value = String(state.speed)
  }
  if (f.source !== 'demo') {
    const clock = clockReading(f.marketClock)
    const button = $('marketClock')
    button.hidden = false
    txt('marketClock', ok ? (innerWidth < 720 ? clock.short : clock.label) : '校時狀態待更新')
    button.title = ok ? clock.detail : '等待工作台重新連線'
    button.classList.toggle('warning', !ok || f.marketClock?.state !== 'synced')
    const fresh = Object.values(f.quotes).filter((a) => !a.problem).length
    $('source').title =
      '加值行情 · 已收到逐筆與五檔 ' + fresh + ' / ' + Object.keys(f.quotes).length + ' 檔，點選查看明細'
    $('source').classList.toggle('awaiting', fresh === 0 || !!issue)
  }
  const s = f.stats
  txt('clock', time(q().second ?? q().snapshot?.second))
  txt('sourceDay', ymd(q().day || q().snapshot?.day))
  txt('rate', fmt(s.rate) + ' 筆/s')
  txt('lag', '處理 P99  ' + (s.latency.p99 == null ? '—' : (s.latency.p99 / 1000).toFixed(2) + ' ms'))
  txt('queue', '佇列 ' + s.backlog + ' / ' + fmt(s.capacity))
  const quote = q()
  const quoteIssue = [quote.tickProblem, quote.bookProblem].find(msg => msg && !['等待逐筆成交', '等待五檔'].includes(msg))
  txt('marketHint', quote.snapshot ? ['盤中快照', time(quote.snapshot.second), quoteIssue].filter(Boolean).join(' · ') :
    quote.tickProblem && quote.price ? '上次成交 · ' + quote.tickProblem : quoteIssue || quote.problem || '')
  if ($('metrics') && $('modal').open) metrics()
}
function renderQuote() {
  const a = q().snapshot ? { ...q(), ...q().snapshot } : q(),
    d = a.price - a.ref,
    cls = stockClass(a.price, a.ref)
  $('star').classList.toggle('on', state.watch.includes(a.symbol))
  $('star').setAttribute('aria-pressed', String(state.watch.includes(a.symbol)))
  $('lastPrice').className = 'num ' + cls
  txt('lastPrice', price(a.price))
  $('change').className = 'num ' + cls
  html(
    'change',
    a.price && a.ref
      ? (d ? icon(d > 0 ? 'arrowUp' : 'arrowDown') : '') + change(d) + ' (' + pct(a) + ')'
      : '—',
  )
  for (const [key, p] of [
    ['opening', a.open],
    ['high', a.high],
    ['low', a.low],
    ['reference', a.ref],
  ]) {
    txt(key, price(p))
    $(key).className = stockClass(p, a.ref)
  }
  txt('volume', a.price ? fmt(a.total) : '—')
  const range = $('rangeMeter')
  range.hidden = !hasRange(a) || a.high === a.low
  if (!range.hidden) {
    const percent = Math.round(100 * (a.price - a.low) / (a.high - a.low))
    txt('rangePosition', percent + '%')
    range.style.setProperty('--position', percent + '%')
    range.title = `日內最低 ${price(a.low)} 至最高 ${price(a.high)}，成交價位於區間的 ${percent}%`
  }
  $('quote').dataset.revision = a.revision
  if (!state.config.desktop) {
    const title = `${fullName(a.symbol)}　${price(a.price)} · Super Powers`
    if (document.title !== title) document.title = title
  }
}
function drawWatch(force = false) {
  const now = performance.now()
  if (!force && now < renderWatchAt) return
  renderWatchAt = now + 190
  const list = [...state.watch],
    sort = state.sort
  if (sort) {
    const score = (s) =>
      sort.key === 'symbol'
        ? +s
        : sort.key === 'pct'
          ? diff(state.quotes[s] || {})
          : state.quotes[s]?.price || 0
    list.sort((a, b) => sort.key === 'symbol' ? sort.dir * a.localeCompare(b, 'en') :
      Number(usableTick(state.quotes[b])) - Number(usableTick(state.quotes[a])) ||
      sort.dir * (score(a) - score(b)))
  }
  if (!holding) {
    const template = list
      .map(
        (s) =>
          `<button class="watchRow" data-sym="${s}"><span class="name"><strong>${escape(name(s))}</strong><small>${s}</small></span>${studio.sparksOn ? sparkRow(s) : ''}<span class="num"></span><span class="num pct"></span></button>`,
      )
      .join('')
    html('watchRows', template || empty('按右上角的新增按鈕加入自選股'))
  }
  let up = 0,
    down = 0,
    flat = 0
  for (const row of $('watchRows').children) {
    const s = row.dataset.sym,
      a = state.quotes[s]?.snapshot || state.quotes[s]
    if (!a) continue
    const current = !!(a.price && a.ref)
    if (current) {
      if (a.price > a.ref) up++
      else if (a.price < a.ref) down++
      else flat++
    }
    row.classList.toggle('active', state.symbol === s)
    if (state.symbol === s) row.setAttribute('aria-current', 'true')
    else row.removeAttribute('aria-current')
    const [p, c] = row.querySelectorAll('.num')
    const cls = current ? stockClass(a.price, a.ref) : 'muted'
    const value = current ? price(a.price) : '—',
      percent = current ? pct(a) : a.tickProblem?.includes('等待可用訂閱名額') ? '等名額' : missing(state.config, s) || noDemo(state.config, s) ? '無行情' : '待更新'
    if (p.textContent !== value) p.textContent = value
    if (c.textContent !== percent) c.textContent = percent
    p.className = 'num ' + cls
    c.className = 'num pct ' + cls
    row.title = current ? fullName(s) + (state.quotes[s]?.snapshot ? ' · 快照 ' + time(a.second) : '') : fullName(s) + ' · ' + (a.tickProblem || '等待行情更新')
  }
  const n = up + down + flat
  txt('watchCount', list.length + ' 檔')
  $('watchCount').title = `自選 ${list.length} 檔，目前有 ${n} 檔有效成交`
  html(
    'breadth',
    n ? `<div><span class="up">上漲 <b>${up}</b></span><span>平盤 <b>${flat}</b></span><span class="down">下跌 <b>${down}</b></span></div>${meter(up / n, down / n)}`
      : `<div>${list.length ? '等待有效的自選報價' : '輸入代號或按 ＋ 加入自選'}</div>`,
  )
}
function meter(a, b) {
  return `<span class="meter"><span style="width:${100 * a}%"></span><span style="width:${100 * b}%"></span></span>`
}
function saveWatch() {
  studio.save({ watchlist: [...state.watch] })
  drawWatch(true)
  renderQuote()
}
function toggleWatch(s) {
  const i = state.watch.indexOf(s)
  if (i === -1) state.watch.push(s)
  else state.watch.splice(i, 1)
  saveWatch()
}
function search(edit = false, initial = '') {
  searchProducts(state, studio, edit, toggleWatch, saveWatch, initial)
}

function syncUniverse(quotes) {
  const cfg = state.config
  if (!cfg.products) return
  const codes = Object.keys(quotes)
  if (codes.length === cfg.order.length && cfg.order.every((s) => quotes[s])) return
  const previous = new Set(cfg.order)
  cfg.order = [...cfg.order.filter((s) => quotes[s]), ...codes.filter((s) => !previous.has(s))]
  cfg.catalog.symbols = Object.fromEntries(cfg.order.map((s) => [s, name(s)]))
  studio.updateScope()
  state.labelVersion = (state.labelVersion || 0) + 1
  updateSectors()
}

function updateSectors() {
  const filter = $('sector'), selected = filter.value
  filter.options.length = 1
  for (const value of new Set(state.config.order.map(sector))) filter.add(new Option(value, value))
  filter.value = selected
  if (filter.selectedIndex < 0) filter.selectedIndex = 0
  renderWatchAt = renderRadarAt = 0
  state.historyKey = ''
}

function depth() {
  const b = state.frame.detail,
    a = q()
  const issue = !streamFresh() ? '畫面已中斷' : state.frame.issue || a.bookProblem
  txt('bookTime', b.bookSecond == null ? '' : (issue ? '最後 ' : '') + time(b.bookSecond))
  if (!(b.bids.length || b.asks.length)) {
    html('bookRows', empty(issue || '等待五檔報價'))
    html('pressure', '')
    return
  }
  if (holding) return
  let rows = ''
  if (state.mode === 'depth') {
    const max = Math.max(1, ...[...b.bids, ...b.asks].map((x) => x[1]))
    const cell = (p) =>
      p
        ? canOrder(state.config, state.symbol)
          ? `<button data-px="${p}" class="num ${stockClass(p, a.ref)}" title="帶入委託價 ${price(p)}">${price(p)}</button>`
          : `<span class="num ${stockClass(p, a.ref)}">${price(p)}</span>`
        : '<span>—</span>'
    rows =
      '<div class="bookLabels"><span>買量</span><span>買價</span><span>賣價</span><span>賣量</span></div>'
    for (let i = 0; i < 5; i++) {
      const [bid, bv] = b.bids[i] || [],
        [ask, av] = b.asks[i] || []
      rows += `<div class="level num" style="--bid:${(49 * (bv || 0)) / max}%;--ask:${(49 * (av || 0)) / max}%">
        <span class="buyVol">${fmt(bv)}</span>${cell(bid)}${cell(ask)}<span class="sellVol">${fmt(av)}</span></div>`
    }
  } else {
    rows =
      '<div class="bookLabels ladderHead"><span>買進帶價</span><span>價格</span><span>賣出帶價</span></div>'
    const levels = [...b.asks].reverse().concat(b.bids)
    for (const [px, v] of levels) {
      const bid = px <= a.bid
      rows += `<div class="level ladder ${px === a.price ? 'current' : ''}"><button data-px="${px}" data-way="buy" class="up">買 ${bid ? fmt(v) : ''}</button>
        <span class="num ${stockClass(px, a.ref)}">${price(px)}</span><button data-px="${px}" data-way="sell" class="down">賣 ${bid ? '' : fmt(v)}</button></div>`
    }
  }
  html('bookRows', rows)
  const sum = (arr) => arr.reduce((n, l) => n + l[1], 0)
  const bid = sum(b.bids),
    ask = sum(b.asks),
    ratio = bid / (bid + ask || 1)
  if (!bid && !ask) return html('pressure', empty('無有效掛單量'))
  html(
    'pressure',
    `<div class="bookScope">即時五檔委買賣比 · 掛單量${!bid || !ask ? '（單邊）' : ''}</div>
    <div class="pressureLabels"><span class="up">委買 ${fmt(bid)}　${(ratio * 100).toFixed(1)}%</span>
    <span class="down">${(100 - ratio * 100).toFixed(1)}%　委賣 ${fmt(ask)}</span></div>${meter(ratio, 1 - ratio)}`,
  )
}
function takePrice(p, side) {
  if (!p || !state.frame || !canOrder(state.config, state.symbol)) return
  if (state.type === 'market') setType('limit')
  if (side === 'buy' && condition.value === 'CASH_SELLING') return toast('先賣限賣出，買回請選現股', true)
  if (side) setSide(side)
  $('price').value = entry(p)
  state.priceSeeded = true
  orderSummary()
  toast('已帶入 ' + state.symbol + ' 委託價 ' + price(p))
}
function selectCondition(value, side) {
  condition.value = value
  condition.classList.toggle('credit', value !== 'CASH')
  for (const btn of $('side').querySelectorAll('[data-side]')) {
    btn.textContent = tradeName({condition: value, side: btn.dataset.side})
    btn.disabled = value === 'CASH_SELLING' && btn.dataset.side === 'buy'
  }
  setSide(value === 'CASH_SELLING' ? 'sell' : side)
}
function setSide(side) {
  if (side === 'buy' && condition.value === 'CASH_SELLING') return toast('買回請選現股買進', true)
  state.side = side
  select('side', 'side', side)
  $('submit').classList.toggle('sell', side === 'sell')
  orderSummary()
}
function setTif(tif) {
  state.tif = tif
  select('tif', 'tif', tif)
}
function setType(type) {
  state.type = type
  select('orderType', 'type', type)
  const market = type === 'market'
  for (const el of $('ticket').querySelectorAll('[data-step],[data-link],#price')) el.disabled = market
  $('triggerBox').hidden = type !== 'stop'
  $('trigger').required = type === 'stop'
  $('trigger').disabled = type !== 'stop'
  $('tif').querySelector('[data-tif=ROD]').disabled = market
  if (market && state.tif === 'ROD') setTif('IOC')
  if (market) {
    $('price').value = ''
    $('price').placeholder = '市價'
  } else if (!$('price').value) $('price').value = entry(q().price)
  orderSummary()
}
function orderSummary() {
  if (!state.paper) return
  const by = state.side === 'buy',
    a = q()
  const market = state.type === 'market'
  const p = market ? (!streamFresh() || a.orderReady === false || a.bookProblem ? 0 : by ? a.ask : a.bid) : Math.round($('price').valueAsNumber * 100)
  const quantity = $('qty').valueAsNumber
  const estimate = p * quantity * state.config.lot
  const locked = state.paper.locked
  txt('amountLabel', market ? '依對手首檔估算' : '預估金額・未計費稅')
  txt('amount', Number.isSafeInteger(estimate) && estimate > 0 ? money(estimate) : '—')
  const broker = state.paper.broker
  txt('fundLabel', by ? (broker ? '可買額度' : state.paper.available == null ? '模擬本金限制' : '模擬可用資金') : '可賣張數')
  txt('funds', by ? (broker ? '未取得' : state.paper.available == null ? '未啟用' : money(state.paper.available))
    : !hasInventory() ? '庫存待核對' : (position(state.symbol)?.sellable || 0) + ' 張')
  if (shortPosition(condition.value)) {
    txt('fundLabel', by ? '可回補張數' : '賣出方式')
    txt('funds', by ? (hasInventory() ? (position(state.symbol)?.sellable || 0) + ' 張' : '庫存待核對') :
      condition.value === 'CASH_SELLING' ? '當沖先賣' : '融券賣出')
  }
  if (broker) {
    const first = broker.pending.find(item => item.unknown) || broker.pending[0]
    const pending = first && (first.symbol + ' ' + pendingText(first) +
      (first.unknown ? ' · 結果未明，勿重送' : ' · 待回報') +
      (broker.pending.length > 1 ? '，共 ' + broker.pending.length + ' 筆待核對' : ''))
    const message = broker.issue || pending || (broker.checking && '正在送出') ||
      (broker.message ? broker.message + (broker.inventoryReady ? '' : ' · 庫存待核對') :
        broker.inventoryReady ? '已讀取委託、成交與整張庫存' : '庫存待核對')
    txt('brokerState', streamFresh() ? message : '畫面中斷，請核對券商回報')
  }
  $('lock').disabled = state.paper.version < state.lockVersion || !streamFresh()
  html('lock', icon(locked ? 'lock' : 'unlock') + (locked ? '已鎖定' : '未鎖定'))
  $('lock').classList.toggle('gold', locked)
  $('lock').title = locked ? '解除新單與改價鎖定' : '鎖定新單與改價'
  const ceiling = broker ? broker.limits?.[state.symbol]?.[1] : state.frame?.paperUpper
  const issue = orderIssue() || (condition.value === 'CASH_SELLING' && by ? '先賣僅限賣出' : '') || limitIssue(
    state.config.personal, quantity, market ? ceiling : p,
    state.paper.orderCount, state.config.lot, by && condition.value !== 'SHORT_SELLING' &&
      !(condition.value === 'CASH' && position(state.symbol, 'CASH_SELLING')?.sellable)
      ? state.paper.available : null, market,
  )
  condition.disabled = state.editable
  const waiting = q().orderReady === false && !issue
  $('submit').disabled = Boolean(issue) || waiting || state.editable
  $('submit').title = waiting ? '下單需有近期成交與五檔' : ''
  txt('submit', '預覽' + (broker ? '實單' : '') + tradeName({side: state.side, condition: condition.value}) + '　' + state.symbol)
  const hint = condition.value === 'CASH_SELLING' ? '限當沖，買回請選現股買進' :
    broker ? '確認後送至券商' : condition.value === 'CASH' ? '委託不送至券商' : '全額模擬，不計利息與保證金'
  txt('orderNote', issue || (broker ? '實單' : '本機模擬') + ' · ' + hint)
  $('orderNote').classList.toggle('gold', Boolean(issue))
}
function formIntent() {
  const trigger = state.type === 'stop'
  return {
    op: 'new',
    symbol: state.symbol,
    side: state.side,
    condition: condition.value,
    qty: $('qty').valueAsNumber,
    price: state.type === 'market' ? 0 : readPrice('price'),
    tif: state.tif,
    trigger: trigger ? readPrice('trigger') : 0,
    direction: trigger ? $('triggerDir').value : '',
  }
}
function details(p) {
  if (p.op === 'lock')
    return `<p>${p.locked ? '鎖定後不能新增或改價。已掛出的委託仍會繼續運作，可至委託明細刪單。' : '解除後可新增委託及改價。'}</p>`
  if (p.op === 'cancel_all')
    return (live() ? `<p>本帳號今日追蹤的各類整張委託 · 預計刪除 ${p.items.length} 筆，另有 ${p.skipped} 筆在途單無法控制，未列入。清單可能包含其他工具送出的單。逐筆核對，無法核對時可能只完成部分。</p>` : '') + p.items
      .map((o) => {
        const rule = o.trigger ? '　觸價 ' + (o.direction === 'gte' ? '≥ ' : '≤ ') + price(o.trigger) : ''
        return `<p>${orderName(o)}　${fullName(o.symbol)}　${tradeName(o)} ${o.qty} 張　${o.price ? price(o.price) : '市價'} ${o.tif}${rule}</p>`
      })
      .join('')
  const rows = [
    ['商品', fullName(p.symbol)],
    ['交易類別', condName(p.condition) + '整張'],
    ['方向', tradeName(p), sideTint(p.side)],
  ]
  if (p.id) rows.unshift(['委託編號', orderName(p)])
  if (p.trigger)
    rows.push(['成交觸價條件', (p.direction === 'gte' ? '≥ ' : '≤ ') + price(p.trigger) + ' 元'])
  if (p.before) rows.push(['原限價', price(p.before) + ' 元'])
  rows.push(['價格', p.price ? price(p.price) + ' 元' : '市價'], ['張數', fmt(p.qty) + ' 張'])
  if (p.tif) rows.push(['效期', p.tif])
  if (p.price && p.op !== 'cancel') rows.push(['預估金額（未含費稅）', money(p.price * p.qty * state.config.lot)])
  return facts(rows)
}
async function preview(intent) {
  if (!streamFresh()) throw Error('行情串流中斷，請等候重新連線')
  if (state.editable) return
  state.editable = true
  orderSummary()
  try {
    const { token, plan: p } = await action({ op: 'preview', intent })
    const label = {
      new: tradeName(p),
      cancel: '刪單',
      cancel_all: live() ? '刪除清單內實單' : '全部刪單',
      replace: '改價',
      lock: p.locked ? '鎖定新單' : '解除鎖定',
    }[p.op]
    if (p.op === 'new' && (p.symbol !== state.symbol || p.condition !== condition.value || p.side !== state.side))
      throw Error('商品、交易類別或方向已變更，請重新預覽')
    dialog(
      (live() ? '確認' + (['lock', 'cancel_all'].includes(p.op) ? '' : '實單') : '確認模擬') + label,
      (live() ? `<p class="gold">券商實單 · ${escape(state.config.account)}</p>` : '') + details(p) +
        `<p>${live() ? (p.op === 'lock' ? '只變更本機交易鎖。' : '將送至券商，成交以券商回報為準。') : '僅在本機執行。模擬損益不含手續費與稅。'}預覽 30 秒內有效。</p>
      <div id="modalError" role="alert"></div><div class="actions"><button class="secondary" id="back">返回</button>
      <button id="confirm" class="primary ${p.op === 'new' ? p.side : ''}">確認${label}</button></div>`,
    )
    click('back', () => $('modal').close())
    $('back').focus()
    click('confirm', () =>
      execute(async () => {
        $('confirm').disabled = true
        if (live() && !streamFresh()) throw Error('連線已變更，請核對後重新預覽')
        const result = await action({ op: 'confirm', token })
        if (p.op === 'lock') {
          state.lockVersion = result.version
          orderSummary()
        }
        $('modal').close()
        toast(
          result.queued ? `已排入 ${result.count} 筆實單操作，請核對券商回報` : result.status
            ? `模擬單 #${result.id}　${tradeName(result)}　${statusName(result.status)}　成交 ${result.filled} / ${result.qty} 張`
            : '已' + label + (result.cancelled ? ' ' + result.cancelled.length + ' 筆' : ''),
        )
        if (p.op !== 'lock') {
          view('desk')
          tab('orders')
        }
      }),
    )
  } finally {
    state.editable = false
    orderSummary()
  }
}
function orderAction(key, id) {
  const o = state.paper.orders.find((x) => x.id === Number(id))
  if (!o || !controllable(o)) {
    toast('委託已變動，請核對明細', true)
    return
  }
  if (key === 'cancel') return execute(() => preview({ op: key, id: o.id, rev: o.rev }))
  dialog(
    live() ? '變更實單委託價格' : '變更模擬委託價格',
    `<p>${orderName(o)}　${fullName(o.symbol)}　${tradeName(o)}剩餘 ${o.qty - o.filled} 張</p>
    <label class="formField">新限價（元）<input id="newPrice" type="number" min=".01" step=".01" value="${entry(o.price)}"></label>
    <div id="modalError" role="alert"></div><div class="actions"><button class="primary" id="revise">預覽改價</button></div>`,
  )
  $('newPrice').select()
  click('revise', () => execute(() => preview({ op: 'replace', id: o.id, rev: o.rev, price: readPrice('newPrice') })))
}
function tab(which) {
  state.tab = which
  state.historyKey = ''
  select('tabs', 'tab', which)
  $('historyRows').scrollTop = 0
  $('historyRows').scrollLeft = 0
  historyRows()
}
function historyRows() {
  const p = state.paper,
    f = state.frame
  if (!f || !p) return
  if (holding && hasInventory() && streamFresh() && !f.issue && !q().tickProblem &&
      !p.positions.some(pos => pos.qty && !currentPrice(pos.symbol))) return
  const a = q(),
    marks = p.positions.map((pos) => mark(pos))
  const realized = p.positions.reduce((s, o) => s + o.realized, 0)
  const unreal = marks.includes(null) ? null : marks.reduce((s, n) => s + n, 0)
  const stocks = p.positions.filter((x) => x.qty)
  txt('orderCount', p.orderCount ?? p.orders.length)
  txt('fillCount', p.fillCount)
  txt('posCount', hasInventory() ? stocks.length : '—')
  txt('signalCount', f.steamer.signals.length)
  html(
    'account',
    p.broker ? `<span>券商實單<b class="num">整張</b></span>
    <span class="accountState">${hasInventory() ? '整張庫存' : '庫存待核對'} ${p.broker.inventoryTime || ''}</span>
    <span>未實現估算<b class="num ${tint(unreal)}">${money(hasInventory() ? unreal : null)}</b></span>`
      : `<span>${p.cash == null ? '模擬淨現金流' : '模擬餘額'}<b class="num">${money(p.cash ?? p.cashFlow)}</b></span>
    <span>未實現估算<b class="num ${tint(unreal)}">${money(unreal)}</b></span>
    <span>已實現<b class="num ${tint(realized)}">${money(realized)}</b></span>`,
  )
  $('cancelAll').hidden = state.tab !== 'orders' || !p.orders.some(controllable)
  $('profitOpen').hidden = state.tab !== 'positions' || !p.broker
  $('flowHelp').hidden = state.tab !== 'tape'
  const key = [
    state.tab,
    p.version,
    state.tab === 'tape' ? [a.day, a.revision, a.tickProblem, f.issue, streamFresh()] : '',
    state.tab === 'positions' ? [hasInventory(), marks, stocks.map(s => currentPrice(s.symbol))] : '',
    state.tab === 'signals' ? f.steamer.signals[0]?.noticeId : '',
  ].join('/')
  if (state.historyKey === key) return
  state.historyKey = key
  let content
  if (state.tab === 'tape' && noDemo(state.config, state.symbol)) {
    content = empty('離線未提供此商品的成交資料')
  } else if (state.tab === 'tape') {
    const max = Math.max(1, ...f.detail.tape.map((t) => t[2]))
    content = flowSummary(f.detail, !streamFresh() || a.tickProblem || f.issue) + (f.detail.tape.length
      ? table(
          ['時間', '成交價', '漲跌', '單量', '內外盤估計'],
          f.detail.tape.map(
            ([sec, px, v, side], i) =>
              `<tr><td>${time(sec)}</td><td class="${stockClass(px, a.ref)}">${price(px)}</td><td class="${stockClass(px, a.ref)}">${change(px - a.ref)}</td>
       <td>${fmt(v)}<span class="volBar ${tint(side)}"><b style="width:${Math.max(2, (v / max) * 100)}%"></b></span></td>
       <td class="text ${tint(side)}">${direction(side, f.detail.tapeReasons?.[i])}</td></tr>`,
          ),
        )
      : empty('等待逐筆成交'))
  } else if (state.tab === 'orders') {
    const pending = p.broker?.pending || []
    content = p.orders.length || pending.length
      ? table(
          ['委託', '股票', '方向', '價格', '成交 / 委託', '狀態', '操作'],
          pending.map(o => `<tr class="gold"><td>${o.brokerId || '—'}</td><td>${o.symbol}</td>
            <td>${tradeName(o)}</td><td>${o.price ? price(o.price) : '市價'}</td>
            <td>— / ${fmt(o.qty)}</td><td>${actionName(o.op)}${o.unknown ? '結果未明' : '待回報'}</td>
            <td>請勿重送</td></tr>`).concat(p.orders.map(
            (o) =>
              `<tr><td title="${time(o.second)}">${orderName(o)}</td><td><button data-goto="${o.symbol}">${o.symbol}</button></td>
       <td class="text ${sideTint(o.side)}">${tradeName(o)}</td>
       <td>${o.price ? price(o.price) : '市價'} <small>${o.tif}</small>${o.trigger ? '<br>' + (o.direction === 'gte' ? '≥' : '≤') + price(o.trigger) : ''}</td>
       <td>${o.filled} / ${o.qty}</td><td class="text">${statusName(o.status)}</td><td>${
         controllable(o)
           ? (canReprice(o) ? `<button data-replace="${o.id}">改價</button>` : '') +
             `<button data-cancel="${o.id}" class="danger">刪單</button>`
           : active(o) ? '待核對' : '—'
       }</td></tr>`,
          )),
        )
      : empty(live() ? '尚無本次追蹤商品的整張委託回報' : '尚無模擬委託。從五檔點價，預覽後確認。')
  } else if (state.tab === 'fills') {
    content = p.fills.length
      ? table(
          ['時間', '委託', '股票', '方向', '成交價', '張數'],
          p.fills.map(
            (t) =>
              `<tr><td>${time(t.second)}</td><td>${t.brokerId || '#' + t.order}</td><td><button data-goto="${t.symbol}">${t.symbol}</button></td>
       <td class="text ${sideTint(t.side)}">${tradeName(t)}</td><td>${price(t.price)}</td><td>${t.qty}</td></tr>`,
          ),
        )
      : empty(live() ? '尚無本次追蹤商品的整張成交回報' : '尚無模擬成交。限價需能與對手五檔撮合。')
  } else if (state.tab === 'positions') {
    content = !hasInventory()
      ? empty('庫存待核對' + (p.broker?.inventoryTime ? ' · 上次取得 ' + p.broker.inventoryTime : '') + '，暫停估值及匯出')
      : stocks.length
      ? table(
          ['商品 / 類別', '持有 / 可平倉', '均價', '市價', '未實現估算', '操作'],
          stocks.map(
            (s) =>
              `<tr><td><button data-goto="${s.symbol}">${fullName(s.symbol)}</button> · ${condName(s.condition)}</td><td>${s.qty} / ${s.sellable ?? '—'}</td><td>${s.cost == null ? '—' : (s.cost / s.qty / state.config.lot / 100).toFixed(2)}</td>
       <td>${price(currentPrice(s.symbol))}</td><td class="${tint(mark(s))}">${money(mark(s))}</td>
       <td><button data-exit="${s.symbol}" data-cond="${s.condition || 'CASH'}" ${s.sellable && canOrder(state.config, s.symbol) ? '' : 'disabled'}>${canOrder(state.config, s.symbol) ? shortPosition(s.condition) ? '帶入買回' : '帶入賣單' : '僅看盤'}</button></td></tr>`,
          ),
        )
      : empty(live() ? (p.broker.inventoryReady ? '目前沒有可顯示的整張庫存' : '庫存待核對') : '目前沒有模擬庫存')
  } else {
    content = signalsTable(f.steamer.signals)
  }
  const caption = ledgerScope(state.tab, p)
  html('historyRows', (caption ? '<div class="dataScope">' + caption + '</div>' : '') + content)
  $('export').disabled = !$('historyRows').querySelector('tbody tr')
}

function profitDialog() {
  dialog('今日已實現損益', `
    <p>${escape(state.config.account)} · 本次連線曾追蹤的商品 · 新臺幣</p>
    <p>列出券商回傳的現股及現股當沖彙總，含已出清商品。數量以股為單位，可能含零股。每列採券商損益 NETPL，未套用自設成本。</p>
    <p class="gold">手動查詢會共用帳務連線，等候期間可能延遲其他視窗的下單及刪改單，逾時的委託不會送出。</p>
    <div class="actions"><button id="readProfit" class="secondary">向券商查詢今日損益</button></div>
    <div id="profitResult" aria-live="polite"></div>`, true)
  const button = $('readProfit'), result = $('profitResult')
  button.onclick = async () => {
    if (button.disabled) return
    if (!streamFresh() || state.frame.issue || state.paper.broker.issue) {
      result.textContent = '連線或帳務待核對，未查詢損益'
      return
    }
    button.disabled = true
    result.textContent = '查詢中…'
    try {
      const data = await action({}, '/api/realized')
      if (!$('modal').open || !result.isConnected) return
      result.innerHTML = `<p>${ymd(data.day)}　${escape(data.at)} 取得 · 不自動更新</p>` +
        (data.rows.length ? table(['商品', '類別', '成交股數', '已實現損益（元）'], data.rows.map(r =>
          `<tr><td>${fullName(r.symbol)}</td><td>${r.kind === 'W' ? '現股當沖' : '現股'}</td>
           <td>${fmt(r.shares)}</td><td class="${tint(r.net)}">${(r.net / 100).toLocaleString('zh-TW', {maximumFractionDigits: 2})}</td></tr>`
        )) : empty('本次查詢沒有符合範圍的資料'))
    } catch (error) {
      result.textContent = error.message
    } finally {
      button.disabled = false
    }
  }
}

function view(which, button) {
  if (state.view !== which) {
    // Only acknowledge an explicit tab change, never startup or a workspace restore.
    $('views').toggleAttribute('data-sweep', button?.dataset?.view === which)
    studio.save({ view: which })
  }
  state.view = which
  desktopTitle()
  for (const name of ['desk', 'radar', 'cards']) $(name).hidden = which !== name
  select('views', 'view', which)
  if (which === 'cards') resetCard()
  if (which !== 'desk') expand(false)
  studio.changeView()
  renderRadarAt = 0
  renderSoon()
}
function radar(force = false) {
  if (holding || (!force && performance.now() < renderRadarAt)) return
  renderRadarAt = performance.now() + 350
  const group = $('sector').value
  const universe = Object.values(state.quotes).filter((a) => !group || sector(a.symbol) === group)
  const rows = streamFresh() && !state.frame.issue
    ? universe.filter(state.rank === 'range' ? hasRange : usableTick) : []
  const range = (a) => ((a.high - a.low) / a.ref) * 100
  const score = { up: diff, down: (a) => -diff(a), qty: (a) => a.total, range }[state.rank]
  rows.sort((a, b) => score(b) - score(a) || a.symbol.localeCompare(b.symbol))
  txt('scope', `${state.config.source === 'demo' ? '合成' : '訂閱'}股 · 有效 ${rows.length}/${universe.length} 檔 · 略過 ${universe.length - rows.length} 檔${state.rank === 'range' ? '（須有當日高低）' : ''}`)
  html(
    'rankRows',
    rows.length
      ? table(
          ['排名', '商品', '成交價', '漲跌幅', '振幅', '當日累計量'],
          rows.map(
            (a, i) =>
              `<tr data-ranksym="${a.symbol}"><td>${i + 1}</td><td><button>${fullName(a.symbol)}</button></td>
    <td class="${tint(diff(a))}">${price(a.price)}</td><td class="${tint(diff(a))}">${pct(a)}</td>
    <td>${hasRange(a) ? range(a).toFixed(2) + '%' : '—'}</td><td>${fmt(a.total)}</td></tr>`,
          ),
        )
      : empty('沒有符合條件的有效行情'),
  )
}
function signalsTable(signals) {
  return signals.length
    ? table(
        ['時間', '股票', '卡片', '觸發價', '累計量', '回放'],
        signals.map(
          (s) =>
            `<tr><td>${time(s.second)}</td><td><button data-goto="${s.symbol}">${fullName(s.symbol)}</button></td>
      <td class="text">#${s.id} ${cardNames[s.card]}</td><td>${price(s.price)}</td><td>${fmt(s.total)}</td>
      <td>${s.replayId ? `<button data-replay="${s.replayId}">回放</button>` : s.replayId === null ? '未存入' : '未錄製'}</td></tr>`,
        ),
      )
    : empty('尚無訊號。到 Steamer 啟用條件卡後，從下一筆有效成交開始監控。')
}
function editSavedCard(rule) {
  if (!state.config.symbols[rule.symbol] || missing(state.config, rule.symbol) || noDemo(state.config, rule.symbol))
    return toast('本窗未提供這個商品，請先核對自選股與行情來源。', true)
  if (state.symbol !== rule.symbol) connect(rule.symbol)
  $('kind').value = rule.card
  resetCard()
  prefilledSymbol = rule.symbol
  $('threshold').value = rule.threshold
  $('dir').value = rule.direction
  if (rule.activation) $('activation').value = rule.activation
  if (rule.cooldown) $('cooldown').value = rule.cooldown
  $('recordSignal').checked = false
  $('recordSignal').onchange()
  $('threshold').focus()
  toast('已套用條件。請確認後按「儲存並啟用」。')
}
function resetCard() {
  prefilledSymbol = null
  const kind = $('kind').value
  const trail = ['TW-C06', 'TW-C07'].includes(kind)
  const recurring = kind === 'TW-C23'
  $('cooldownLabel').hidden = $('cooldown').disabled = !recurring
  $('cooldown').required = recurring
  $('recordSignal').disabled = recurring
  if (recurring) {
    $('recordSignal').checked = false
    $('recordSignal').onchange()
  }
  $('dirLabel').hidden = trail
  $('activationLabel').hidden = !trail
  $('activation').required = trail
  $('activation').value = entry(q().price)
  const base = q().price || 0
  const val = {
    'TW-C01': entry(base),
    'TW-C02': String((q().total || 0) + 100),
    'TW-C03': '2',
    'TW-C06': entry(stepFor(base) * 2),
    'TW-C07': '1',
    'TW-C23': entry(base),
  }[kind]
  $('threshold').value = val
  $('threshold').step = kind === 'TW-C02' ? '1' : '0.0001'
  txt(
    'unit',
    {
      'TW-C01': '門檻（元）',
      'TW-C02': '累計量',
      'TW-C03': '漲跌幅（%）',
      'TW-C06': '回落（元）',
      'TW-C07': '回落（%）',
      'TW-C23': '門檻（元）',
    }[kind],
  )
  txt(
    'cardExplain',
    `${fullName(state.symbol)}　${recurring ? '到價後持續監控。間隔結束後，下一筆符合條件的成交會再次通知。只保留通知，不錄製。'
      : trail ? '達啟動價後，從最高成交價向下計算回落幅度。單次觸發。' : '自下一筆有效成交開始判斷，觸發一次後停止。'}`,
  )
}
function cardCondition(card, c) {
  return c.activation
    ? `啟動 ${escape(c.activation)} 元，回落 ${escape(c.threshold)} ${card === 'TW-C06' ? '元' : '%'}`
    : (c.direction === 'gte' ? '≥ ' : '≤ ') + escape(c.threshold) +
      ({ 'TW-C01': ' 元', 'TW-C02': ' 張', 'TW-C03': '%', 'TW-C23': ' 元' }[card] || '') +
      (card === 'TW-C23' ? ' · 間隔 ' + escape(c.cooldown) + ' 秒' : '')
}
function drawCards() {
  const p = state.frame.steamer
  txt('plugState', p.available ? '外掛已載入' : '未載入')
  $('plugState').classList.toggle('gold', !p.available)
  txt(
    'plugNote',
    p.available
      ? '規則與觸發時的成交摘要保留在本機。切換股票會繼續監控，重開程式後需重新啟用。'
      : p.reason + '。請參閱專案說明，其他功能仍可使用。',
  )
  $('cardForm').hidden = $('cardExplain').hidden = !p.available
  $('shareOption').hidden = $('recordOption').hidden = !p.available || $('kind').value === 'TW-C23'
  const unavailable = noDemo(state.config, state.symbol) || missing(state.config, state.symbol)
  $('arm').disabled = Boolean(unavailable || state.frame.issue || !streamFresh())
  if (unavailable) txt('cardExplain', fullName(state.symbol) + ' 目前無行情，請選擇其他商品。')
  txt(
    'cardQueue',
    `待處理 ${p.queued}　遺漏 ${p.dropped}${p.archiveErrors ? '　回放未寫入 ' + p.archiveErrors : ''}`,
  )
  if (!holding)
    html(
      'rules',
      p.rules
        .map((r) => {
          const desc = cardCondition(r.card, r.config)
          const status = { armed: '監控中', paused: '已暫停', fired: '已觸發' }[r.state] +
            (r.card === 'TW-C23' ? ' · ' + r.triggers + ' 次' : '')
          return `<div class="rule"><span><b>${fullName(r.symbol)}</b><small>#${r.id}　${r.card}　${cardNames[r.card]}</small></span>
      <span>${desc}<small>${r.record ? (r.mcpRead ? '錄製供 MCP 讀取 · ' : '僅本機錄製 · ') : ''}判斷 ${fmt(r.count)} 筆　${time(r.last)}</small></span>
      <span class="${r.state === 'armed' ? 'accent' : 'gold'}">${status}<small>${escape(r.reason || state.quotes[r.symbol]?.problem || '')}</small></span>
      <button data-remove="${r.id}" class="only-icon" title="移除訊號卡" aria-label="移除訊號卡 #${r.id}">${icon('trash')}</button></div>`
        })
        .join('') || empty('尚未啟用條件卡'),
    )
}
function metrics() {
  const f = state.frame
  if (!f) return
  const s = f.stats,
    l = s.latency,
    a = q(),
    plugin = f.steamer
  const ms = (t) => (t == null ? '—' : fmt(t) + ' ms')
  const percentile = (n) => (n == null ? '—' : (n / 1000).toFixed(3) + ' ms')
  html(
    'metrics',
    facts([
      ['資料來源', sources[f.source]],
      ...(f.source === 'demo' ? [] : [['工作台校時', streamFresh() ? clockReading(f.marketClock).label : '狀態待更新']]),
      ['本次看盤', state.config.order.length + ' 檔'],
      ...(s.subscriptions ? [
        ['已送訂閱 / 工作台上限', s.subscriptions.requested + ' / ' + s.subscriptions.capacity + ' 檔'],
        ['各連線檔數', s.subscriptions.lines.join(' ＋ ')],
        ['已收逐筆 / 五檔', s.subscriptions.ticks + ' / ' + s.subscriptions.books + ' 檔'],
        ['等候名額', s.subscriptions.waiting + ' 檔'],
      ] : []),
      ...(state.config.products ? [['可搜尋商品', fmt(Object.keys(state.config.symbols).length) + ' 檔']] : []),
      ['最新成交 / 五檔距接收', ms(a.tickAge) + ' / ' + ms(a.bookAge)],
      ['已套用 / 秒', fmt(s.rate)],
      ['累計套用 / 忽略 / 異常', [s.received, s.ignored, s.invalid].map(fmt).join(' / ')],
      ['引擎 P50 / P95 / P99', [l.p50, l.p95, l.p99].map(percentile).join(' / '), 'mono'],
      ['樣本數 / 最慢', fmt(l.n) + ' / ' + percentile(l.max)],
      ['行情佇列峰值 / 容量', fmt(s.peak) + ' / ' + fmt(s.capacity)],
      ['行情遺漏 / 訊號遺漏', fmt(s.dropped) + ' / ' + fmt(plugin.dropped)],
      ['此分頁跳過的畫面', fmt(state.skipped)],
      ['此分頁重新同步', fmt(state.resyncs) + (state.slow ? ' 次，畫面降至每秒 5 次' : ' 次')],
      ['Steamer', plugin.available ? '已載入' : escape(plugin.reason)],
    ]) +
      (f.source === 'demo' ? '' : '<h3>工作台校時</h3><p>' +
        (streamFresh() ? escape(clockReading(f.marketClock).detail) : '等待工作台重新連線。') +
        '僅校正行情檢查與帳務日期時間，不會修改 Windows。上方時鐘保留最新成交時間。</p>' +
        '<p>至少兩個時間來源一致才套用。每 30 分鐘重查，失敗後每 5 分鐘重試，最多沿用 2 小時。校時無法補回延遲或遺漏的行情。</p>') +
      `<p>引擎延遲從本機接收回呼或建立合成事件算到更新內部狀態，包含排隊時間。畫面每秒最多 20 次，不計入券商傳輸或下單時間。</p>
    <p>本次帳本與訊號卡會在關閉後清空。可從設定另存歷史快照，已錄製的回放片段也會保留。SDK 模式顯示回呼原始量。滾動內外盤比僅估算最近 50 筆實收成交，未回補開盤至訂閱前的資料。</p>` +
      (f.source === 'demo'
        ? ''
        : '<h3>加值即時行情 · 整股</h3><p>各組、視窗、部位共用訂閱。已送訂閱不代表已取得行情。保留最後收到的報價與時間，下單另行檢查即時成交和五檔。</p>' +
          table(
            ['商品', '逐筆距今', '五檔距今', '狀態'],
            state.config.order.map((code) => {
              const row = f.quotes[code]
              const note = f.issue || row.problem || '已收到逐筆與五檔'
              return `<tr><td>${code}</td><td>${ms(row.tickAge)}</td><td>${ms(row.bookAge)}</td><td class="text">${escape(note)}</td></tr>`
            }),
          )) +
      (f.events.length
        ? '<h3>連線紀錄</h3>' +
          f.events
            .map(([ms, msg]) => `<p>${new Date(ms).toLocaleTimeString('zh-TW')}　${escape(msg)}</p>`)
            .join('')
        : ''),
  )
}
function diagnostics() {
  dialog('行情與效能', '<div id="metrics">等待連線</div>', true)
  metrics()
}
function shortcuts() {
  dialog(
    '鍵盤與圖表',
    facts([
      ['搜尋商品', '直接輸入代號，或按 <kbd>Ctrl</kbd> + <kbd>K</kbd>、<kbd>/</kbd>'],
      ['選擇搜尋結果', '<kbd>↑</kbd> <kbd>↓</kbd> 選擇，<kbd>Enter</kbd> 切換'],
      ['快速指令盤', '<kbd>Ctrl</kbd> + <kbd>P</kbd>，可輸入 A 2330'],
      ['工作區圖表同步對時', '移動滑鼠或聚焦圖表後按 <kbd>←</kbd> <kbd>→</kbd>'],
      ...(state.config.desktop ? [
        ['新增共用引擎視窗', '<kbd>Ctrl</kbd> + <kbd>N</kbd>'],
        ['開啟視窗清單', '<kbd>F6</kbd>，可固定或收合導覽列'],
        ['切換至下一個／上一個視窗', '<kbd>Ctrl</kbd> + <kbd>Tab</kbd>，加 <kbd>Shift</kbd> 反向切換'],
      ] : []),
      ['面板庫搜尋', '<kbd>↑</kbd> / <kbd>↓</kbd> 選擇，<kbd>Enter</kbd> 加入'],
      ['切換買進 / 賣出', '<kbd>B</kbd> / <kbd>S</kbd>'],
      ['自選上一檔 / 下一檔', '<kbd>↑</kbd> / <kbd>↓</kbd>'],
      ['取消圖表工具或離開放大', '<kbd>Esc</kbd>'],
      ['縮放或平移圖表', '滑鼠滾輪或左右拖曳'],
      ['圖上改價', '上下拖曳限價單標籤，放開後預覽'],
      ['聚焦圖表後選價', '<kbd>←</kbd> <kbd>→</kbd> 選棒，<kbd>Enter</kbd> 帶入收盤價'],
    ]) + '<p>交易快捷鍵只能選擇與填入，交易台送出前會列出操作內容。</p>',
  )
}
function applyLabels(labels) {
  if (!labels) return
  let changed = false
  for (const s of state.config.order) {
    if (state.config.products && !labels[s]?.[0]) continue
    const row = labels[s] || ['', '未分類']
    const prev = state.config.symbols[s]
    if (!prev || (row[0] === prev[0] && row[1] === prev[1])) continue
    state.config.symbols[s] = row
    state.config.catalog.symbols[s] = row[0] || s
    changed = true
  }
  if (!changed) return
  state.labelVersion = (state.labelVersion || 0) + 1
  txt('stockName', name(state.symbol))
  updateSectors()
}

function receiveLimits(value) {
  if (!value || value.revision < state.config.personal.revision) return
  state.config.personal = value
  const caption = limitSummary(value)
  $('ruleSummary').hidden = !caption
  txt('ruleSummary', '個人限制 · ' + caption)
  if ($('settingsLimits')) txt('settingsLimits', caption || '未啟用')
  const form = $('limitForm')
  if (form && Number(form.dataset.revision) < value.revision) {
    $('saveLimits').disabled = true
    txt('modalError', '個人限制已更新，請重新載入後編輯')
    $('reloadLimits').hidden = false
  }
}

function editLimits() {
  const saved = state.config.personal
  const draft = state.config.portable?.draft || {}
  const rows = [
    ['lots', '單筆張數上限', '張', 20],
    ['amount', '單筆名目金額上限', '元', 2000000],
  ]
  if (!live()) rows.push(['orders', '本次模擬新單上限', '筆', 500], ['capital', '模擬本金上限', '元', 50000000])
  const controls = rows.map(([key, title, unit, example]) => `
    <div class="limitRow">
      <label><input id="use-${key}" type="checkbox" ${saved[key] == null ? '' : 'checked'}>${title}</label>
      <input id="cap-${key}" type="number" min="1" step="1" inputmode="numeric" required
        aria-label="${title}（${unit}）" placeholder="例 ${example}" value="${saved[key] ?? draft[key] ?? ''}" ${saved[key] == null ? 'disabled' : ''}>
      <span>${unit}</span>
    </div>`).join('')
  dialog('個人下單限制', `
    <p><b>${sources[state.config.source]} · ${modeName()}</b> ${escape(state.config.account || '')}</p>
    <p>各項預設關閉。勾選、填寫數值並儲存才會生效。交易台與所有閃電窗共用，免確認也會檢查。</p>
    ${rows.some(([k]) => saved[k] == null && draft[k]) ? '<p class="gold">灰色欄位帶入換機檔數值，尚未啟用。</p>' : ''}
    <form id="limitForm" data-revision="${saved.revision}">${controls}
      <p>買賣新單按委託張數，改價按未成交張數。限價按委託價，市價按${live() ? '當日價格上界' : '模擬價格上界'}計算。金額為每股價 × 張數 × 1,000，未含費稅。刪單、減量及已掛出委託不受新限制影響。</p>
      ${live() ? '' : '<p>模擬新單包含已成交、已取消的單，重啟後重新計數。啟用本金限制才檢查本金加上本次淨現金流、扣除未成交買單預留的可用金額。未啟用時只記錄現金流，賣出仍須有庫存。</p>'}
      <p>${state.config.savesLimits ? '此機依行情來源、下單模式及所選帳號分開儲存。' : '這次只會套用於目前工作階段。'}變更後，未確認的新單與改價需要重新預覽。</p>
      <div id="modalError" role="alert"></div>
      <div class="actions"><button type="button" class="secondary" id="backSettings">返回</button>
        <button type="button" class="secondary" id="reloadLimits" hidden>重新載入</button>
        <button type="submit" class="primary" id="saveLimits">儲存限制</button></div>
    </form>`, true)
  const form = $('limitForm')
  for (const [key] of rows) {
    const toggle = $('use-' + key), field = $('cap-' + key)
    toggle.onchange = () => {
      field.disabled = !toggle.checked
      if (toggle.checked) field.select()
    }
  }
  click('backSettings', settings)
  click('reloadLimits', editLimits)
  form.onsubmit = async (ev) => {
    ev.preventDefault()
    if ($('saveLimits').disabled) return
    const data = {revision: saved.revision, lots: null, amount: null, orders: null, capital: null}
    for (const [key, label] of rows) {
      if (!$('use-' + key).checked) continue
      const n = $('cap-' + key).valueAsNumber
      if (!Number.isSafeInteger(n) || n < 1) return txt('modalError', label + '請填正整數')
      data[key] = n
    }
    $('saveLimits').disabled = true
    try {
      const next = await action(data, '/api/limits')
      if (form.isConnected) $('modal').close()
      receiveLimits(next)
      orderSummary()
      toast('個人限制 · ' + (limitSummary(next) || '全部關閉'))
    } catch (error) {
      if (!form.isConnected) return toast(error.message, true)
      txt('modalError', error.message)
      $('saveLimits').disabled = state.config.personal.revision !== saved.revision
    }
  }
}
function settings() {
  dialog(
    '工作台設定',
    `<div class="themeChoice" role="group" aria-label="工作台主題">
      <button data-theme-name="dark">暗色 · 電光藍</button>
      <button data-theme-name="light">亮色 · 競速紅</button>
    </div><p>${sources[state.config.source]} · ${live() ? '券商實單，顯示可辨識的整張庫存。' : '所有委託只在本機模擬。'}每張 ${fmt(state.config.lot)} 股。</p>
    ${state.config.desktop && state.config.source !== 'demo' ? '<button class="choice" id="loginLog"><b>本次登入紀錄</b><span>登入、選帳與補檔訊息</span> ›</button>' : ''}
    <button class="choice" id="editLimits"><b>個人下單限制</b><span id="settingsLimits">${limitSummary(state.config.personal) || '未啟用'}</span> ›</button>
    <button class="choice" id="moveLocal"><b>本機資料與換機</b><span>匯出、匯入與歷史快照</span> ›</button>
    <p>自選股會自動儲存在本機。離線與正式行情各自保留清單，正式行情的模擬與實單共用清單。各視窗可有不同版面與自選順序。</p>
    <div class="actions"><button id="defaults" class="secondary">還原交易台尺寸</button><button id="showKeys" class="secondary">快捷鍵</button><button id="undoAny" class="secondary" ${studio.canUndo ? '' : 'disabled'}>復原版面變更</button></div>
    ${state.config.desktop ? '<h3>共用引擎</h3><p>所有視窗共用一次登入、行情、帳本、速度和訊號。其他視窗會繼續運作。關閉最後一個視窗時，會先詢問是否退出程式。</p><button class="secondary" id="shutdown">關閉目前視窗</button>' : '<h3>關閉工作台</h3><p>所有分頁將停止更新，模擬委託、持倉與訊號會清空。SuperPy 模式會一併取消訂閱並登出。工作台不會取消或修改券商端委託。</p><button class="secondary danger" id="shutdown">關閉本機服務…</button>'}`,
  )
  markTheme()
  if ($('loginLog')) click('loginLog', () => execute(() => action({ op: 'loginLog' }, '/api/windows')))
  click('editLimits', editLimits)
  click('moveLocal', () => openTransfer(state, settings))
  click('defaults', () => {
    store.set('layout', {})
    layout()
    chart.reset()
    $('modal').close()
  })
  click('showKeys', shortcuts)
  click('undoAny', async () => {
    if (await studio.write({ op: 'undo' })) $('modal').close()
  })
  click('shutdown', () => {
    if (state.config.desktop) {
      $('modal').close()
      execute(() => action({ op: 'shutdown' }))
      return
    }
    dialog(
      '是否退出程式？',
      `<p>所有分頁將停止更新。工作台會登出、關閉引擎並清空本機模擬紀錄，不會送出刪單、改單或平倉指令。</p>
      <div id="modalError" role="alert"></div><div class="actions"><button id="keep" class="secondary">取消</button>
      <button id="stop" class="secondary danger">是</button></div>`,
    )
    click('keep', settings)
    click('stop', () =>
      execute(async () => {
        await action({ op: 'shutdown' })
        state.stopped = true
        state.connected = false
        stream.close()
        $('modal').close()
        drawStatus()
        orderSummary()
      }),
    )
  })
}
function layout() {
  const saved = store.get('layout', {})
  const root = document.documentElement
  const small = innerWidth <= 900
  for (const [key, max] of [
    ['left', innerWidth * 0.26],
    ['right', innerWidth * 0.3],
    ['bottom', innerHeight * 0.43],
  ]) {
    const min = { left: 220, right: 270, bottom: 145 }[key]
    root.style.removeProperty('--' + key)
    if (!small && Number.isFinite(saved[key]))
      root.style.setProperty('--' + key, Math.max(min, Math.min(max, saved[key])) + 'px')
  }
}
function bindSplit(key, target) {
  const el = $(key + 'Split'),
    y = key === 'bottom',
    sign = key === 'left' ? 1 : -1
  const size = () => (y ? $(target).offsetHeight : $(target).offsetWidth)
  const axis = (e) => (y ? e.clientY : e.clientX)
  let grip = null
  const adjust = (val) => {
    const saved = store.get('layout', {})
    saved[key] = val
    store.set('layout', saved)
    layout()
    el.setAttribute('aria-valuenow', String(size()))
  }
  el.onpointerdown = (e) => {
    grip = [axis(e), size()]
    el.setPointerCapture(e.pointerId)
    el.classList.add('drag')
  }
  el.onpointermove = (e) => {
    if (grip) adjust(grip[1] + sign * (axis(e) - grip[0]))
  }
  el.onlostpointercapture = () => {
    grip = null
    el.classList.remove('drag')
  }
  el.onkeydown = (e) => {
    const d = (y ? { ArrowUp: -1, ArrowDown: 1 } : { ArrowLeft: -1, ArrowRight: 1 })[e.key]
    if (d) {
      e.preventDefault()
      e.stopPropagation()
      adjust(size() + d * sign * 12)
    }
  }
}
function expand(yes) {
  document.body.classList.toggle('large', yes)
  html('expand', icon(yes ? 'reduce' : 'expand'))
  $('expand').title = yes ? '還原圖表' : '放大圖表'
  $('expand').setAttribute('aria-label', $('expand').title)
  chart.paint()
}
function ledgerScope(tab, p) {
  if (tab === 'positions') return (p.broker ? '本帳號可辨識的整張庫存' : '本機模擬') + ' · 未實現估算未另計費稅'
  if (tab === 'orders') {
    if (p.broker) {
      const [total, attempted] = p.broker.batch || []
      return '本帳號今日追蹤的整張委託 · 已重建 ' + p.orders.length + ' 筆 · 待核對 ' + p.broker.pending.length + ' 筆不匯出' +
        (total ? ` · 上次批次嘗試 ${attempted}/${total} 筆，未送出 ${total - attempted} 筆，結果以回報為準` : '')
    }
    if (p.orderCount > p.orders.length) return '本次共 ' + fmt(p.orderCount) + ' 筆 · 僅列在途與最近 ' + p.closedHistory + ' 筆結束委託'
  }
  if (tab === 'fills') {
    if (p.broker) return '本帳號今日追蹤的整張委託 · 時間為回報時間'
    if (p.fillCount > p.fills.length) return '本次共 ' + fmt(p.fillCount) + ' 筆 · 僅列最近 ' + p.fills.length + ' 筆成交'
  }
  return ''
}
function exportCSV() {
  if (!state.frame || !state.paper) return
  if (state.tab === 'positions' && !hasInventory()) return toast('庫存待核對，暫停匯出', true)
  const ledger = state.paper
  const batch = {
    orders: () => [
      [
        '日期',
        '時間',
        '委託編號',
        '股票',
        '交易類別',
        '買賣別',
        '每股委託價',
        '委託張數',
        '成交張數',
        '效期',
        '狀態',
        '成交金額',
        '觸發條件',
        '觸發價',
      ],
      ...ledger.orders.map((o) => [
        o.day,
        time(o.second),
        o.brokerId || o.id,
        o.symbol,
        condName(o.condition),
        sideName(o.side),
        entry(o.price) || '市價',
        o.qty,
        o.filled,
        o.tif,
        statusName(o.status),
        o.value == null ? '' : o.value / 100,
        o.trigger ? (o.direction === 'gte' ? '大於等於' : '小於等於') : '',
        entry(o.trigger),
      ]),
    ],
    fills: () => [
      ['日期', '時間', '成交編號', '委託編號', '股票', '交易類別', '買賣別', '成交價', '張數', '成交金額'],
      ...ledger.fills.map((f) => [
        f.day,
        time(f.second),
        f.execution || f.id,
        f.brokerId || f.order,
        f.symbol,
        condName(f.condition),
        sideName(f.side),
        entry(f.price),
        f.qty,
        (f.qty * f.price * state.config.lot) / 100,
      ]),
    ],
    positions: () => [
      ['股票', '交易類別', '持有張數', '可平倉張數', '庫存成本', '有效成交價', '未實現估算（未另計費稅）',
        ...(ledger.broker ? ['庫存取得時間'] : ['模擬已實現損益'])],
      ...ledger.positions.map((p) => [
        p.symbol,
        condName(p.condition),
        p.qty,
        p.sellable ?? '',
        p.cost == null ? '' : p.cost / 100,
        entry(currentPrice(p.symbol)),
        mark(p) === null ? '' : mark(p) / 100,
        ledger.broker ? ledger.broker.inventoryTime : p.realized / 100,
      ]),
    ],
    tape: () => [
      ['日期', '時間', '股票', '成交價', '單量', '逐筆內外盤估計'],
      ...state.frame.detail.tape.map(([sec, p, v, side], i) => [
        q().day,
        time(sec),
        state.symbol,
        entry(p),
        v,
        direction(side, state.frame.detail.tapeReasons?.[i]),
      ]),
    ],
    signals: () => [
      ['日期', '時間', '股票', '編號', '卡片', '成交價', '累計量', '門檻', '啟動價'],
      ...state.frame.steamer.signals.map((s) => [
        s.day,
        time(s.second),
        s.symbol,
        s.id,
        s.card,
        entry(s.price),
        s.total,
        s.config.threshold,
        s.config.activation || '',
      ]),
    ],
  }[state.tab]()
  const scope = state.tab === 'tape' ? tapeScope(state.frame.detail) : ledgerScope(state.tab, ledger)
  const lines = batch.map((row, i) =>
    [i ? sources[state.config.source] : '行情來源', i ? modeName() : '執行環境', ...row, i ? scope : '資料範圍']
      .map((value) => '"' + String(value).replaceAll('"', '""') + '"')
      .join(','),
  )
  const url = URL.createObjectURL(
    new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }),
  )
  const a = document.createElement('a')
  a.href = url
  a.download = `super-powers-${state.config.execution}-${state.config.source === 'demo' ? 'demo' : 'quotes'}-${state.tab}-${q().day}.csv`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
function render() {
  if (!state.frame || !state.paper) return
  drawStatus()
  if (state.view === 'studio') {
    if (live()) orderSummary()
    studio.render()
    return
  }
  drawWatch()
  renderQuote()
  depth()
  orderSummary()
  const count = state.frame.steamer.rules.filter((r) => r.state === 'armed').length
  txt('cardCount', count || '')
  if (state.view === 'desk') {
    renderChart()
    historyRows()
  } else if (state.view === 'cards') drawCards()
  else radar()
}

function applyDeskChart(info, current, revision) {
  const interval = current.deskInterval ?? 1
  chart.renderRevision = revision
  chart.showMA = !info.recipe
  chart.recipe = info.recipe && (info.recipe.overlays.length || info.recipe.panes.length) ? info.recipe : null
  const averages = info.items.some(i => i.kind === 'sma' && i.visible)
  $('averages').classList.toggle('on', averages)
  $('averages').setAttribute('aria-pressed', String(averages))
  select('intervals', 'min', String(interval))
  state.chartKey = ''
  if (state.frame) renderChart(interval)
  else chart.interval = interval
}
function renderChart(interval = chart.interval) {
  const quote = q()
  const day = syncDates(state.symbol, quote)
  const history = seriesFor(state.symbol)
  const key = [state.symbol, quote.day, quote.revision, quote.chartMinute, state.paper.version,
    history?.revision, interval, day, quote.tickProblem, streamFresh(), state.frame.issue].join('/')
  if (key === state.chartKey) return
  const view = chartSeries(state.bars, quote, history, day)
  const paused = (quote.tickProblem && !quote.chartActive && quote.price) || !streamFresh() || state.frame.issue
  let label = noDemo(state.config, state.symbol) ? '此商品未提供合成行情' :
    (paused ? '暫停更新 · ' : '') + barScope(state.frame.detail, true)
  if (view.quote.multiDay) {
    const date = bar => chartDate(view.quote.day, bar[0])
    label = date(view.bars[0]) + ' – ' + date(view.bars.at(-1)) + ' · 省略休市時段 · 僅供檢視' +
      (view.incomplete ? ' · 部分時段缺資料' : '')
  } else if (view.archive) label = '歷史分 K · ' + view.loaded + ' 根 · 僅供檢視'
  else if (view.loaded) {
    label = '當日回補 ' + view.loaded + ' 根' + (view.incomplete ? ' · 部分時段缺資料' : '') +
      (quote.price ? ' · ' + label : ' · 等待即時成交')
  } else if (history?.complete && !history.days[history.today]) {
    label += history.restricted ? ' · 回補權限受限' : ' · 暫無當日回補'
  }
  $('chartInfo').classList.toggle('archive', !!view.archive)
  const studiesOn = !!chart.recipe && interval !== 0
  $('indicators').classList.toggle('on', studiesOn)
  $('indicators').setAttribute('aria-pressed', String(studiesOn))
  $('legend').classList.toggle('withStudies', studiesOn)
  $('chartScope').title = label
  txt('chartScope', label)
  $('pick').disabled = !canOrder(state.config, state.symbol) || !!view.quote.displayOnly
  if (view.quote.displayOnly) cancelDrag()
  chart.update(state.symbol, view.bars, view.quote,
    view.quote.displayOnly ? [] : state.paper.orders.filter(o => o.symbol === state.symbol && active(o)), interval)
  state.chartKey = key
}

let orderDrag = null
function drawLevels(markers) {
  if (orderDrag) return
  html(
    'openLevels',
    markers
      .map(({ order: o, p, y }) => {
        const canMove = canReprice(o)
        const desc = (o.status === 'waiting' ? '觸價' : tradeName(o)) + ' ' + orderName(o) + ' · ' + price(p)
        return `<div class="workingLine ${sideTint(o.side)}" style="top:${y}px">
      <button ${canMove ? 'data-reprice="' + o.id + '" title="拖曳改價或點選輸入價格"' : 'disabled'}>${desc}</button>
      <button data-cancel="${o.id}" ${controllable(o) ? '' : 'disabled'} title="預覽刪單"  aria-label="刪除委託 ${orderName(o)}">${icon('x')}</button></div>`
      })
      .join(''),
  )
}
function cancelDrag() {
  if (!orderDrag) return
  const { el, top, text } = orderDrag
  orderDrag = null
  el.textContent = text
  el.parentElement.style.top = top
  el.parentElement.classList.remove('dragging')
  chart.paint()
}
function bindLevels() {
  const root = $('openLevels')
  listen('openLevels', 'cancel', (id) => orderAction('cancel', id))
  listen('openLevels', 'reprice', (id, el, e) => {
    if (!e.detail) orderAction('replace', id)
  })
  root.onpointerdown = (e) => {
    const el = e.target.closest('[data-reprice]')
    if (!el || e.button !== 0 || !chart.scale || orderDrag) return
    const id = Number(el.dataset.reprice)
    const order = state.paper.orders.find((o) => o.id === id)
    if (!order || order.symbol !== state.symbol || !active(order)) return
    el.setPointerCapture(e.pointerId)
    orderDrag = {
      el,
      id,
      rev: order.rev,
      symbol: order.symbol,
      origin: e.clientY,
      scale: chart.scale,
      top: el.parentElement.style.top,
      text: el.textContent,
      price: order.price,
      moved: false,
      pointer: e.pointerId,
    }
    el.parentElement.classList.add('dragging')
  }
  root.onpointermove = (e) => {
    const d = orderDrag
    if (!d || d.pointer !== e.pointerId || (Math.abs(e.clientY - d.origin) < 4 && !d.moved)) return
    const py = Number.parseFloat(d.top) + e.clientY - d.origin
    d.moved = true
    d.price = snap(d.scale.value(py))
    d.el.textContent = '改價 #' + d.id + ' · ' + price(d.price)
    d.el.parentElement.style.top = d.scale.y(d.price) + 'px'
  }
  root.onpointerup = (e) => {
    const d = orderDrag
    if (!d || d.pointer !== e.pointerId) return
    cancelDrag()
    const o = state.paper.orders.find((o) => o.id === d.id)
    if (d.symbol !== state.symbol || !o || o.rev !== d.rev || !active(o)) {
      toast('委託狀態已變更，請核對明細', true)
      return
    }
    if (!d.moved) orderAction('replace', d.id)
    else if (d.price !== o.price)
      execute(() => preview({ op: 'replace', id: d.id, price: d.price, rev: d.rev }))
  }
  root.onpointercancel = cancelDrag
  root.onlostpointercapture = cancelDrag
  window.addEventListener('blur', cancelDrag)
}

function bind() {
  bindLevels()
  click('flowHelp', () => dialog('滾動內外盤比算法', flowGuide, true))
  document.addEventListener('pointerdown', (e) => {
    holding = Boolean(e.target.closest('#bookRows,#historyRows,#watchRows,#rankRows,#rules'))
    if ($('watch').classList.contains('open') && !e.target.closest('#watch,#openList'))
      $('watch').classList.remove('open')
  })
  for (const event of ['pointerup', 'pointercancel', 'blur'])
    window.addEventListener(event, () => {
      if (holding)
        setTimeout(() => {
          holding = false
          renderSoon()
        }, 0)
    })
  click('openList', () => (state.view === 'studio' ? search(true) : $('watch').classList.toggle('open')))
  click('closeList', () => $('watch').classList.remove('open'))
  click('star', () => toggleWatch(state.symbol))
  for (const id of ['openSearch', 'symbolPicker']) click(id, () => search(false))
  for (const id of ['editWatch', 'addWatch']) click(id, () => search(true))
  listen('watchRows', 'sym', connect)
  listen('watch', 'sort', (key) => {
    state.sort =
      state.sort?.key === key ? (state.sort.dir === -1 ? { key, dir: 1 } : null) : { key, dir: -1 }
    drawWatch(true)
  })
  listen('views', 'view', view)
  listen('tabs', 'tab', tab)
  listen('bookTabs', 'mode', (mode) => {
    state.mode = mode
    select('bookTabs', 'mode', mode)
    renderSoon()
  })
  listen('bookRows', 'px', (p, btn) => takePrice(Number(p), btn.dataset.way))
  $('chartDate').addEventListener('change', () => {
    chart.mode = ''
    renderChart()
  })
  click('backfillTrades', () => showTrades(state.symbol))
  listen('intervals', 'min', (min) => {
    select('intervals', 'min', min)
    if (state.frame) renderChart(Number(min))
    studio.save({ deskInterval: Number(min) })
  })
  for (const id of ['pick', 'line'])
    click(id, () => {
      if (id === 'line' && chart.lines.has(state.symbol)) {
        chart.lines.delete(state.symbol)
        chart.mode = ''
      } else chart.mode = chart.mode === id ? '' : id
      if (chart.mode)
        toast(id === 'pick' ? '在圖表選取委託價格，Esc 取消' : '在圖表點選水平線價位，Esc 取消')
      chart.paint()
    })
  click('expand', () => expand(!document.body.classList.contains('large')))
  click('resetChart', () => chart.reset())
  click('monitor', diagnostics)
  click('marketClock', diagnostics)
  click('source', diagnostics)
  click('keys', shortcuts)
  click('settings', settings)
  click('pause', () => {
    if (!state.frame || !state.connected) return
    const speed = $('pause').getAttribute('aria-pressed') === 'true' ? state.speed : 0
    execute(() => action({ op: 'speed', speed }))
  })
  $('speed').onchange = () => execute(() => action({ op: 'speed', speed: Number($('speed').value) }))
  listen('orderType', 'type', setType)
  listen('tif', 'tif', setTif)
  condition.onchange = () => selectCondition(condition.value, state.side)
  listen('side', 'side', setSide)
  listen('quick', 'link', (key) => takePrice(q()[key]))
  listen('ticket', 'step', (n) => {
    const p = Math.round($('price').valueAsNumber * 100) || q().price
    if (p > 0) $('price').value = entry(Math.max(1, p + Number(n) * stepFor(p + (n < 0 ? -1 : 0))))
    orderSummary()
  })
  listen('ticket', 'qty', (n) => {
    const next = Math.max(1, Math.floor(Number($('qty').value)) + Number(n))
    if (Number.isSafeInteger(next)) $('qty').value = next
    orderSummary()
  })
  $('ticket').oninput = orderSummary
  $('ticket').onsubmit = (e) => {
    e.preventDefault()
    execute(() => preview(formIntent()))
  }
  click('lock', () => execute(() => preview({ op: 'lock', locked: !state.paper.locked })))
  for (const key of ['cancel', 'replace']) listen('historyRows', key, (id) => orderAction(key, id))
  click('cancelAll', () => execute(() => preview({ op: 'cancel_all' })))
  click('export', exportCSV)
  listen('workspace', 'goto', (s) => {
    view('desk')
    connect(s)
  })
  listen('historyRows', 'exit', (s, btn) => {
    if (!hasInventory()) return toast('庫存待核對，請先更新庫存', true)
    const cond = btn.dataset.cond
    const cover = shortPosition(cond)
    const qty = position(s, cond)?.sellable || 0
    if (!qty || !canOrder(state.config, s)) return
    if (s !== state.symbol) connect(s)
    selectCondition(cond === 'CASH_SELLING' ? 'CASH' : cond, cover ? 'buy' : 'sell')
    setType('limit')
    setTif('ROD')
    $('qty').value = qty
    $('price').value = entry((cover ? state.quotes[s]?.ask : state.quotes[s]?.bid) || state.quotes[s]?.price)
    state.priceSeeded = Boolean($('price').value)
    orderSummary()
    $('ticket').scrollIntoView({ block: 'nearest' })
    toast((cover ? '已帶入買回 ' : '已帶入可賣 ') + fmt(qty) + ' 張，請核對後預覽')
  })
  listen('rankFilters', 'rank', (rank) => {
    state.rank = rank
    select('rankFilters', 'rank', rank)
    radar(true)
  })
  $('sector').onchange = () => radar(true)
  listen('rankRows', 'ranksym', (s) => {
    view('desk')
    connect(s)
  })
  $('kind').onchange = resetCard
  $('cardForm').onsubmit = (e) => {
    e.preventDefault()
    const req = {
      op: 'add_card',
      record: $('recordSignal').checked,
      mcpRead: $('shareSignal').checked,
      symbol: state.symbol,
      card: $('kind').value,
      threshold: $('threshold').value,
      direction: $('dir').value,
      activation: $('activation').value,
      ...($('kind').value === 'TW-C23' ? {cooldown: Number($('cooldown').value)} : {}),
    }
    execute(async () => {
      $('arm').disabled = true
      try {
        const { id, saved } = await action(req)
        $('shareSignal').checked = false
        toast(`已啟用訊號卡 #${id}　${fullName(req.symbol)}${saved ? ' · 已儲存' : ' · 規則未存入，請勿重送'}`, !saved)
      } finally {
        $('arm').disabled = false
      }
    })
  }
  listen('rules', 'remove', (id) =>
    execute(async () => {
      await action({ op: 'remove_card', id: Number(id) })
      toast('已移除訊號卡 #' + id)
    }),
  )
  bindSplit('left', 'watch')
  bindSplit('right', 'right')
  bindSplit('bottom', 'history')
  layout()
  window.addEventListener('resize', layout)
  window.addEventListener('keydown', (e) => {
    if ($('modal').open || e.isComposing || e.altKey || e.metaKey || e.defaultPrevented) return
    if (e.key === 'Escape') {
      cancelDrag()
      expand(false)
      chart.mode = ''
      chart.paint()
      $('watch').classList.remove('open')
      return
    }
    if (e.target.isContentEditable || e.target.closest('input,select,textarea,canvas')) return
    if (e.ctrlKey && e.key.toLowerCase() === 'n' && state.config.desktop) {
      e.preventDefault()
      if (!e.repeat) studio.openWindow()
      return
    }
    if (e.key === '/' || (e.ctrlKey && e.key.toLowerCase() === 'k')) {
      e.preventDefault()
      search()
      return
    }
    if (e.ctrlKey || e.repeat) return
    if (/^[0-9]$/.test(e.key) && !e.shiftKey) {
      e.preventDefault()
      search(false, e.key)
      return
    }
    if (!['studio', 'cards'].includes(state.view) && canOrder(state.config, state.symbol) && ['b', 's'].includes(e.key.toLowerCase()))
      setSide(e.key.toLowerCase() === 'b' ? 'buy' : 'sell')
    if (['ArrowDown', 'ArrowUp'].includes(e.key) && state.watch.length) {
      e.preventDefault()
      const list =
        state.view === 'studio'
          ? state.watch
          : [...$('watchRows').querySelectorAll('[data-sym]')].map((el) => el.dataset.sym)
      const i = list.indexOf(studio.selectedSymbol)
      const s = list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]
      studio.pick(s)
      $('watchRows').querySelector(`[data-sym="${s}"]`)?.scrollIntoView({ block: 'nearest' })
    }
  })
  document.addEventListener('visibilitychange', () => {
    if (state.stopped) return
    if (document.hidden) {
      stream?.close()
      state.connected = false
    } else {
      connect(state.symbol)
      chart.paint()
    }
  })
  setInterval(() => {
    if (!streamFresh()) {
      pauseSparks()
      drawStatus()
      orderSummary()
      if (state.frame && state.view === 'desk') historyRows()
      if (state.frame && state.view === 'radar') radar(true)
      if (state.frame && state.view !== 'studio') {
        renderQuote()
        if (state.view === 'desk') txt('chartScope', '暫停更新 · ' + barScope(state.frame.detail, true))
        depth()
        drawWatch(true)
      }
      if (!document.hidden && studio?.fresh) studio.render(true)
    }
  }, 1000)
}
async function boot() {
  const response = await fetch('/api/config')
  if (!response.ok) throw Error()
  state.config = await response.json()
  const cfg = state.config
  applyDisplay(cfg.portable?.display)
  bindTheme(cfg, toast)
  window.addEventListener('palettechange', () => {
    chart.paint()
    studio?.render(true)
  })
  document.body.classList.toggle('live', live())
  txt('ticketTitle', live() ? '實單下單' : '模擬下單')
  txt('executionName', modeName())
  if (live()) {
    $('executionBar').hidden = false
    txt('accountName', cfg.account)
    txt('brokerState', '核對券商帳務中')
    txt('cancelAll', '批次刪單')
    click('profitOpen', profitDialog)
    $('orderType').querySelector('[data-type=stop]').hidden = true
    click('refreshAccount', () => execute(async () => {
      await action({ op: 'refresh_account' })
      toast('已要求核對委託、成交與庫存，不會重送委託')
    }))
  }
  $('recordSignal').checked = cfg.source === 'demo'
  bindRecording($('recordSignal'), $('shareSignal'))
  inbox = new SignalInbox(state, { fullName, cardNames, cardCondition, view, edit: editSavedCard })
  const symbols = Object.keys(cfg.symbols)
  studio = new Studio(state, {
    applyDeskChart,
    cardNames,
    cardCondition,
    streamFresh,
    name,
    sector,
    mark,
    signalsTable,
    view,
    connect,
    search,
    watch: () => drawWatch(true),
  })
  let initial = await studio.start()
  if (!cfg.desktop && studio.rev === 0 && !studio.pending) {
    const saved = store.get('list.' + cfg.source, null)
    const last = store.get('symbol.' + cfg.source, null)
    if (Array.isArray(saved) || symbols.includes(last)) {
      const changes = {
        watchlist: Array.isArray(saved)
          ? [...new Set(saved.filter((s) => symbols.includes(s)))]
          : cfg.order,
        symbol: symbols.includes(last) ? last : initial.symbol,
      }
      if (!saved?.length || changes.watchlist.length) initial = { ...initial, ...changes }
    }
  }
  state.watch = [...initial.watchlist]
  txt('sourceName', sources[cfg.source])
  $('playback').hidden = cfg.source !== 'demo'
  receiveLimits(cfg.personal)
  click('ruleSummary', editLimits)
  updateSectors()
  bind()
  studio.syncing = true
  view(initial.view)
  connect(initial.symbol)
  studio.syncing = false
  if (initial !== studio.current) studio.save({ symbol: initial.symbol, watchlist: initial.watchlist })
}
boot().catch((e) => {
  console.error(e)
  $('banner').hidden = false
  txt('banner', '無法初始化工作台。請確認本機服務仍在執行，再重新整理。')
  $('submit').disabled = true
})
