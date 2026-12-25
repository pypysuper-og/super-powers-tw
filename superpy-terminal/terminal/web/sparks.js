import { html, price, tint } from './ui.js'
import { minute, tradingOffsets, tradingSession } from './chart.js'

// One series per symbol per window, shared by the watchlist and all its tiles.
// An observer unhooks detached rows and skips anything outside a scroll port.
const series = new Map()
// A historical projection outlives a full frame on the same SSE stream.
// It never supplies quotes, tape, volumes, signals or order prices.
const seeds = new Map()
let seedDay = ''
const visible = new Set()
let available = false,
  timer,
  lastDraw = -Infinity
const observer = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (isIntersecting && target.isConnected) visible.add(target)
    else visible.delete(target)
  }
  schedule()
})

customElements.define(
  'watch-spark',
  class extends HTMLElement {
    connectedCallback() {
      observer.observe(this)
    }
    disconnectedCallback() {
      observer.unobserve(this)
      visible.delete(this)
    }
  },
)

export const sparkRow = (s) => `<watch-spark data-code="${s}" aria-hidden="true"></watch-spark>`

export function acceptSparkHistory({ today, watch, updates }) {
  const keep = watch && new Set(watch)
  for (const code of seeds.keys()) {
    if (today !== seedDay || (keep && !keep.has(code))) {
      seeds.delete(code)
      if (series.has(code)) series.get(code).dirty = true
    }
  }
  seedDay = today
  for (const [code, [day, points]] of Object.entries(updates)) {
    seeds.set(code, { day, points })
    if (series.has(code)) series.get(code).dirty = true
  }
  schedule()
}

function append(item, minute, close) {
  const points = item.points,
    last = points.at(-1)
  if (!Number.isInteger(minute) || !close || (last && last[0] > minute)) return
  if (last && last[0] === minute) {
    if (last[1] === close) return
    last[1] = close
  } else {
    points.push([minute, close])
    if (points.length > 60) points.shift()
  }
  item.dirty = true
}

export function ingestSparks(f) {
  if (f.full) series.clear()
  available = !f.issue
  for (const code in f.quotes) {
    const q = f.quotes[code]
    const day = q.day || q.snapshot?.day || ''
    const ref = q.ref || (day && q.snapshot?.day === day ? q.snapshot.ref : 0)
    let item = series.get(code)
    if (!item || item.day !== day) {
      item = { points: [], day, symbol: code, chartMarket: q.chartMarket, chartSessions: q.chartSessions, dirty: true }
      series.set(code, item)
    }
    if (
      item.revision === q.revision &&
      item.problem === q.tickProblem &&
      item.ref === ref &&
      !f.sparks?.[code]
    )
      continue
    item.revision = q.revision
    item.problem = q.tickProblem
    item.gaps = q.chartGaps
    if (item.ref !== ref) item.dirty = true
    item.ref = ref
    if (f.sparks?.[code]) for (const point of f.sparks[code]) append(item, point[0], point[1])
    if (q.price && q.second != null) append(item, Math.floor(q.second / 60), q.price)
  }
  schedule()
}

export function pauseSparks(clear = false) {
  if (clear) {
    series.clear()
    seeds.clear()
    seedDay = ''
  }
  available = false
  schedule()
}
function schedule() {
  if (timer || document.hidden || !visible.size) return
  timer = setTimeout(paint, Math.max(0, Math.ceil(200 - (performance.now() - lastDraw))))
}
function paint() {
  timer = 0
  if (document.hidden) return
  lastDraw = performance.now()
  for (const el of visible) {
    const item = series.get(el.dataset.code)
    const seed = seeds.get(el.dataset.code)
    const back = seed && (!item?.day || seed.day === item.day) ? seed : null
    const valid = item && (item.points.length || back?.points.length)
    if (valid && item.dirty) draw(item, back)
    const shape = valid ? item.shape : '—'
    const title = valid ? (!available || (item.problem && item.points.length) ? '最後走勢 · ' : '') + item.title : '暫無有效走勢'
    if (el.title !== title) el.title = title
    if (el.shape === shape) continue
    el.shape = shape
    html(el, shape)
  }
}
function draw(item, back) {
  let data = item.points, loaded = 0
  const gaps = [...(item.gaps || [])]
  if (back && item.points.length < 60) {
    const live = new Map(item.points)
    const merged = new Map([...back.points, ...live])
    data = [...merged].sort((a, b) => a[0] - b[0]).slice(-60)
    loaded = data.filter(([m]) => !live.has(m)).length
    const last = back.points.at(-1)?.[0], first = item.points[0]?.[0]
    if (last + 1 < first && first <= tradingSession(last, item)?.[1]) gaps.push([last + 1, first])
  }
  const values = data.map((p) => p[1])
  const low = Math.min(...values),
    high = Math.max(...values),
    end = values.at(-1)
  const y = (v) => (high === low ? 12 : +(21 - ((v - low) * 18) / (high - low)).toFixed(1))
  const positions = tradingOffsets(data.map(p => p[0]), item)
  const range = positions.at(-1)
  const strokes = [[]]
  data.forEach(([m, v], i) => {
    if (i && gaps.some(([a, b]) => data[i - 1][0] + 1 < b && m > a && m > data[i - 1][0] + 1))
      strokes.push([])
    strokes.at(-1).push(`${range ? (3 + (positions[i] * 84) / range).toFixed(1) : 87},${y(v)}`)
  })
  const lines = strokes.map(points => points.length > 1
    ? `<polyline points="${points.join(' ')}" stroke-linejoin="round" stroke-width="1.35" vector-effect="non-scaling-stroke"/>`
    : `<circle cx="${points[0].split(',')[0]}" cy="${points[0].split(',')[1]}" r="1" fill="currentColor"/>`
  ).join('')
  const base =
    item.ref >= low && item.ref <= high
      ? `<path d="M1 ${y(item.ref)}H89" stroke-dasharray="3 3" opacity=".35"/>`
      : ''
  item.shape = `<svg class="${item.ref ? tint(end - item.ref) : ''}" viewBox="0 0 90 24" preserveAspectRatio="none" fill="none" stroke="currentColor">${base}${lines}<circle cx="87" cy="${y(end)}" r="2" fill="currentColor"/></svg>`
  const source = loaded ? ` · ${back.day} 回補 ${loaded} 根` : ''
  const coverage = `${minute(data[0][0])}–${minute(data.at(-1)[0])}${strokes.length > 1 ? ' · 部分時段缺資料' : ''}`
  item.title = `最近 ${values.length} 根分線 · ${coverage}${source} · 低 ${price(low)} · 高 ${price(high)} · 最新 ${price(end)}`
  item.dirty = false
}
