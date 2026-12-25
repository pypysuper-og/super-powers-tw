export function clockReading(clock) {
  const problems = {
    unavailable: '可用的時間來源不足',
    disagreement: '時間來源不一致',
    out_of_range: '電腦時差超過 60 秒',
    expired: '上次校時已逾 2 小時',
  }
  const state = clock?.state
  if (state === 'checking')
    return { label: '校時中', short: '校時中', detail: '正在比對公開時間源，暫採電腦時間。' }
  if ((state === 'synced' || state === 'holdover') && Number.isFinite(clock.offsetMs)) {
    const held = state === 'holdover'
    const ms = clock.offsetMs
    const offset = (ms > 0 ? '+' : '') + (ms / 1000).toFixed(3) + ' 秒'
    const label = held ? '沿用校時' : '已校時'
    const age = clock.ageSeconds < 60 ? '不到 1 分鐘' : Math.floor(clock.ageSeconds / 60) + ' 分鐘'
    const note = held ? (problems[clock.issue] || '這次校時失敗') + '，沿用上次結果。' : ''
    return {
      label: label + ' ' + offset,
      short: label,
      detail: note + '上次成功距今' + age + '，共 ' + clock.sources + ' 個來源一致。工作台時間與電腦時間相差 ' +
        offset + '，正數表示電腦較慢。',
    }
  }
  return {
    label: '採電腦時間', short: '電腦時間',
    detail: (problems[state] || '尚無可用的校時結果') + '，請核對電腦日期、時間及網路設定。',
  }
}

const paths = {
  bell: 'M4 17h16l-2-4V9a6 6 0 1 0-12 0v4z M10 20q2 3 4 0 M12 2V1',
  archive: 'M3 4h18v4H3z M5 8v12h14V8 M10 12h4',
  refresh: 'M20 11a8 8 0 1 0-2 6 M20 4v7h-7',
  sun: 'M12 2v2 M12 20v2 M2 12h2 M20 12h2 M5 5l1.5 1.5 M17.5 17.5 19 19 M5 19l1.5-1.5 M17.5 6.5 19 5 M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0',
  moon: 'M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11Z',
  bolt: 'M14 2 4 14h7l-1 8 10-13h-7z',
  replay: 'M3 11a9 9 0 1 1 2 7 M3 4v7h6 M12 7v5l4 2',
  command: 'M3 4h18v16H3z M7 9l3 3-3 3 M13 15h4',
  scenes: 'M3 4h13v12H3z M3 8h13 M8 8v8 M8 20h13V9h-1',
  grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  grip: 'M7 5h2 M7 12h2 M7 19h2 M14 5h2 M14 12h2 M14 19h2',
  chain: 'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2 M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
  pin: 'M8 4h8 M9 4v6l-4 4h14l-4-4V4 M12 14v7',
  swap: 'M3 7h16l-4-4 M21 17H5l4 4',
  chart: 'M3 4v16h18 M6 15l5-7 4 4 6-8',
  window: 'M3 4h18v16H3z M9 4v16 M9 14h12',
  radar: 'M21 12a9 9 0 1 1-9-9 M17 12a5 5 0 1 1-5-5 M12 12l8-8 M12 12h.1',
  stack: 'm3 7 9-4 9 4-9 4z M3 12l9 4 9-4 M3 17l9 4 9-4',
  pause: 'M8 5v14 M16 5v14',
  play: 'm6 4 13 8-13 8z',
  down: 'm6 9 6 6 6-6',
  x: 'm6 6 12 12 M18 6 6 18',
  expand: 'M3 9V4h5 M16 4h5v5 M21 15v5h-5 M8 20H3v-5',
  reduce: 'M3 9h6V3 M15 3v6h6 M3 15h6v6 M15 21v-6h6',
  plus: 'M5 12h14 M12 5v14',
  minus: 'M5 12h14',
  cross: 'M12 2v5 M12 17v5 M2 12h5 M17 12h5 M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0 M12 12h.1',
  sliders:
    'M3 7h4 M11 7h10 M3 17h10 M17 17h4 M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  reset: 'M4 10a8 8 0 1 1 2 8 M4 4v6h6',
  line: 'M2 12h7m6 0h7 M9 9h6v6H9z',
  list: 'M8 6h13 M8 12h13 M8 18h13 M3 6h.3 M3 12h.3 M3 18h.3',
  star: 'm12 2 3 6.5 7 1-5 5 1.2 7L12 18l-6.2 3.5 1.2-7-5-5 7-1z',
  edit: 'm4 16 12-12 4 4-12 12-5 1z M14 6l4 4',
  download: 'M5 15v5h14v-5 M12 3v12 M7 10l5 5 5-5',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0 M16 16l5 5',
  keyboard:
    'M2 5h20v14H2z M6 9h.1 M10 9h.1 M14 9h.1 M18 9h.1 M6 12h.1 M10 12h.1 M14 12h.1 M18 12h.1 M8 15h8',
  lock: 'M5 10h14v11H5z M8 10V7a4 4 0 1 1 8 0v3 M12 15v2',
  unlock: 'M5 10h14v11H5z M8 10V7a4 4 0 1 1 8 0 M12 15v2',
  arrowUp: 'M12 20V5 M5 12l7-7 7 7',
  arrowDown: 'M12 4v15 M5 12l7 7 7-7',
  trash: 'M3 6h18 M6 6l1 15h10l1-15 M9 6V3h6v3 M10 10v7 M14 10v7',
  popout: 'M13 4h7v7 M20 4l-9 9 M9 6H4v14h14v-5',
}
export const icon = (name) =>
  `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`
