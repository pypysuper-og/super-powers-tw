import { condName, tradeName } from './ui.js'
import { sparkRow } from './sparks.js'
import { missing, noDemo } from './products.js'
import { barScope, direction, flowSummary, tapeScope, usableTick } from './market-view.js'
import { drawRelative } from './relative.js'
import {
  html,
  escape,
  empty,
  table,
  fmt,
  pct,
  diff,
  tint,
  price,
  money,
  time,
  sideTint,
  statusName,
} from './ui.js'

import { colors } from './theme.js'
import { timeline, minute as fmtTime } from './chart.js'
import { chartSeries, seriesFor } from './history.js'

const sideColor = (n) => (n > 0 ? colors().red : n < 0 ? colors().green : colors().muted)
const sum = (arr) => arr.reduce((a, b) => a + b, 0)
const weighted = (arr) => sum(arr.map((row) => row[1]))
const badge = (n) => (n > 0 ? '+' : '') + n.toFixed(2) + '%'
const pair = (a, b, c = '') => `<div><small>${a}</small><b class="num ${c}">${b}</b></div>`
const stats = (rows) => `<div class="panelFacts">${rows.map((r) => pair(...r)).join('')}</div>`
const ratio = (a, b) => (a + b > 0 ? (100 * a) / (a + b) : 0)
const split = (a, b, c = 0) =>
  `<div class="splitBar"><i style="flex:${a}"></i><i style="flex:${c}"></i><i style="flex:${b}"></i></div>`

// Charts share the main SSE snapshot. No per-panel stream or quote subscription.
const plots = new WeakMap()
// Match by trading day and minute, even across charts of different widths.
// Pointer movement changes only small overlays, never a subscription or canvas.
let cursor = null,
  scheduled = false
