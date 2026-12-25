import { setupCondition, condName, tradeName } from './ui.js'
import { canOrder, priceBands } from './products.js'
import {
  $,
  txt,
  html,
  escape,
  price,
  pct,
  diff,
  tint,
  fmt,
  money,
  time,
  clockReading,
  sideTint,
  statusName,
  pendingText,
  limitIssue,
  limitSummary,
  click,
  listen,
} from './ui.js'
import { bindTheme, applyTheme } from './theme.js'
import { depthPainter } from './depth.js'
import { GlobalConfirmation } from './confirmation.js'

const config = await fetch('/api/config').then((r) => r.json())
const condition = $('condition')
setupCondition(condition)
const stock = $('stock'),
  dialog = $('check')
const sourceNames = { demo: '合成', 'superpy-readonly': '正式' }
const live = config.execution === 'broker'
const modeName = live ? '券商實單' : '本機模擬'
const orderName = o => o.brokerId || '#' + o.id
const byPrice = new Map()
const pendingCells = new Map()
let replySerial = 0
const requested = config.flash || new URLSearchParams(location.search).get('symbol')?.trim().toUpperCase()
let stream,
  quote,
  ledger,
  fixed,
  pinned = true,
  gridLedger,
  hover,
  focus,
  formRevision = 0,
  submitting = '',
  press,
  editing,
  busy,
  lastMessage = 0,
  connected = false
let issue = '',
  notice = '',
  priorVersion
const cells = []
const item = (label, value) => `<div><span>${label}</span><b>${value}</b></div>`
const qty = () => $('lots').valueAsNumber
const tif = () => $('validity').value
const marketTif = () => (tif() === 'FOK' ? 'FOK' : 'IOC')
const fresh = () => connected && Date.now() - lastMessage < 1800
let grant,
  serial = 0,
  needsConfirm = true,
  pressPolicy,
  paused = ''
