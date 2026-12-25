import { html, escape, price, plus, toast } from './ui.js'

const groups = ['A', 'B', 'C']
import { colors } from './theme.js'
import { minute as label, tradingOffsets } from './chart.js'
const percent = (v) => plus(v) + v.toFixed(2) + '%'
const display = new WeakMap()

// A point is admitted only when all distinct symbols have a trade in that minute.
// The basis is the first trade of the first common minute, never a moving close.
export function compare(entries, start) {
  if (entries.length < 2) return { error: '請用 A／B／C 選擇至少兩檔不同股票' }
  if (entries.some((e) => !e.bars?.length || !e.day)) return { error: '等待各組建立當日分 K' }
  if (entries.some((e) => e.day !== entries[0].day)) return { error: '日期不同，等待同一交易日的行情' }
  const lookup = entries.map(
    (e) => new Map(e.bars.filter((b) => b[0] >= start && b[1] > 0 && b[4] > 0).map((b) => [b[0], b])),
  )
  const minutes = Array.from(lookup[0].keys()).filter((m) => lookup.every((series) => series.has(m)))
  if (!minutes.length) return { error: '起點後還沒有共同成交的分鐘，請調整時間或等待行情' }
  const first = minutes[0],
    end = minutes.at(-1)
  const base = lookup.map((rows) => rows.get(first)[1])
  const offsets = tradingOffsets(minutes, entries[0])
  const rows = minutes.map((m, i) => ({
    m,
    offset: offsets[i],
    values: lookup.map((series, i) => (series.get(m)[4] / base[i] - 1) * 100),
  }))
  return { rows, base, first, end, gaps: offsets.at(-1) + 1 - minutes.length }
}

async function setStart(host, studio, value) {
  if (!studio) return
  if (studio.saving) await studio.queue
  if (!host.isConnected) return
  const i = Number(host.closest('.tile').dataset.index)
  if (studio.current.panels[i]?.kind !== 'relative') return
  if ((studio.current.panels[i].start || '09:00') === value) return
  const panels = studio.current.panels.map((p, j) => (i === j ? { ...p, start: value } : p))
  if (!(await studio.save({ panels })) && host.isConnected)
    host.querySelector('input').value = studio.current.panels[i]?.start || '09:00'
}

function create(host, studio) {
  html(
    host,
    `<section class="relativePanel">
    <div class="relativeBar"><label>起點 <input aria-label="報酬率起點" type="time" min="09:00" max="13:30" required></label>
    <button data-from="09:00">開盤</button><button data-from="30" title="依目前最後一筆資料往前 30 分鐘，設為固定起點">往前 30 分</button>
    <span class="alignedTime"></span></div>
    <div class="strengthLegend"></div>
    <div class="strengthPlot"><canvas tabindex="0" aria-label="相對強弱折線圖，可用左右鍵對照"></canvas>
    <i hidden></i><div class="empty" hidden></div></div>
    <div class="strengthNote"></div>
    </section>`,
  )
  const panel = host.querySelector('.relativePanel')
  const current = {
    panel,
    canvas: panel.querySelector('canvas'),
    guide: panel.querySelector('i'),
    note: panel.querySelector('.strengthNote'),
    timestamp: panel.querySelector('.alignedTime'),
    legend: panel.querySelector('.strengthLegend'),
    empty: panel.querySelector('.empty'),
    field: panel.querySelector('input'),
  }
  const { field, canvas } = current
  field.disabled = !studio
  field.onchange = () => {
    if (!field.validity.valid || !field.value) {
      field.value = current.start
      toast('請選擇 09:00 至 13:30', true)
      return
    }
    setStart(host, studio, field.value)
  }
  for (const button of panel.querySelectorAll('button')) {
    button.disabled = !studio
    button.onclick = () => {
      const start =
        button.dataset.from === '30'
          ? label(Math.max(540, (current.lastMinute || 540) - 30))
          : button.dataset.from
      setStart(host, studio, start)
    }
  }
  canvas.onpointermove = (e) => {
    if (!current.data?.rows) return
    const { left, width } = canvas.getBoundingClientRect()
    const x = ((e.clientX - left) / width) * current.w
    const { rows } = current.data
    let index = 0
    for (let i = 1; i < rows.length; i++)
      if (Math.abs(current.x(rows[i]) - x) < Math.abs(current.x(rows[index]) - x)) index = i
    legend(current, index)
  }
  canvas.onpointerleave = canvas.onblur = () => legend(current)
  canvas.onkeydown = (e) => {
    if (!current.data?.rows || !['ArrowLeft', 'ArrowRight', 'Escape'].includes(e.key)) return
    e.preventDefault()
    e.stopPropagation()
    const n = current.data.rows.length
    legend(
      current,
      e.key === 'Escape'
        ? null
        : Math.max(0, Math.min(n - 1, (current.index ?? n - 1) + (e.key === 'ArrowLeft' ? -1 : 1))),
    )
  }
  display.set(host, current)
  return current
}
function legend(view, index = null) {
  const { data, entries } = view
  if (!data?.rows) return
  view.index = index
  const row = data.rows[index] || data.rows.at(-1)
  view.timestamp.textContent = label(row.m) + (index == null ? ' · 最新共同分鐘' : ' · 對照')
  html(
    view.legend,
    entries
      .map(
        (e, i) => `<span data-group="${e.group}" title="${escape(e.name)} · 起始價 ${price(data.base[i])}">
      <b>${e.groups.join('/')}</b> ${e.code} <em>${escape(e.name)}</em> <strong>${percent(row.values[i])}</strong></span>`,
      )
      .join(''),
  )
  view.guide.hidden = index == null
  if (index != null) view.guide.style.left = view.x(row) + 'px'
}