function updateGuides(board) {
  if (scheduled) return
  scheduled = true
  requestAnimationFrame(() => {
    scheduled = false
    if (cursor && !cursor.source.isConnected) cursor = null
    for (const canvas of board.querySelectorAll('.miniChart canvas')) {
      plots.get(canvas)?.display(cursor)
    }
  })
}
export function plot(host, bars, q, trend, measure = true, detail) {
  const history = seriesFor(q.symbol)
  const input = [trend, q.symbol, q.day, q.revision, q.chartMinute, q.chartActive, q.tickProblem,
    history?.revision, bars.length].join('/')
  if (!measure && plots.get(host.querySelector('canvas'))?.input === input) return
  const view = chartSeries(bars, q, history)
  bars = view.bars
  q = view.quote
  if (!bars.length || !q.price) return html(host, empty('等待逐筆成交建立分 K'))
  html(
    host,
    '<div class="miniChart"><div class="miniScope"></div><div class="miniLegend"></div><div class="plotArea"><canvas tabindex="0" aria-label="走勢與成交量，用左右鍵對照同一分鐘"></canvas><i class="plotGuide" hidden></i></div></div>',
  )
  const scope = host.querySelector('.miniScope')
  const caption = (view.loaded ? '當日回補 ' + view.loaded + ' 根 · ' : '') + (q.tickProblem && !q.chartActive ? '暫停更新 · ' : '') +
    (detail?.barStart != null ? barScope(detail, true) : '本段分 K 自 ' + fmtTime(bars[0][0]) + ' 起')
  if (scope.textContent !== caption) scope.textContent = caption
  const el = host.querySelector('canvas')
  const last = plots.get(el)
  // A layout read between two chart writes forces a synchronous reflow.
  // Refresh dimensions when the tile mounts, becomes visible or is resized.
  const w = measure || !last ? el.clientWidth : last.w
  const h = measure || !last ? el.clientHeight : last.h
  if (w < 45 || h < 30) return
  const ratio = Math.min(window.devicePixelRatio || 1, 2)
  const key = [w, h, ratio, input].join('/')
  if (last?.key === key) return
  bars = timeline(bars, 1, q)
  if (!bars.length) return html(host, empty('交易時段內尚無成交'))
  const points = trend ? bars : bars.slice(-Math.max(15, Math.floor((w - 68) / 6)))
  const c = el.getContext('2d')
  if (!last || last.w !== w || last.h !== h || last.ratio !== ratio) {
    el.width = Math.round(w * ratio)
    el.height = Math.round(h * ratio)
    c.setTransform(ratio, 0, 0, ratio, 0, 0)
  } else c.clearRect(0, 0, w, h)
  const r = w - 56,
    left = 9,
    top = 10,
    bottom = h - 22,
    floor = top + (bottom - top) * 0.74
  const low = Math.min(...points.map((b) => b[3]), trend && q.ref ? q.ref : Infinity)
  const high = Math.max(...points.map((b) => b[2]), trend ? q.ref : 0)
  const pad = Math.max((high - low) * 0.08, 1)
  const y = (p) => floor - ((p - low + pad) / (high - low + pad * 2)) * (floor - top)
  const maxVol = Math.max(1, ...points.map((b) => b[5]))
  const dx = (r - left) / points.length,
    x = (i) => left + dx * (i + 0.5)
  const line = (x1, y1, x2, y2, color, wide = 1) => {
    c.beginPath()
    c.strokeStyle = color
    c.lineWidth = wide
    c.moveTo(x1, y1)
    c.lineTo(x2, y2)
    c.stroke()
  }
  c.font = '11px Consolas, monospace'
  c.textBaseline = 'middle'
  const labels = high === low ? [high] : h < 140 ? [high, low] : [high, (low + high) / 2, low]
  for (const p of labels) {
    line(left, y(p), r, y(p), colors()['line'])
    c.fillStyle = colors()['muted']
    c.textAlign = 'left'
    c.fillText(price(Math.round(p)), r + 5, y(p))
  }
  const step = Math.max(1, Math.ceil(points.length / Math.max(1, Math.floor(r / 90))))
  c.textAlign = 'center'
  for (let i = 0; i < points.length; i += step) {
    line(x(i), top, x(i), bottom, colors()['hair'])
    c.fillStyle = colors()['muted']
    c.fillText(fmtTime(points[i][0]), Math.max(x(i), 25), h - 9)
  }
  const bw = Math.min(10, Math.max(1, dx * 0.68))
  for (let i = 0; i < points.length; i++) {
    const [, o, hi, lo, close, v] = points[i],
      u = x(i)
    if (v === null) continue
    const col = sideColor(close - o)
    c.fillStyle = col + '72'
    const vh = ((bottom - floor - 4) * v) / maxVol
    c.fillRect(u - bw / 2, bottom - vh, bw, vh)
    if (!trend) {
      line(u, y(hi), u, y(lo), col)
      c.fillStyle = col
      c.fillRect(u - bw / 2, Math.min(y(o), y(close)), bw, Math.max(1.3, Math.abs(y(o) - y(close))))
    }
  }
  if (trend) {
    if (q.ref) {
      c.setLineDash([4, 4])
      line(left, y(q.ref), r, y(q.ref), colors()['axis'])
      c.setLineDash([])
    }
    const grad = c.createLinearGradient(0, top, 0, floor)
    grad.addColorStop(0, colors()['graph-top'])
    grad.addColorStop(1, colors()['graph-bottom'])
    c.strokeStyle = colors().graph
    c.lineWidth = 1.7
    c.fillStyle = grad
    for (let i = 0; i < points.length;) {
      if (points[i][5] === null) {
        i++
        continue
      }
      const first = i
      c.beginPath()
      c.moveTo(x(i), y(points[i][4]))
      while (++i < points.length && points[i][5] !== null) c.lineTo(x(i), y(points[i][4]))
      c.stroke()
      c.lineTo(x(i - 1), floor)
      c.lineTo(x(first), floor)
      c.closePath()
      c.fill()
    }
    c.beginPath()
    c.fillStyle = colors().graph
    c.arc(x(points.length - 1), y(q.price), 3, 0, Math.PI * 2)
    c.fill()
  } else {
    c.setLineDash([3, 4])
    line(left, y(q.price), r, y(q.price), sideColor(q.price - q.ref) + 'cc')
    c.setLineDash([])
  }
  const legend = host.querySelector('.miniLegend')
  const guide = host.querySelector('.plotGuide')
  const live = `<b class="${tint(diff(q))}">${price(q.price)}　${pct(q)}</b>　${trend ? '分時收盤價' : '1 分 K'}　${fmtTime(points.at(-1)[0])}　量 ${fmt(points.at(-1)[5])}`
  const quiet = (b) => b[5] === 0 ? '　無成交' : ''
  const display = (cursor) => {
    const i = cursor && cursor.day === q.day ? points.findIndex((p) => p[0] === cursor.minute) : -1
    const b = points[i]
    guide.hidden = !b || b[5] === null
    if (!b) {
      if (legend.hasAttribute('data-minute')) delete legend.dataset.minute
      html(legend, cursor ? fmtTime(cursor.minute) + '　此圖沒有同時段資料' : live + quiet(points.at(-1)))
      return
    }
    legend.dataset.minute = String(b[0])
    if (b[5] === null) return html(legend, fmtTime(b[0]) + '　行情中斷，無資料')
    guide.style.setProperty('--at', x(i) + 'px')
    guide.style.setProperty('--close', y(b[4]) + 'px')
    const label =
      w < 440
        ? `收 ${price(b[4])}　量 ${fmt(b[5])}`
        : `開 ${price(b[1])}　高 ${price(b[2])}　低 ${price(b[3])}　收 ${price(b[4])}　量 ${fmt(b[5])}`
    html(legend, '<b>' + fmtTime(b[0]) + '</b>　' + label + quiet(b))
  }
  const board = host.closest('#board')
  const point = (i) => {
    const minute = points[Math.max(0, Math.min(points.length - 1, i))][0]
    if (!board) return display({ minute, day: q.day })
    if (cursor?.source === el && cursor.minute === minute && cursor.day === q.day) return
    cursor = { source: el, minute, day: q.day }
    updateGuides(board)
  }
  const clear = () => {
    if (!board) return display(null)
    if (cursor?.source !== el) return
    cursor = null
    updateGuides(board)
  }
  plots.set(el, { input, key, display, w, h, ratio })
  el.onpointermove = (e) => point(Math.floor((e.offsetX - left) / dx))
  el.onpointerleave = el.onpointercancel = el.onblur = clear
  el.onkeydown = (e) => {
    if (e.key === 'Escape') {
      clear()
      return
    }
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
    e.preventDefault()
    const i = cursor ? points.findIndex((p) => p[0] === cursor.minute) : -1
    point(
      e.key === 'Home'
        ? 0
        : i < 0 || e.key === 'End'
          ? points.length - 1
          : i + (e.key === 'ArrowLeft' ? -1 : 1),
    )
  }
  if (cursor && !cursor.source.isConnected) cursor = null
  display(board ? cursor : null)
}