const settings = new GlobalConfirmation(
  (obj) => send('flash', obj),
  config,
  (p) => {
    if ($('modeDialog').open) $('modeDialog').close()
    applyMode(p.confirm)
  },
)
function applyMode(confirm) {
  needsConfirm = confirm
  if (!issue) notice = ''
  $('flash').classList.toggle('fast', !confirm)
  $('confirmToggle').setAttribute('aria-checked', String(confirm))
  $('confirmToggle').title = confirm ? '關閉本窗的逐筆確認' : '恢復本窗的逐筆確認'
  txt('confirmToggle', confirm ? '逐筆確認' : '免確認')
  press = null
  status()
}
function issueCommand(fields) {
  return send('flash', { ...fields, grant, serial: ++serial, revision: settings.policy.revision })
}
async function localMode(confirm) {
  if (busy || !grant || !settings.policy) return
  busy = true
  status()
  try {
    const r = await issueCommand({ op: 'one', confirm })
    if (r.revision === settings.policy.revision) {
      applyMode(r.confirm)
      info(confirm ? '已恢復本窗逐筆確認' : '本窗免確認 · ' + (live ? '直接送至券商' : '直接模擬下單'))
    }
  } catch (e) {
    info(e.message, true)
  } finally {
    busy = false
    status()
  }
}
async function bind() {
  $('recover').disabled = true
  try {
    const r = await send('flash', { op: 'bind' })
    grant = r.grant
    serial = 0
    paused = ''
    settings.receive(r.policy)
    // Rebinding resets this ticket's exception. Never retry an uncertain operation.
    applyMode(settings.policy.confirm)
    info('')
  } catch {
    paused = '小窗初始化失敗，請確認連線後再試'
  } finally {
    $('recover').disabled = false
    status()
  }
}
async function send(path, data) {
  let r, v
  try {
    r = await fetch('/api/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Terminal-Token': config.token },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(path === 'windows' ? 17000 : 4800),
    })
    v = await r.json()
    if (!r.ok) throw Error(v.error || '操作未完成')
  } catch (e) {
    if (!v || r.status >= 500 || [403, 410].includes(r.status)) {
      if (data.grant || data.op === 'confirm') {
        grant = null
        paused = '操作中斷，請先核對委託，勿重複送出'
        status()
      }
      if (!v) throw Error('結果未明，請先核對，勿重複送出')
    }
    throw e
  }
  return v
}
function info(value, bad = false) {
  notice = value
  issue = bad ? value : ''
  status()
}
function status() {
  const error = !fresh() ? '等待行情重新連線' :
    ledger?.broker?.blocked || quote?.problem || (ledger?.locked ? '新單與改價已鎖定' : '')
  const invalid = !Number.isSafeInteger(qty()) || qty() < 1
  const warning = invalid ? '張數須為正整數' :
    limitIssue(ledger?.personal, qty(), 0, ledger?.orderCount, config.lot)
  const message =
    paused ||
    error ||
    submitting ||
    issue ||
    (editing
      ? `${orderName(editing)} ${tradeName(editing)}改價中，點選新價或按 Esc 取消`
      : warning ||
        notice ||
        (needsConfirm ? '點價後預覽，確認才送出' : '免確認 · ' + (live ? '直接送至券商' : '直接模擬下單')))
  txt('notice', message)
  if ($('notice').title !== message) $('notice').title = message
  $('notice').classList.toggle('issue', !!(paused || error || issue || warning))
  if ($('recover').hidden === !!paused) {
    $('recover').hidden = !paused
    $('confirmToggle').hidden = !!paused
  }
  txt('link', fresh() ? '● 已連線' : '○ 重連中')
  const disabled = !!(error || busy || !grant || !quote || quote.orderReady === false || !ledger || (!editing && warning))
  const cash = condition.value === 'CASH' && ledger?.balances?.CASH_SELLING ? null : ledger?.available
  const checkPrice = !editing && (ledger?.personal?.amount || ledger?.personal?.capital)
  const priceWarning = (side, px, market) =>
    !editing && condition.value === 'CASH_SELLING' && side === 'buy' ? '買回請選現股買進' : checkPrice
    ? limitIssue(ledger.personal, qty(), px, ledger.orderCount, config.lot, side === 'buy' && condition.value !== 'SHORT_SELLING' ? cash : null, market)
    : ''
  const switching = !!busy || !grant
  condition.disabled = switching || !!editing
  if ($('flashRows').ariaBusy !== String(!!submitting)) $('flashRows').ariaBusy = String(!!submitting)
  if ($('confirmToggle').disabled !== switching) $('confirmToggle').disabled = switching
  if ($('working').inert !== switching) $('working').inert = switching
  for (const cell of cells) {
    for (const btn of [cell.buy, cell.sell]) {
      btn.personalIssue = priceWarning(btn.dataset.side, cell.px, false)
      const blocked = disabled || !cell.px || btn.personalIssue || (editing && editing.side !== btn.dataset.side)
      // Exposure locks allow reductions. The context handler still checks quantity.
      const canCancel = btn.group?.length && fresh() && !switching && !editing
      const off = !!(blocked && !canCancel)
      btn.noOrder = !!blocked
      if (btn.disabled !== off) btn.disabled = off
    }
  }
  for (const id of ['marketBuy', 'marketSell']) {
    const reason = priceWarning(id === 'marketBuy' ? 'buy' : 'sell', quote?.limits?.[1], true)
    const off = disabled || !!editing || !!reason
    if ($(id).title !== reason) $(id).title = reason
    if ($(id).disabled !== off) $(id).disabled = off
  }
  hint()
}
function makeRows() {
  for (let i = 0; i < 10; i++) {
    const el = document.createElement('div')
    el.className = 'flashRow'
    el.innerHTML =
      '<button class="cell buy" data-side="buy" disabled></button><span class="bid"></span><b>—</b><span class="ask"></span><button class="cell sell" data-side="sell" disabled></button>'
    const [buy, bid, level, ask, sell] = el.children
    for (const [button, depth] of [[buy, bid], [sell, ask]]) {
      button.dataset.row = i
      button.setAttribute('aria-keyshortcuts', 'Enter Space Delete')
      depth.id = button.dataset.side + '-depth-' + i
      button.setAttribute('aria-describedby', 'cellHint ' + depth.id)
      button.generation = 0
    }
    cells.push({ buy, bid, level, ask, sell })
    $('flashRows').append(el)
  }
}
function indexWorking() {
  byPrice.clear()
  pendingCells.clear()
  for (const item of ledger?.broker?.pending || []) {
    if ((item.condition || 'CASH') !== condition.value) continue
    const key = item.side + ':' + item.price
    if (item.unknown || !pendingCells.has(key)) pendingCells.set(key, item.unknown ? '結果未明' : '待回報')
  }
  for (const order of ledger?.working || []) {
    if ((order.condition || 'CASH') !== condition.value) continue
    if (order.status === 'waiting' || !order.price || order.qty <= order.filled) continue
    const key = order.side + ':' + order.price
    if (!byPrice.has(key)) byPrice.set(key, [])
    byPrice.get(key).push(order)
  }
}
function paintCell(btn, px) {
  const { side } = btn.dataset
  const key = side + ':' + px
  const group = byPrice.get(key)
  const pending = pendingCells.get(key)
  const moved = btn.dataset.price !== String(px)
  if (!moved && btn.group === group && btn.pending === pending && btn.condition === condition.value) return
  btn.condition = condition.value
  if (moved) {
    btn.generation++
    btn.dataset.price = px
  }
  btn.group = group
  btn.pending = pending
  const lots = group?.reduce((sum, o) => sum + o.qty - o.filled, 0) || 0
  if (btn.dataset.remaining !== String(lots)) {
    btn.dataset.remaining = lots
    btn.textContent = lots ? fmt(lots) : ''
  }
  btn.classList.toggle('working', !!lots)
  btn.classList.toggle('stacked', group?.length > 1)
  btn.classList.toggle('pending', !!pending)
  const label = tradeName({condition: condition.value, side}) + ' ' + price(px)
  const balance = (lots ? `，${group.length} 筆，剩 ${lots} 張` : '，無掛單') + (pending ? '，' + pending : '')
  btn.setAttribute('aria-label', label + balance)
}
function hint() {
  const btn = hover || focus
  let label = ledger?.summary || '左鍵掛單　右鍵減量　格內為餘量'
  if (submitting) label = submitting
  else if (btn && Number(btn.dataset.price)) {
    const n = qty(), lots = Number(btn.dataset.remaining)
    const side = condition.value === 'CASH' ? btn.dataset.side === 'buy' ? '買' : '賣' :
      tradeName({condition: condition.value, side: btn.dataset.side})
    if (editing) label = editing.side === btn.dataset.side ? '左鍵改價 · Esc 取消' : '請點選原委託的方向'
    else if (btn.pending) label = btn.pending + ' · 餘量以券商回報為準'
    else if (Number.isSafeInteger(n) && n > 0) {
      const cut = Math.min(lots, n)
      const left = btn.personalIssue || (btn.noOrder ? '暫停掛單' : `左鍵${side} ${n} 張`)
      label = left + (cut ? `　右鍵 −${cut} → 剩 ${lots - cut} 張` : '　右鍵無掛單')
    } else label = '請輸入正整數張數'
  }
  txt('cellHint', label)
  if ($('cellHint').title !== label) $('cellHint').title = label
}