export const $ = (id) => document.getElementById(id)
export const txt = (id, value) => {
  const el = $(id)
  if (el.textContent !== String(value)) el.textContent = value
}
const drawn = new WeakMap()
export function html(id, markup) {
  const el = typeof id === 'string' ? $(id) : id
  if (drawn.get(el) !== markup) {
    el.innerHTML = markup
    drawn.set(el, markup)
  }
}
export function select(id, attr, active) {
  for (const btn of $(id).querySelectorAll(`[data-${attr}]`)) {
    const yes = btn.dataset[attr] === String(active)
    btn.classList.toggle('on', yes)
    btn.setAttribute('aria-pressed', String(yes))
  }
}
export const escape = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
export const empty = (s) => `<div class="empty">${escape(s)}</div>`
export const tint = (d) => (d > 0 ? 'up' : d < 0 ? 'down' : '')
export const plus = (d) => (d > 0 ? '+' : '')
const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
const decimal = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const fmt = (n) => (n == null ? '—' : whole.format(n))
export const money = (n) => (n == null ? '—' : 'NT$ ' + fmt(n / 100))
export const price = (p) => (!p ? '—' : p % 100 === 0 ? fmt(p / 100) : decimal.format(p / 100))
export const entry = (p) => (p ? (p / 100).toFixed(p % 100 === 0 ? 0 : 2) : '')
export const diff = (q) => (q.ref && q.price ? ((q.price - q.ref) * 100) / q.ref : 0)
export const pct = (q) => (q.ref ? plus(diff(q)) + diff(q).toFixed(2) + '%' : '—')
export const change = (n) => plus(n) + (n / 100).toFixed(n % 100 === 0 ? 0 : 2)
export const time = (s) =>
  s == null
    ? '—'
    : [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
        .map((n) => String(n).padStart(2, '0'))
        .join(':')
export const ymd = (day) => (day ? day.slice(0, 4) + '/' + day.slice(4, 6) + '/' + day.slice(6, 8) : '—')
export const sideName = (side) => (side === 'buy' ? '買進' : '賣出')
export const sideTint = (side) => (side === 'buy' ? 'up' : 'down')
export const actionName = (op) => ({ new: '新單', replace: '改價', cancel: '刪單', reduce: '減量' })[op]
const conditions = {
  CASH: ['現股', '買進', '賣出'],
  CASH_SELLING: ['先賣', '不可買', '現股先賣'],
  MARGIN: ['融資', '融資買進', '融資賣出'],
  SHORT_SELLING: ['融券', '融券回補', '融券賣出'],
}
export const condName = c => c === 'CASH_SELLING' ? '現股先賣' : conditions[c || 'CASH']?.[0] || '待核對'
export const tradeName = o => conditions[o.condition || 'CASH']?.[o.side === 'buy' ? 1 : 2] || '待核對'
export const shortPosition = c => c === 'SHORT_SELLING' || c === 'CASH_SELLING'
export function setupCondition(select) {
  for (const [key, [name]] of Object.entries(conditions)) select.add(new Option(name, key))
  select.value = 'CASH'
  select.title = '交易類別 · 先賣限現股當沖賣出，買回請用現股買進。融券買進為回補。'
}
export const pendingText = (o) =>
  `${actionName(o.op)} · ${tradeName(o)} ${o.price ? price(o.price) + ' 元' : '市價'} × ${fmt(o.qty)} 張`
export const statusName = (s) =>
  ({
    open: '委託中',
    partial: '部分成交',
    waiting: '等待觸價',
    cancelled: '已刪除',
    filled: '已成交',
    expired: '已失效',
    pending: '待回報',
    rejected: '遭拒',
  })[s]
export const active = (o) => ['open', 'waiting', 'partial'].includes(o.status)
export const facts = (rows) =>
  `<dl class="facts">${rows
    .map(([label, val, css = '']) => `<dt>${label}</dt><dd class="${css}">${val}</dd>`)
    .join('')}</dl>`
export const table = (cols, rows) =>
  `<table><thead><tr>${cols.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>`

export const listen = (id, attr, fn, type = 'click') => {
  $(id).addEventListener(type, (e) => {
    const button = e.target.closest(`[data-${attr}]`)
    if (button && !button.disabled) fn(button.dataset[attr], button, e)
  })
}
export const click = (id, fn) => $(id).addEventListener('click', fn)
let timer
export function toast(message, fail = false) {
  clearTimeout(timer)
  txt('toast', message)
  $('toast').classList.toggle('fail', fail)
  $('toast').hidden = false
  timer = setTimeout(
    () => {
      $('toast').hidden = true
    },
    fail ? 5200 : 2800,
  )
}
export const store = {
  get(key, fallback) {
    try {
      return JSON.parse(localStorage.getItem('spt.1.' + key)) ?? fallback
    } catch {
      return fallback
    }
  },
  set(key, value) {
    try {
      localStorage.setItem('spt.1.' + key, JSON.stringify(value))
    } catch {
      /* Session only */
    }
  },
}
export function limitSummary(limits) {
  if (!limits) return ''
  return [
    limits.lots && fmt(limits.lots) + ' 張',
    limits.amount && fmt(limits.amount) + ' 元',
    limits.orders && '模擬 ' + fmt(limits.orders) + ' 筆',
    limits.capital && '模擬本金 ' + fmt(limits.capital) + ' 元',
  ].filter(Boolean).join(' · ')
}

export function limitIssue(limits, qty, price, created, lot, available = null, market = false) {
  if (!limits || !Number.isSafeInteger(qty) || qty <= 0) return ''
  if (limits.lots && qty > limits.lots) return '超過個人上限 ' + fmt(limits.lots) + ' 張'
  if (limits.orders && created >= limits.orders) return '已達本次模擬新單上限 ' + fmt(limits.orders) + ' 筆'
  const basis = market ? '按價格上界計算，' : ''
  if (limits.amount && price && price * qty * lot > limits.amount * 100)
    return basis + '超過個人上限 ' + fmt(limits.amount) + ' 元'
  if (limits.capital && available != null && price && price * qty * lot > available)
    return basis + '超過個人設定的模擬可用資金'
  return ''
}

export function dialog(title, content, wide = false) {
  txt('modalTitle', title)
  $('body').innerHTML = content
  $('modal').classList.toggle('wide', wide)
  if (!$('modal').open) $('modal').showModal()
  $('modal').scrollTop = 0
}
export function initUI() {
  document.querySelectorAll('[data-icon]').forEach((el) => {
    el.innerHTML = icon(el.dataset.icon)
  })
  click('closeModal', () => $('modal').close())
  $('modal').addEventListener('click', (e) => {
    const r = $('modal').getBoundingClientRect()
    if (
      e.target === $('modal') &&
      (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
    )
      $('modal').close()
  })
}