export function depth(detail, q, pressure) {
  const { bids, asks } = detail
  if (!bids.length && !asks.length) return empty(escape(q.bookProblem || '等待五檔報價'))
  const a = weighted(bids),
    b = weighted(asks)
  const bar =
    a + b === 0
      ? empty('委買賣量皆為零，無法計算占比')
      : `<div class="pressure"><div><span class="up">委買 ${fmt(a)}</span><span class="down">委賣 ${fmt(b)}</span></div>${split(a, b)}
 <div><strong class="up">${ratio(a, b).toFixed(1)}%</strong><small>${time(detail.bookSecond)}</small><strong class="down">${ratio(b, a).toFixed(1)}%</strong></div></div>`
  const label = '<div class="bookScope">即時五檔掛單量' + (!a || !b ? '（單邊）' : '') + '</div>'
  if (pressure) return label + bar
  const max = Math.max(...bids.concat(asks).map((b) => b[1]), 1)
  const side = (v) => (v ? `<span class="${q.ref ? tint(v[0] - q.ref) : ''}">${price(v[0])}</span>` : '—')
  return (
    table(
      ['買量', '買價', '賣價', '賣量'],
      Array.from({ length: 5 }, (_, i) => {
        const bid = bids[i],
          ask = asks[i]
        return `<tr><td class="depthBid" style="--volume:${(100 * (bid?.[1] || 0)) / max}%">${fmt(bid?.[1])}</td><td>${side(bid)}</td><td>${side(ask)}</td><td class="depthAsk" style="--volume:${(100 * (ask?.[1] || 0)) / max}%">${fmt(ask?.[1])}</td></tr>`
      }),
    ) + label + bar
  )
}