// Prices are integer cents. A downward step uses the band below the boundary.
function nextPrice(px, dir) {
  const probe = dir < 0 ? px - 1 : px
  const band = priceBands(config, stock.value).find(([top]) => probe < top)
  if (!band || !quote?.limits) return 0
  const next = px + dir * band[1]
  return next >= quote.limits[0] && next <= quote.limits[1] ? next : 0
}
function centered(anchor) {
  if (!quote?.limits || !anchor || anchor < quote.limits[0] || anchor > quote.limits[1]) return null
  const band = priceBands(config, stock.value).find(([top]) => anchor < top)
  if (!band || !Number.isInteger(anchor) || anchor % band[1]) return null
  const rows = [anchor]
  const up = () => {
    const next = nextPrice(rows[0], 1)
    if (next) rows.unshift(next)
    return next
  }
  for (let i = 0; i < 5; i++) {
    if (!up()) break
  }
  while (rows.length < cells.length) {
    const next = nextPrice(rows.at(-1), -1)
    if (next) rows.push(next)
    else if (!up()) break
  }
  return rows
}
const latest = () => quote?.price || quote?.bids[0]?.[0] || quote?.asks[0]?.[0]
function mode(freeze) {
  pinned = freeze
  fixed = null
  $('freeze').setAttribute('aria-pressed', String(freeze))
  $('freeze').title = freeze ? '目前固定價梯，點選跟隨五檔' : '目前跟隨五檔，點選固定連續價梯'
  txt('freeze', freeze ? '固定' : '跟隨')
}
function position(anchor) {
  if (busy || press || document.querySelector('dialog[open]')) return
  const rows = centered(anchor)
  if (!rows) return
  if (!pinned) mode(true)
  fixed = rows
  drawRows()
  status()
}
function navigation(levels) {
  for (const dir of [1, -1]) {
    const button = $(dir > 0 ? 'above' : 'below')
    const edge = dir > 0 ? levels[0] : levels.at(-1)
    const arrow = dir > 0 ? '↑ ' : '↓ '
    const name = dir > 0 ? '上' : '下'
    let nearest = 0, lots = 0
    for (const group of byPrice.values()) {
      const px = group[0].price
      if ((px - edge) * dir <= 0) continue
      if (!nearest || (nearest - px) * dir > 0) nearest = px
      for (const o of group) lots += o.qty - o.filled
    }
    const move = pinned && fixed ? nextPrice(fixed[dir > 0 ? 0 : fixed.length - 1], dir) : 0
    button.destination = nearest
    button.disabled = !nearest && !move
    txt(button.id, arrow + (lots ? fmt(lots) + ' 張' : '一檔'))
    button.classList.toggle('away', !!nearest)
    button.title = nearest
      ? `${name}方共 ${lots} 張，定位至最近掛單 ${price(nearest)} 元，不送單`
      : pinned ? '價梯往' + name + '移一檔' : '切回固定價梯後可移動'
    button.setAttribute('aria-label', button.title)
  }
}
function shift(dir) {
  const dest = $(dir > 0 ? 'above' : 'below').destination
  if (dest) return position(dest)
  if (!fixed || busy || press) return
  const next = nextPrice(dir > 0 ? fixed[0] : fixed.at(-1), dir)
  if (!next) return
  fixed = dir > 0 ? [next, ...fixed.slice(0, -1)] : [...fixed.slice(1), next]
  drawRows()
  status()
}
function drawRows(ordersChanged = true) {
  const q = quote
  const book = q
  const bids = new Map(book ? q.bids : []),
    asks = new Map(book ? q.asks : [])
  if (pinned && !fixed) fixed = centered(latest())
  const levels = fixed || Array.from(new Set([...asks.keys(), ...bids.keys()])).sort((a, b) => b - a).slice(0, cells.length)
  const sum = (m) => Array.from(m.values()).reduce((a, b) => a + b, 0)
  const bought = sum(bids), total = bought + sum(asks),
    max = Math.max(1, ...bids.values(), ...asks.values())
  const bar = $('balance')
  const ratio = total ? Math.round((1000 * bought) / total) : null
  if (bar.ratio !== ratio) {
    const strip = bar.parentElement
    strip.style.visibility = total ? 'visible' : 'hidden'
    if (total) {
      bar.style.transform = `scaleX(${ratio / 1000}) skewX(-30deg)`
      strip.title = `即時五檔委買賣比 · 掛單量　買 ${ratio / 10}%　賣 ${(1000 - ratio) / 10}%`
      strip.setAttribute('aria-label', strip.title)
    }
    bar.ratio = ratio
  }
  let moved = false
  for (const [i, c] of cells.entries()) {
    const px = levels[i] || 0
    if (c.px !== px || ordersChanged) {
      paintCell(c.buy, px)
      paintCell(c.sell, px)
    }
    if (c.px !== px) {
      c.level.textContent = price(px)
      c.px = px
      moved = true
    }
    const css = px ? tint(px - q.ref) + (q.price === px ? ' last' : '') : ''
    if (c.level.className !== css) c.level.className = css
  }
  drawDepth(bids, asks, max)
  if (ordersChanged || moved) navigation(levels)
  if (ordersChanged || moved || $('center').lastPrice !== q?.price) {
    const outside = q?.price && (q.price > levels[0] ? '↑' : q.price < levels.at(-1) ? '↓' : '')
    txt('center', (outside || '') + '置中')
    $('center').lastPrice = q?.price
    $('center').disabled = !q?.limits || !latest()
  }
  return moved
}
function account() {
  if (ledger && priorVersion === ledger.version) return
  priorVersion = ledger?.version
  const cond = condition.value
  const available = ledger?.balances?.[cond] ?? (cond === 'CASH' ? ledger?.sellable : 0)
  txt('funds', live ? condName(cond) + ' · 額度未取得' : ledger?.available == null ? '模擬本金未限制' : '模擬可用 ' + money(ledger.available))
  txt('stockLeft', cond === 'CASH_SELLING' ? '買回請選現股' :
    live && !ledger?.broker?.inventoryReady ? '庫存待核對' :
    (cond === 'SHORT_SELLING' ? '可回補 ' : '可賣 ') + fmt(available) + ' 張')
  const pending = ledger?.broker?.pending || []
  txt('workingCount', '委託中 ' + (ledger?.count || 0) + ' 筆' + (pending.length ? ' · 待核對 ' + pending.length : ''))
  const o = ledger?.recent
  txt('recent', o ? `${orderName(o)} ${tradeName(o)} ${statusName(o.status)} · 成交 ${o.filled}/${o.qty} 張` : '')
  html(
    'working',
    pending.map(p => `<div class="openOrder pending"><span>${pendingText(p)}</span>
      <b>${p.unknown ? '結果未明' : '待回報'}</b></div>`).join('') +
    (ledger?.working || [])
      .map(
        (o) => `<div class="openOrder">
    <button class="locate ${sideTint(o.side)}" data-locate="${o.id}" title="在價梯定位，不送單" ${o.price && o.status !== 'waiting' ? '' : 'disabled'}>${orderName(o)} ${tradeName(o)} ${o.price ? price(o.price) : '市價'} × ${o.qty - o.filled} 張${o.status === 'waiting' ? ' · 觸價' : ''}</button>
    ${o.status === 'waiting' || !o.price || o.controllable === false || (live && o.tif !== 'ROD') ? '' : `<button data-replace="${o.id}">${editing?.id === o.id ? '返回' : '改價'}</button>`}
    ${o.controllable === false ? '<small>待核對</small>' : `<button data-cancel="${o.id}">刪單</button>`}</div>`,
      )
      .join(''),
  )
}
function receiveLedger(next) {
  // A direct POST and the feed travel on separate connections. The newer
  // authoritative account version wins, regardless of delivery order.
  if (!next || (ledger && next.version <= ledger.version)) return false
  ledger = next
  const summary = limitSummary(ledger.personal)
  ledger.summary = summary && '個人限制　' + summary
  if (ledger.broker) {
    const s = stock.value
    if (ledger.broker.label?.[0]) config.symbols[s] = ledger.broker.label
    const option = stock.selectedOptions[0], label = (s + ' ' + config.symbols[s][0]).trim()
    if (option.textContent !== label) option.textContent = label
  }
  indexWorking()
  const broker = ledger.broker
  if (broker?.message && !broker.blocked && replySerial !== broker.sequence) {
    replySerial = broker.sequence
    info(broker.message, /遭拒|未送出/.test(broker.message))
  }
  return true
}
function display(previous, recovered) {
  // The server already coalesces by symbol. Patch the fixed cells directly
  // so a throttled background animation clock cannot delay an order update.
  if (quote.price !== previous?.price || quote.ref !== previous?.ref) {
    txt('last', price(quote.price))
    txt('move', quote.price ? pct(quote) : '—')
    const color = tint(diff(quote))
    if ($('last').className !== color) $('last').className = $('move').className = color
  }
  if (quote.second !== previous?.second) txt('when', time(quote.second))
  if (editing && !ledger?.working.some((o) => o.id === editing.id && o.rev === editing.rev)) {
    editing = null
    info('委託狀態已變更，請重新選擇', true)
  }
  // A stale market frame can carry the only copy of a fresh ledger. A receipt
  // may already have drawn the order list, but the grid still needs that ledger.
  const ordersChanged = gridLedger !== ledger
  const moved = drawRows(ordersChanged)
  gridLedger = ledger
  if (ordersChanged) account()
  if (ordersChanged || moved || recovered || previous?.problem !== quote.problem || previous?.orderReady !== quote.orderReady) status()
  $('flash').dataset.seq = quote.seq
}
function disconnected() {
  press = null
  connected = false
  if (config.source !== 'demo') showClock(null, true)
  if ($('balance').ratio != null) drawRows(false)
  status()
}
let clockKey = ''
function showClock(clock, stale = false) {
  const key = stale ? 'stale' : [clock?.state, clock?.ageSeconds, clock?.offsetMs].join('/')
  if (key === clockKey) return
  clockKey = key
  const status = clockReading(clock)
  const tag = $('clockState')
  tag.hidden = false
  tag.classList.toggle('warning', stale || clock?.state !== 'synced')
  tag.textContent = stale ? '待更新' : status.short
  tag.title = stale ? '等待工作台重新連線' : status.detail
}
function connect() {
  stream?.close()
  const symbol = stock.value
  document.title = symbol
  quote = ledger = gridLedger = editing = press = priorVersion = hover = focus = null
  byPrice.clear()
  pendingCells.clear()
  replySerial = 0
  connected = false
  mode(true)
  for (const id of ['last', 'move', 'when']) txt(id, '—')
  info('')
  drawRows()
  account()
  status()
  const current = (stream = new EventSource('/api/flash?symbol=' + encodeURIComponent(symbol)))
  current.onmessage = (e) => {
    if (stream !== current) return
    const q = JSON.parse(e.data)
    if (q.symbol !== symbol) return
    settings.receive(q.policy)
    applyTheme(q.theme)
    receiveLedger(q.paper)
    if (Math.abs(Date.now() - q.sent) > config.maxFrameAge) {
      disconnected()
      return
    }
    if (config.source !== 'demo') showClock(q.marketClock)
    if (quote && (quote.day !== q.day || quote.ref !== q.ref ||
        quote.limits?.[0] !== q.limits?.[0] || quote.limits?.[1] !== q.limits?.[1])) {
      fixed = press = editing = null
      if (quote.day !== q.day) mode(true)
    }
    const previous = quote
    const recovered = !fresh()
    // A silent gap may end without EventSource.onerror or a timer tick.
    // A fresh frame cannot validate a press from before that gap.
    if (recovered) press = null
    quote = q
    connected = true
    lastMessage = Date.now()
    display(previous, recovered)
  }
  current.onerror = () => {
    if (stream !== current) return
    disconnected()
  }
}
function intent(side, px) {
  if (editing) return { op: 'replace', id: editing.id, rev: editing.rev, price: px }
  return { op: 'new', symbol: stock.value, side, condition: condition.value, price: px, qty: qty(), tif: px ? tif() : marketTif() }
}
function receipt(result, id) {
  if (result.reduced) {
    info(`${price(result.price)} 元已刪減 ${result.reduced} 張 · 剩 ${result.left} 張`)
    return
  }
  if (result.queued) {
    // SSE can beat the POST reply, especially for an immediate rejection.
    if ((ledger?.broker?.sequence ?? 0) < result.serial) info('已送出請求，待券商回報')
    return
  }
  info(
    result.cancelled
      ? `已刪除模擬委託 #${id}`
      : `#${result.id} ${tradeName(result)} ${statusName(result.status)} · 成交 ${result.filled}/${result.qty} 張`,
  )
}
async function submitOrder(order) {
  if (busy || dialog.open || !fresh() || !grant || !quote || !settings.policy) return
  if (quote.orderReady === false && ['new', 'replace'].includes(order.op)) return info('下單或改價需有近期成交與五檔', true)
  busy = true
  const active = stream
  stock.disabled = true
  try {
    if (!needsConfirm) {
      submitting = '送出中 · 請稍候'
      const day = quote.day
      const response = issueCommand({
        op: 'submit',
        symbol: stock.value,
        day,
        sent: quote.sent,
        intent: order,
      })
      status()
      const result = await response
      // Update lots before enabling another gesture. A receipt never
      // advances the market timestamp or implies a broker fill.
      if (stream === active && quote?.day === day && receiveLedger(result.ledger)) {
        drawRows()
        gridLedger = ledger
      }
      receipt(result, order.id)
      return
    }
    status()
    const { token, plan: p } = await send('action', { op: 'preview', intent: order })
    if (stream !== active || p.symbol !== stock.value) throw Error('股票已切換，請重新預覽')
    const side = tradeName(p)
    const reducing = p.op === 'reduce'
    const label = reducing ? '刪減掛單' : p.op === 'cancel' ? '刪單' : p.op === 'replace' ? '改價' : side
    txt('checkTitle', (live ? '確認實單' : '確認模擬') + label + (p.id ? ' ' + orderName(p) : ''))
    txt('failure', '')
    txt('checkContext', live ? config.account + ' · 實單送至券商，預覽 30 秒內有效。' : '僅本機模擬，預覽 30 秒內有效。')
    const amount = p.price ? p.qty * p.price * config.lot : 0
    html(
      'review',
      item('商品', escape(p.symbol + ' ' + config.symbols[p.symbol][0])) +
        item('交易類別', condName(p.condition) + '整張') +
        (reducing ? item('價位與方向', price(p.price) + ' 元 · ' + side) +
            item('目前在途', p.total + ' 張') +
            item('本次刪減', p.cut + ' 張' + (p.cut < p.qty ? '（上限為該格餘量）' : '')) +
            item('預計剩餘', (p.total - p.cut) + ' 張') +
            (p.items.length > 3 ? item('影響委託', p.items.length + ' 筆 · 可捲動查看') : '') +
            '<section class="reductions" aria-label="本次影響的委託">' +
            p.items.map(o => item(orderName(o), o.remove ? '減少 ' + o.remove + ' 張' : '刪除 ' + o.qty + ' 張')).join('') +
            '</section>'
          : item('方向與數量', side + ' · ' + p.qty + ' 張') +
        (p.before ? item('原價', price(p.before)) : '') +
        item(p.before ? '新價' : '委託價格', (p.price ? price(p.price) + ' 元' : '市價') + ' · ' + p.tif) +
        (p.trigger ? item('觸發價', (p.direction === 'gte' ? '≥ ' : '≤ ') + price(p.trigger)) : '') +
        (amount && p.op !== 'cancel' ? item('預估金額（未含費稅）', money(amount)) : '')),
    )
    const submit = $('submit')
    submit.disabled = false
    submit.className = p.op === 'cancel' || reducing ? '' : p.side
    txt('submit', '確認' + label)
    dialog.showModal()
    $('return').focus()
    submit.onclick = async () => {
      if (submit.disabled || !dialog.open) return
      submit.disabled = true
      if (stream !== active || !fresh()) {
        txt('failure', '連線已變更，請取消後重新預覽')
        return
      }
      $('return').disabled = true
      try {
        const r = await send('action', { op: 'confirm', token })
        dialog.close()
        receipt(r, p.id)
      } catch (e) {
        txt('failure', e.message)
      } finally {
        $('return').disabled = false
      }
    }
  } catch (e) {
    info(e.message, true)
  } finally {
    if (editing) priorVersion = null
    editing = null
    submitting = ''
    busy = false
    stock.disabled = false
    account()
    status()
  }
}
function lookup(id) {
  return ledger?.working.find((o) => o.id === Number(id))
}
function updateTif() {
  const cond = condition.value
  const buy = tradeName({condition: cond, side: 'buy'})
  const sell = tradeName({condition: cond, side: 'sell'})
  txt('marketBuy', cond === 'CASH_SELLING' ? '買回請選現股' : (cond === 'CASH' ? '市買' : '市價' + buy) + ' ' + marketTif())
  txt('marketSell', (cond === 'CASH' ? '市賣' : '市價' + sell) + ' ' + marketTif())
  document.querySelector('.columns .buy').textContent = cond === 'CASH' ? '我的買單' : buy
  document.querySelector('.columns .sell').textContent = cond === 'CASH' ? '我的賣單' : sell
}
async function openWindow(obj) {
  if (!config.desktop) {
    window.open(
      '/flash.html?symbol=' + encodeURIComponent(stock.value),
      '_blank',
      'popup,noopener,width=362,height=652',
    )
    return
  }
  $('duplicate').disabled = $('boardWindow').disabled = true
  try {
    await send('windows', obj)
  } catch (e) {
    info(e.message, true)
  } finally {
    $('duplicate').disabled = $('boardWindow').disabled = false
  }
}
bindTheme(config, info)
$('flash').classList.toggle('live', live)
txt('executionName', modeName)
$('liveScope').hidden = !live
if (live) txt('liveScope', '券商實單 · ' + config.account)
txt('modeHint', (live ? config.account + ' · 下單、改價、右鍵按張數刪減及單筆刪單將直接送至券商，可能立即成交。'
  : '點價、市買、市賣、改價、同格刪減與單筆刪單會直接執行本機模擬。') + '含先賣、融資與融券。切換商品後仍有效，可按底部開關恢復。')