function paint(view) {
  const { canvas, w, h, ratio, data, entries } = view
  if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
    canvas.width = Math.round(w * ratio)
    canvas.height = Math.round(h * ratio)
  }
  const c = canvas.getContext('2d')
  c.setTransform(ratio, 0, 0, ratio, 0, 0)
  c.clearRect(0, 0, w, h)
  view.empty.hidden = !data.error
  if (data.error) {
    view.empty.textContent = data.error
    view.guide.hidden = true
    view.timestamp.textContent = ''
    html(view.legend, '')
    return
  }
  const { rows } = data
  const all = rows.flatMap((r) => r.values)
  const high = Math.max(...all, 0.025),
    low = Math.min(...all, -0.025)
  const span = high - low
  const top = 11,
    bottom = h - 22,
    right = w - 66,
    left = 9
  const spanMinutes = rows.at(-1).offset
  const x = (view.x = (row) => left + (right - left) * (spanMinutes ? row.offset / spanMinutes : 0.5))
  const y = (v) => top + (bottom - top) * ((high - v) / span)
  c.font = '11px Consolas,monospace'
  c.textBaseline = 'middle'
  c.textAlign = 'left'
  const marks =
    h < 110 ? [high, low] : [high, low, ...(high / span > 0.15 && -low / span > 0.15 ? [0] : [])]
  for (const mark of new Set([...marks, 0])) {
    c.beginPath()
    c.strokeStyle = mark === 0 ? colors().axis : colors().line
    c.setLineDash(mark === 0 ? [5, 4] : [])
    c.moveTo(left, y(mark))
    c.lineTo(right, y(mark))
    c.stroke()
    c.fillStyle = colors().muted
    if (marks.includes(mark)) c.fillText(mark === 0 ? '0%' : percent(mark), right + 7, y(mark))
  }
  c.setLineDash([])
  c.textAlign = 'center'
  let lastLabel = -Infinity
  for (const row of rows) {
    const at = Math.max(22, x(row))
    if (at - lastLabel < 65) continue
    c.fillText(label(row.m), at, h - 9)
    lastLabel = at
  }
  for (const [index, e] of entries.entries()) {
    c.strokeStyle = c.fillStyle = colors()[e.group.toLowerCase()]
    c.lineWidth = 1.75
    c.lineJoin = 'round'
    c.beginPath()
    for (const [i, row] of rows.entries()) {
      const px = x(row),
        py = y(row.values[index])
      if (i === 0 || row.offset !== rows[i - 1].offset + 1) {
        c.moveTo(px, py)
        c.fillRect(px - 1.5, py - 1.5, 3, 3)
      } else c.lineTo(px, py)
    }
    c.stroke()
    c.beginPath()
    c.arc(x(rows.at(-1)), y(rows.at(-1).values[index]), 3, 0, Math.PI * 2)
    c.fill()
    c.lineWidth = 1
  }
  legend(view, view.index < data.rows.length ? view.index : null)
}

export function drawRelative(host, p, state, ctx, studio, force) {
  let view = display.get(host)
  if (!view?.panel.isConnected) view = create(host, studio)
  const entries = []
  for (const group of groups) {
    const code = studio ? studio.links?.groups[group] : state.config.order[groups.indexOf(group)]
    if (!code) continue
    const prior = entries.find((e) => e.code === code)
    if (prior) {
      prior.groups.push(group)
      continue
    }
    const q = state.quotes[code]
    const current = studio && state.symbol === code
    const detail = studio ? (current ? state.frame.detail : studio.pinned[code]) : state.sampleDetails?.[code]
    const bars = current ? state.bars : detail?.bars
    entries.push({
      code,
      symbol: code,
      chartMarket: q?.chartMarket,
      chartSessions: q?.chartSessions,
      day: q?.day,
      group,
      groups: [group],
      name: ctx.name(code),
      bars,
      partial: detail?.partial,
      gap: detail?.gap,
      issue: q?.tickProblem,
    })
  }
  const start = p.start || '09:00'
  if (view.start !== start) {
    view.field.value = start
    view.start = start
  }
  const [hh, mm] = start.split(':').map(Number)
  const w = force || !view.w ? view.canvas.clientWidth : view.w
  const h = force || !view.h ? view.canvas.clientHeight : view.h
  if (w < 120 || h < 60) return
  const ratio = Math.min(window.devicePixelRatio || 1, 2)
  const stale = (studio && (!studio.fresh || state.frame.issue)) || entries.some((e) => e.issue)
  const key = [
    w,
    h,
    ratio,
    start,
    stale,
    ...entries.flatMap((e) => [
      e.groups.join(''),
      e.code,
      e.day,
      e.partial,
      e.gap,
      e.bars?.length,
      e.bars?.at(-1)?.[0],
      e.bars?.at(-1)?.[4],
      e.bars?.at(-2)?.[4],
    ]),
  ].join('/')
  if (view.key === key) return
  view.lastMinute = Math.max(540, ...entries.map((e) => e.bars?.at(-1)?.[0] || 0))
  const data = compare(entries, hh * 60 + mm)
  if (view.data?.first !== data.first) view.index = null
  Object.assign(view, { data, entries, w, h, ratio, key })
  view.note.textContent =
    (stale ? '行情待更新 · ' : '') +
    (data.error
      ? '以各組同日、同分鐘實際成交計算'
      : `共同基準 ${label(data.first)} 分 K 開盤價 · 各分鐘收盤價／最新成交價${data.gaps ? ' · 缺 ' + data.gaps + ' 分未補值' : ''}` +
        (entries.some(e => e.partial && e.bars?.[0]?.[0] === data.first) ? ' · 首根可能不完整' : '') +
        (entries.some(e => e.gap) ? ' · 接收曾中斷' : ''))
  view.note.classList.toggle('gold', !!stale)
  paint(view)
}