function profile(detail) {
  const { tape } = detail
  if (!tape.length) return empty('等待逐筆成交')
  const volume = new Map()
  for (const [, p, v] of tape) volume.set(p, (volume.get(p) || 0) + v)
  const max = Math.max(...volume.values())
  return (
    `<div class="coverage">${escape(tapeScope(detail))}</div>` +
    table(
      ['價格', '分布', '成交量'],
      [...volume]
        .sort((a, b) => b[0] - a[0])
        .map(
          ([p, v]) =>
            `<tr><td>${price(p)}</td><td class="miniMeter"><i style="width:${(100 * v) / max}%"></i></td><td>${fmt(v)}</td></tr>`,
        ),
    )
  )
}

function watchPanel(host, state, ctx, studio) {
  if (!state.watch.length) return html(host, empty('尚未加入自選股'))
  const trend = studio.sparksOn
  const listKey = state.watch.join(',') + '/' + (state.labelVersion || 0)
  if (
    host.watchList !== listKey ||
    host.trends !== trend ||
    !host.firstElementChild?.classList.contains('scanList')
  ) {
    const buttons = state.watch.map(
      (code) =>
        `<button data-focus="${code}"><span>${escape(ctx.name(code))}<small>${code}</small></span>${trend ? sparkRow(code) : ''}<b></b><span></span></button>`,
    )
    html(host, `<div class="scanList${trend ? ' withSparks' : ''}">${buttons.join('')}</div>`)
    host.watchList = listKey
    host.trends = trend
  }
  for (const row of host.firstElementChild.children) {
    const code = row.dataset.focus,
      q = state.quotes[code]?.snapshot || state.quotes[code] || {}
    row.classList.toggle('selected', studio.selectedSymbol === code)
    const valid = !!(q?.price && q.ref)
    if (row.lastPrice === q.price && row.reference === q.ref && row.valid === valid) continue
    row.valid = valid
    row.lastPrice = q.price
    row.reference = q.ref
    const change = valid ? tint(diff(q)) : ''
    const percent = row.lastElementChild,
      value = percent.previousElementSibling
    const last = valid ? price(q.price) : '—',
      delta = valid ? pct(q) : missing(state.config, code) || noDemo(state.config, code) ? '無行情' : '待更新'
    if (value.textContent !== last) value.textContent = last
    if (percent.textContent !== delta) percent.textContent = delta
    if (percent.className !== change) value.className = percent.className = change
  }
}