txt('goDirect', live ? '啟用實單免確認' : '本窗免確認')
config.order = config.order.filter((s) => canOrder(config, s))
// A browser bookmark may refer to a supported ETF that currently has no
// subscriber. Never substitute the first stock for an explicit symbol.
if (requested && !config.order.includes(requested) && Object.hasOwn(config.symbols, requested) && canOrder(config, requested))
  config.order.unshift(requested)
stock.innerHTML = config.order
  .map((s) => `<option value="${s}">${s} ${escape(config.symbols[s][0])}</option>`)
  .join('')
stock.value = requested ?? config.order[0]
stock.onchange = connect
condition.onchange = () => {
  formRevision++
  press = null
  priorVersion = null
  condition.classList.toggle('credit', condition.value !== 'CASH')
  updateTif()
  indexWorking()
  drawRows()
  account()
  info(condName(condition.value) + ' · 格內餘量及右鍵刪減只計此類')
  hint()
}
txt('sourceName', sourceNames[config.source] + '行情')
$('boardWindow').hidden = !config.desktop
function quantityChanged() {
  formRevision++
  for (const b of $('quantity').querySelectorAll('[data-lots]'))
    b.setAttribute('aria-pressed', String(Number(b.dataset.lots) === qty()))
  info('')
}
$('lots').oninput = quantityChanged
$('validity').onchange = () => {
  formRevision++
  updateTif()
}
listen('quantity', 'lots', (n) => {
  $('lots').value = n
  quantityChanged()
})
makeRows()
const drawDepth = depthPainter($('flashRows'), cells)
quantityChanged()
$('flash').addEventListener(
  'pointerdown',
  () => {
    press = null
    pressPolicy = settings.policy?.revision
  },
  true,
)
$('flash').addEventListener(
  'click',
  (e) => {
    if (
      e.detail &&
      e.target.closest('[data-side],#marketBuy,#marketSell,[data-cancel]') &&
      pressPolicy !== settings.policy?.revision
    ) {
      e.preventDefault()
      e.stopPropagation()
      info('確認設定已變更，請重新點選', true)
    }
  },
  true,
)
// Capture the price, order identities, policy and original channel together.
// A book update between mouse-down and the native contextmenu must never redirect a cancel.
function capture(btn) {
  const px = Number(btn.dataset.price)
  return {
    btn, px, stream, grant, editing, formRevision, generation: btn.generation,
    qty: qty(), tif: tif(), day: quote?.day, policy: settings.policy?.revision,
    order: intent(btn.dataset.side, px), group: btn.group || [],
  }
}
function sameOrders(held) {
  const group = byPrice.get(held.btn.dataset.side + ':' + held.px) || []
  return held.stream === stream && held.grant === grant && held.editing === editing &&
    held.day === quote?.day && held.policy === settings.policy?.revision &&
    held.formRevision === formRevision && Object.is(held.qty, qty()) && held.tif === tif() &&
    held.generation === held.btn.generation && Number(held.btn.dataset.price) === held.px &&
    group.length === held.group.length &&
    group.every((o, i) => o.id === held.group[i].id && o.rev === held.group[i].rev)
}
function cancelCell(held) {
  // The empty-cell gesture is a silent no-op, even if a new order just arrived.
  if (!held?.group.length) return
  if (editing) return info('改價中，請先按 Esc 取消改價', true)
  if (busy || !grant || !fresh() || !sameOrders(held))
    return info('價位、張數或掛單已變更，請重新選擇', true)
  if (!Number.isSafeInteger(held.qty) || held.qty < 1)
    return info('張數須為正整數', true)
  submitOrder({
    op: 'reduce', symbol: stock.value, day: held.day, condition: held.order.condition, side: held.btn.dataset.side,
    price: held.px, qty: held.qty,
    total: held.group.reduce((sum, o) => sum + o.qty - o.filled, 0),
    scope: held.group.slice(0, held.qty).map(o => [o.id, o.rev]),
  })
}
const grid = $('flashRows')
grid.addEventListener('pointerover', e => {
  hover = e.target.closest('[data-side]')
  hint()
})
grid.addEventListener('pointerleave', () => {
  hover = null
  hint()
})
grid.addEventListener('focusin', e => {
  focus = e.target.closest('[data-side]:focus-visible')
  hint()
})
grid.addEventListener('focusout', () => {
  focus = null
  hint()
})
grid.addEventListener('pointerdown', (e) => {
  const btn = e.target.closest('[data-side]')
  press = null
  if (!btn || btn.disabled || busy || !grant || !fresh() || (e.button !== 0 && e.button !== 2)) return
  press = { ...capture(btn), button: e.button }
})
window.addEventListener('blur', () => (press = null))
document.addEventListener('pointercancel', () => (press = null))
document.addEventListener('pointerup', e => {
  if (press && press.btn !== e.target.closest?.('[data-side]')) press = null
})
listen('flashRows', 'side', (side, btn, e) => {
  const held = press
  press = null
  if (btn.noOrder || e.button !== 0) return
  if (e.detail && (!held || held.button !== 0 || held.btn !== btn)) return
  if (e.detail && !sameOrders(held)) return info('價位、張數或掛單已變更，請重新選擇', true)
  const order = e.detail ? held.order : intent(side, Number(btn.dataset.price))
  if (order.price > 0) submitOrder(order)
})
grid.addEventListener('contextmenu', e => {
  e.preventDefault()
  const btn = e.target.closest('[data-side]')
  if (!btn) return
  const held = press
  press = null
  if (e.button === 2 && held?.button === 2 && held.btn === btn) cancelCell(held)
})
grid.addEventListener('keydown', e => {
  const btn = e.target.closest('[data-side]')
  if (btn && (e.key === ' ' || e.key === 'Enter')) {
    e.preventDefault()
    if (!e.repeat && !press) btn.click()
    return
  }
  if (!btn || !(e.key === 'Delete' || e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) return
  e.preventDefault()
  if (!e.repeat && !press) cancelCell(capture(btn))
})
click('marketBuy', () => submitOrder(intent('buy', 0)))
click('marketSell', () => submitOrder(intent('sell', 0)))
listen('working', 'locate', id => {
  const order = lookup(id)
  if (!order || editing) return
  if (condition.value !== order.condition) info('已定位 ' + condName(order.condition) + '委託，交易類別仍為' + condName(condition.value))
  position(order.price)
})
listen('working', 'cancel', (id) => {
  const o = lookup(id)
  if (o) submitOrder({ op: 'cancel', id: o.id, rev: o.rev })
})
listen('working', 'replace', (id) => {
  editing = editing?.id === Number(id) ? null : lookup(id)
  priorVersion = null
  info('')
  account()
})
click('freeze', () => {
  if (!quote || busy || press) return
  mode(!pinned)
  drawRows()
  status()
})
click('center', () => position(latest()))
click('above', () => shift(1))
click('below', () => shift(-1))
click('return', () => dialog.close())
dialog.oncancel = (e) => {
  if ($('return').disabled) e.preventDefault()
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Home' && !e.repeat && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
      !e.defaultPrevented && !e.target.closest?.('input, select, textarea, [contenteditable], dialog') &&
      !document.querySelector('dialog[open]') && !press && !busy) {
    e.preventDefault()
    position(latest())
  }
  if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault()
  if (e.key === 'Escape' && editing && !dialog.open) {
    editing = null
    priorVersion = null
    info('')
    account()
  }
})
click('duplicate', () => openWindow({ op: 'flash', symbols: [stock.value] }))
click('recover', bind)
click('confirmToggle', () => {
  if (needsConfirm) $('modeDialog').showModal()
  else localMode(true)
})
click('keepAsk', () => $('modeDialog').close())
click('goDirect', () => {
  $('modeDialog').close()
  localMode(false)
})
click('globalToggle', () => {
  $('globalDialog').showModal()
  settings.mount($('globalSettings'))
})
click('closeGlobal', () => $('globalDialog').close())
click('boardWindow', () => openWindow({ op: 'open' }))
setInterval(() => {
  if (stock.value && !fresh()) disconnected()
}, 500)
window.addEventListener('pagehide', () => stream?.close())
if (stock.value) {
  connect()
  bind()
} else {
  stock.disabled = condition.disabled = $('duplicate').disabled = true
  txt('notice', '此商品不支援閃電下單，請回工作台選擇其他商品')
  txt('executionName', '未啟用')
}