export function drawPanel(host, p, state, detail, ctx, studio, force = true) {
  const { kind } = p,
    sym = p.symbol || state.symbol
  const quotes = state.quotes,
    q = quotes[sym],
    f = state.frame,
    ledger = state.paper
  if (!q || !detail) {
    host.lastBook = null
    return html(host, empty('同步行情中…'))
  }
  if (kind === 'watch' && studio) return watchPanel(host, state, ctx, studio)
  if (noDemo(state.config, sym) && ['candles', 'trend', 'summary', 'pressure', 'depth', 'tape', 'profile'].includes(kind))
    return html(host, empty('離線未提供此商品的合成行情'))
  const { name, sector, mark, signalsTable } = ctx
  const stale = Boolean(f?.issue || (studio && !studio.fresh))
  const visible = ['movers', 'volume', 'sectors', 'breadth', 'heat'].includes(kind)
    ? stale ? [] : state.config.order.map((s) => quotes[s]).filter(usableTick)
    : null
  if (visible && !visible.length) return html(host, empty('等待有效的訂閱股成交'))
  const go = (s) => `<button data-focus="${s}">${s} ${name(s)}</button>`
  const rows = (list, cols, row, none) => (list.length ? table(cols, list.map(row)) : empty(none))
  let body = ''
  switch (kind) {
    case 'relative':
      return drawRelative(host, p, state, ctx, studio, force)
    case 'candles':
    case 'trend':
      return plot(host, detail.bars, stale ? { ...q, tickProblem: true, chartActive: false } : q, kind === 'trend', force, detail)
    case 'summary':
      if (!q.price) return html(host, empty('等待成交'))
      body = stats([
        ['成交價', price(q.price), tint(diff(q))],
        ['漲跌幅', q.price ? pct(q) : '—', tint(diff(q))],
        ['當日累計量', fmt(q.total)],
        ['開盤', price(q.open)],
        ['最高', price(q.high), 'up'],
        ['最低', price(q.low), 'down'],
      ])
      break
    case 'pressure':
    case 'depth': {
      const bookKey = [sym, q.day, q.bookRevision, q.ref, kind, q.bookProblem].join('/')
      if (studio && !force && host.lastBook === bookKey && host.querySelector('.pressure')) return
      host.lastBook = bookKey
      body = depth(detail, q, kind === 'pressure')
      break
    }
    case 'profile':
      body = (stale || q.tickProblem ? '<div class="dataScope gold">暫停更新</div>' : '') + profile(detail)
      break
    case 'tape':
      body = flowSummary(detail, stale || q.tickProblem) + rows(
        detail.tape,
        ['時間', '成交價', '單量', '內外盤估計'],
        ([sec, px, v, side], i) =>
          `<tr><td>${time(sec)}</td><td class="${tint(px - q.ref)}">${price(px)}</td><td>${fmt(v)}</td><td class="${tint(side)}">${direction(side, detail.tapeReasons?.[i])}</td></tr>`,
        '等待逐筆成交',
      )
      break
    case 'heat': {
      const all = visible
      const n = all.length
      body =
        `<div class="tiles" style="--cols:${n <= 3 ? n : Math.round(Math.sqrt(n * 1.4))}">` +
        all
          .map((a) => {
            const d = diff(a),
              c = sideColor(d)
            return `<button class="${a.symbol === sym ? 'chosen' : ''}" data-focus="${a.symbol}" style="--block:${c}; background-color:color-mix(in srgb,${c} ${Math.min(68, Math.abs(d) * 10 + 9)}%,var(--panel))"><small>${a.symbol}</small><b>${name(a.symbol)}</b><span>${a.price ? pct(a) : '—'}</span></button>`
          })
          .join('') +
        '</div>'
      break
    }
    case 'watch':
    case 'movers':
    case 'volume': {
      const byVol = kind === 'volume'
      const data =
        kind === 'watch'
          ? state.watch.map((s) => quotes[s]).filter(Boolean)
          : visible.sort((a, b) => (byVol ? b.total - a.total : diff(b) - diff(a)))
      body = data.length
        ? `<div class="scanList">${data
            .map(
              (
                a,
              ) => `<button data-focus="${a.symbol}" class="${a.symbol === state.symbol ? 'selected' : ''}"><span>${name(a.symbol)}<small>${a.symbol}</small></span>
   <b class="${tint(diff(a))}">${byVol ? fmt(a.total) : price(a.price)}</b>
   <span class="${tint(diff(a))}">${a.price ? pct(a) : '—'}</span></button>`,
            )
            .join('')}</div>`
        : empty(kind === 'watch' ? '尚未加入自選股' : '尚無有效成交價')
      break
    }
    case 'sectors': {
      const groups = new Map()
      for (const a of visible) {
        const key = sector(a.symbol)
        if (!key || key === '未分類') continue
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key).push(a)
      }
      const data = [...groups.entries()]
        .map(([group, items]) => [
          group,
          items.length,
          sum(items.map(diff)) / items.length,
          items.sort((a, b) => diff(b) - diff(a))[0],
        ])
        .sort((a, b) => b[2] - a[2])
      body = rows(
        data,
        ['產業', '檔數', '等權漲跌', '領漲股'],
        ([group, n, d, a]) =>
          `<tr><td class="text">${escape(group)}</td><td>${n}</td><td class="${tint(d)}">${badge(d)}</td><td>${go(a.symbol)}</td></tr>`,
        '有效成交缺少產業分類，暫無排名',
      )
      break
    }
    case 'breadth': {
      const a = visible.filter((v) => diff(v) > 0).length,
        b = visible.filter((v) => diff(v) < 0).length,
        c = visible.length - a - b
      body = visible.length
        ? `<div class="breadth">${stats([
            ['上漲', a, 'up'],
            ['平盤', c],
            ['下跌', b, 'down'],
          ])}${split(a, b, c)}</div>`
        : empty('尚無有效成交價')
      break
    }
    case 'positions':
      if (ledger.broker && (!ledger.broker.inventoryReady || stale))
        return html(host, empty('庫存待核對，暫停估值' + (ledger.broker.inventoryTime ? ' · 上次 ' + ledger.broker.inventoryTime : '')))
      body = rows(
        ledger.positions.filter((p) => p.qty),
        ['商品', '持有張數', '現價', '未實現估算'],
        (pos) =>
          `<tr><td>${go(pos.symbol)} · ${condName(pos.condition)}</td><td>${fmt(pos.qty)}</td><td>${!stale && usableTick(quotes[pos.symbol]) ? price(quotes[pos.symbol].price) : '—'}</td><td class="${tint(mark(pos))}">${money(mark(pos))}</td></tr>`,
        ledger.broker ? (ledger.broker.inventoryReady ? '目前沒有可顯示的整張庫存' : '庫存待核對') : '尚無本機模擬庫存',
      )
      break
    case 'orders':
      body = rows(
        ledger.orders,
        ['商品', '方向', '委託價', '成交 / 委託', '狀態'],
        (o) =>
          `<tr><td>${go(o.symbol)}</td><td class="${sideTint(o.side)}">${tradeName(o)}</td><td>${o.price ? price(o.price) : '市價'}</td><td>${o.filled} / ${o.qty}</td><td class="text">${statusName(o.status)}</td></tr>`,
        ledger.broker ? '尚無本次追蹤商品的整張委託回報' : '尚無模擬委託，可至交易台預覽',
      )
      break
    case 'fills':
      body = rows(
        ledger.fills,
        ['時間', '商品', '方向', '成交價', '張數'],
        (o) =>
          `<tr><td>${time(o.second)}</td><td>${go(o.symbol)}</td><td class="${sideTint(o.side)}">${tradeName(o)}</td><td>${price(o.price)}</td><td>${fmt(o.qty)}</td></tr>`,
        ledger.broker ? '尚無整張成交回報' : '尚無模擬成交',
      )
      break
    case 'signals':
      body = signalsTable(f.steamer.signals)
      break
    case 'health': {
      const s = f.stats
      body = stats([
        ['事件 / 秒', fmt(s.rate)],
        ['本機引擎 P99', s.latency.p99 == null ? '—' : (s.latency.p99 / 1000).toFixed(2) + ' ms'],
        ['遺漏', fmt(s.dropped), s.dropped ? 'up' : ''],
        ['佇列', fmt(s.backlog)],
        ['最新成交', time(q.second)],
        ['最新五檔', time(detail.bookSecond)],
      ])
      break
    }
  }
  if (visible) {
    const unclassified = kind === 'sectors' ? visible.filter(a => !sector(a.symbol) || sector(a.symbol) === '未分類').length : 0
    const used = visible.length - unclassified
    const scope = state.config.source === 'demo' ? '合成股' : '訂閱股'
    body = `<div class="dataScope">${scope} · 計入 ${used}/${state.config.order.length} 檔${unclassified ? ' · 未分類 ' + unclassified + ' 檔' : ''}</div>` + body
  }
  if (kind === 'positions') body = '<div class="dataScope">' +
    (ledger.broker ? '訂閱整張 · ' + (ledger.broker.inventoryTime || '') : '本機模擬') + ' · 未另計費稅</div>' + body
  if (kind === 'orders' && ledger.orderCount > ledger.orders.length)
    body = '<div class="dataScope">在途與最近 ' + ledger.closedHistory + ' 筆結束委託</div>' + body
  if (kind === 'fills' && ledger.fillCount > ledger.fills.length)
    body = '<div class="dataScope">最近 ' + ledger.fills.length + ' 筆模擬成交</div>' + body
  html(host, body)
}
