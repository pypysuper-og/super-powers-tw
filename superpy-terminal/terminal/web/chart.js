// A chart owns its viewport and drawing state. Tick ingestion never depends on its frame rate.
import { colors } from './theme.js'
import { studyData, drawStudies, extent } from './studies.js'
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
const num = (n) => String(n).padStart(2, '0')
const DAY = 1440
const localMinute = (m) => ((m % DAY) + DAY) % DAY
export function minute(m) {
  const n = localMinute(m)
  return num(Math.floor(n / 60)) + ':' + num(n % 60)
}

// The chart's time coordinate is local minutes relative to midnight on quote.day.
// Only observed dates contribute sessions. Never expand a weekend or holiday.
export function chartDate(day, m) {
  if (!/^\d{8}$/.test(day)) return ''
  const date = new Date(Date.UTC(+day.slice(0, 4), +day.slice(4, 6) - 1, +day.slice(6) + Math.floor(m / DAY)))
  return date.getUTCFullYear() + '/' + num(date.getUTCMonth() + 1) + '/' + num(date.getUTCDate())
}

export function tradingSession(m, quote) {
  // A dated schedule (including early closes) takes precedence over regular hours.
  if (quote.chartSessions) return quote.chartSessions.find(([start, end]) => start <= m && m <= end)
  const t = localMinute(m), midnight = m - t
  if (quote.chartMarket === 'TX' || (!quote.chartMarket && /^(TX|TXF|MTX|MXF|TMF)(?:\d+)?$/.test(quote.symbol))) {
    if (t >= 525 && t <= 825) return [midnight + 525, midnight + 825] // 08:45–13:45
    if (t >= 900 || t <= 300) {
      const start = midnight + 900 - (t <= 300 ? DAY : 0)
      return [start, start + 14 * 60] // 15:00–05:00, one continuous session
    }
  } else if (t >= 540 && t <= 810) return [midnight + 540, midnight + 810]
}

// Sparse traces keep elapsed minutes within a session. At a break the
// next observed point occupies the next position, exactly as in timeline().
export function tradingOffsets(minutes, quote) {
  let offset = 0, end = -Infinity
  return minutes.map((m, i) => {
    if (m > end) {
      end = tradingSession(m, quote)?.[1] ?? m
      if (i) offset++
    } else offset += m - minutes[i - 1]
    return offset
  })
}

const price = (p) => (p / 100).toFixed(p >= 100000 && p % 100 === 0 ? 0 : 2)
const short = (n) => (n >= 10000 ? (n / 10000).toFixed(1) + '萬' : String(n))

export function combine(bars, interval, quote = {}) {
  const step = Math.max(1, interval)
  const out = []
  let range
  for (const bar of bars) {
    const m = bar[0]
    if (!range || m > range[1] || m < range[0]) range = tradingSession(m, quote)
    if (!range) continue
    if (step === 1) {
      out.push(bar)
      continue
    }
    const [, o, h, l, c, v] = bar
    const at = range[0] + Math.floor((m - range[0]) / step) * step
    const tail = out.at(-1)
    if (!tail || tail[0] !== at) out.push([at, o, h, l, c, v])
    else {
      tail[2] = Math.max(tail[2], h)
      tail[3] = Math.min(tail[3], l)
      tail[4] = c
      tail[5] += v
    }
  }
  return out
}

// Aggregate only genuine trades first. A flat display bar must never set the
// opening price or extremes of a later print, including on multi-minute charts.
export function timeline(bars, interval, quote) {
  if (!bars.length) return []
  const step = Math.max(1, interval)
  const actual = combine(bars, step, quote)
  const out = []
  const fill = (until, clock = false) => {
    const last = out.at(-1)
    if (!last || last[0] + step >= until) return
    const end = tradingSession(last[0], quote)[1]
    // Do not project a stale close into the next session, even if a clock
    // keeps ticking. Data gaps inside one session still occupy their minutes.
    if (!clock && until > end) return
    until = Math.min(until, end + 1)
    const close = last[4]
    for (let at = last[0] + step; at < until; at += step) {
      // null reserves time for lost data, zero means an observed quiet interval.
      const gap = quote.chartGaps?.some(([start, end]) => at < end && at + step > start)
      out.push([at, close, close, close, close, gap ? null : 0])
    }
  }
  for (const bar of actual) {
    fill(bar[0])
    out.push(bar)
  }
  if (quote.chartMinute != null) fill(quote.chartMinute + 1, true)
  return out
}

// New three-line break, using completed one-minute closes. Extend on a
// strict new extreme. With three consecutive lines, a reversal must clear
// all three bodies; before then it must clear the last body. Equal is a hold.
export function threeLineBreak(bars, quote) {
  const lines = []
  let run = 0, anchor, reset = false, through
  const current = quote.chartMinute ?? (quote.second != null ? Math.floor(quote.second / 60) : null)
  for (const [at, , , , close, volume] of bars) {
    const session = tradingSession(at, quote)
    if (!session || !close || !(volume > 0)) continue
    if (current != null && (at > current || (at === current && current < session[1]))) continue
    if (through != null && quote.chartGaps?.some(([a, b]) => through + 1 < b && at > a && at > through + 1)) {
      lines.length = 0
      run = 0
      anchor = undefined
      reset = true
    }
    through = at
    if (anchor == null) {
      anchor = close
      continue
    }
    const last = lines.at(-1)
    const high = last ? Math.max(last.open, last.close) : anchor
    const low = last ? Math.min(last.open, last.close) : anchor
    const upper = run <= -3 ? lines.at(-3).open : high
    const lower = run >= 3 ? lines.at(-3).open : low
    if (close > upper) {
      lines.push({ at, open: high, close })
      run = Math.max(0, run) + 1
    } else if (close < lower) {
      lines.push({ at, open: low, close })
      run = Math.min(0, run) - 1
    }
  }
  return { lines, through, reset, run }
}

function average(data, size) {
  let sum = 0, count = 0
  return data.map((b, i) => {
    if (b[5] === null) {
      sum = count = 0
      return null
    }
    sum += b[4]
    if (++count > size) sum -= data[i - size][4]
    return count >= size ? sum / size : null
  })
}

function spacing(span, slots) {
  const step = span / slots,
    power = 10 ** Math.floor(Math.log10(step))
  return Math.max(1, [1, 2, 2.5, 5, 10].find((x) => x * power >= step) * power)
}

export class Chart {
  constructor(canvas, onPick, snap, showOrders, panel = null) {
    this.canvas = canvas
    this.initialLabel = canvas.getAttribute('aria-label')
    this.ctx = canvas.getContext('2d')
    this.panel = panel
    this.legend = panel ? panel.querySelector('.studyLegend') : document.querySelector('#legend')
    this.message = panel ? panel.querySelector('.studyMessage') : document.querySelector('#chartMessage')
    this.onPick = onPick
    this.showOrders = showOrders
    this.snap = snap
    this.interval = 1
    this.showMA = !panel
    this.recipe = null
    this.mode = ''
    this.lines = new Map()
    this.symbol = ''
    this.data = []
    this.orders = []
    this.dirty = false
    this.count = 96
    this.offset = 0
    this.mouse = null
    this.drag = null
    new ResizeObserver(() => this.paint()).observe(canvas)
    canvas.addEventListener('pointermove', (e) => {
      if (this.drag && this.scale) {
        this.offset = clamp(
          this.drag.offset + Math.round((e.clientX - this.drag.x) / this.scale.dx),
          0,
          Math.max(0, this.data.length - this.scale.n),
        )
        this.drag.moved ||= Math.abs(e.clientX - this.drag.x) > 4
      }
      this.mouse = [e.offsetX, e.offsetY]
      this.paint()
    })
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return
      this.drag = { x: e.clientX, offset: this.offset, moved: false }
      canvas.setPointerCapture(e.pointerId)
    })
    canvas.addEventListener('pointerup', (e) => {
      if (this.drag && !this.drag.moved && this.scale && this.mode && e.offsetY <= this.scale.split) {
        this.apply(this.snap(this.scale.value(e.offsetY)))
      }
      this.drag = null
    })
    canvas.addEventListener('pointercancel', () => {
      this.drag = null
    })
    canvas.addEventListener('pointerleave', () => {
      this.mouse = null
      this.paint()
    })
    canvas.addEventListener(
      'wheel',
      (e) => {
        if (!this.scale) return
        e.preventDefault()
        this.count = clamp(this.scale.n + Math.sign(e.deltaY) * 8, 12, Math.max(this.data.length, 12))
        this.paint()
      },
      { passive: false },
    )
    canvas.addEventListener('keydown', (e) => {
      if (!this.scale) return
      const { start, n, x, y } = this.scale
      if (e.key === 'Enter' && !this.panel) {
        const point = this.data[this.cursor ?? this.data.length - 1]
        if (point && point[5] !== null) this.apply(point[4])
      } else if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault()
        const i = clamp((this.cursor ?? start + n - 1) + (e.key === 'ArrowLeft' ? -1 : 1), start, start + n - 1)
        this.mouse = [x(i), y(this.data[i][4])]
        this.paint()
      }
    })
  }
  apply(p) {
    if (p <= 0) return
    if (this.mode === 'line') this.lines.set(this.symbol, p)
    else if (!this.panel && !this.quote.displayOnly) this.onPick(p)
    this.mode = ''
    this.paint()
  }
  reset() {
    this.offset = 0
    this.count = this.canvas.clientWidth < 520 ? 48 : 96
    this.mouse = null
    this.cursor = null
    this.mode = ''
    this.drag = null
    this.paint()
  }
  update(symbol, bars, quote, orders, interval = this.interval) {
    if (symbol !== this.symbol || interval !== this.interval || this.day !== quote.day ||
        this.quote?.multiDay !== quote.multiDay) this.reset()
    this.symbol = symbol
    this.day = quote.day
    this.interval = interval
    this.orders = orders
    this.quote = quote.symbol ? quote : { ...quote, symbol }
    this.data = timeline(bars, interval, this.quote)
    this.ma = [average(this.data, 5), average(this.data, 20)]
    this.study = this.recipe && interval !== 0
      ? studyData(this.data, { ...this.recipe, interval }, this.quote.chartGaps || []) : null
    // Market updates already run inside the terminal's animation frame. Draw the quote and
    // chart at the same revision before returning control to the browser.
    this.dirty = false
    this.draw()
  }
  paint() {
    if (!this.dirty) {
      this.dirty = true
      requestAnimationFrame(() => {
        if (!this.dirty) return
        this.dirty = false
        this.draw()
      })
    }
  }
  draw() {
    const cset = colors()
    const { red, green, muted: gray, line: grid, gold: ma5, ma: ma20, graph: blue } = cset
    const c = this.ctx,
      canvas = this.canvas,
      width = canvas.clientWidth,
      height = canvas.clientHeight
    if (!width || !height) return
    const dpr = window.devicePixelRatio || 1
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
    }
    c.setTransform(dpr, 0, 0, dpr, 0, 0)
    c.clearRect(0, 0, width, height)
    const hasLine = this.lines.has(this.symbol)
    for (const id of this.panel ? [] : ['line', 'pick']) {
      const btn = document.getElementById(id)
      const on = id === this.mode || (id === 'line' && hasLine)
      btn.classList.toggle('on', on)
      btn.setAttribute('aria-pressed', String(on))
    }
    if (!this.study || !this.data.length) {
      delete canvas.dataset.indicatorValues
      delete canvas.dataset.indicatorMinute
      delete canvas.dataset.studyReady
      for (const k of ['barCount', 'panes', 'overlays', 'paneTop', 'symbol']) delete canvas.dataset[k]
      if (this.initialLabel == null) canvas.removeAttribute('aria-label')
      else canvas.setAttribute('aria-label', this.initialLabel)
    }
    if (!this.data.length) {
      for (const k of ['drawnSymbol', 'drawnInterval', 'drawnRevision']) delete canvas.dataset[k]
      delete this.canvas.dataset.minute
      this.showOrders([])
      this.message.textContent = this.quote?.tickProblem || '等待逐筆成交，收到後開始繪圖'
      this.legend.textContent = ''
      this.scale = null
      return
    }
    this.message.textContent = ''
    canvas.dataset.drawnSymbol = this.symbol
    canvas.dataset.drawnInterval = this.interval
    canvas.dataset.drawnRevision = this.renderRevision ?? ''
    const data = this.data
    const n = Math.min(this.count, data.length, Math.max(12, Math.floor(width / 4)))
    this.offset = clamp(this.offset, 0, data.length - n)
    const start = data.length - n - this.offset,
      end = start + n
    const bars = data.slice(start, end)
    const left = 13,
      right = Math.max(left + 1, width - (width < 460 ? 54 : 67)),
      top = this.study?.overlays.length ? 52 : 38
    const paneCount = this.study?.panes.length || 0
    const bottom = height - 25,
      paneHeight = Math.min(150, Math.round((bottom - top) * (paneCount === 1 ? .31 : .245))),
      paneTop = bottom - paneCount * paneHeight,
      volumeBottom = paneTop - (paneCount ? 5 : 0),
      split = Math.max(top + 8, Math.round(volumeBottom * (paneCount ? .82 : .78))),
      volumeTop = Math.min(volumeBottom - 2, split + (paneCount ? 9 : 15))
    const dx = (right - left) / Math.max(n + 2, 9)
    const x = (i) => left + dx * (i - start + 0.6)
    const body = clamp(Math.floor(dx * 0.68), 2, 15)
    const isLine = this.interval === 0
    let max = Math.max(...bars.map((b) => (isLine ? b[4] : b[2])))
    let min = Math.min(...bars.map((b) => (isLine ? b[4] : b[3])))
    if (this.study) {
      const [lower, upper] = extent(this.study.overlays, start, end)
      min = Math.min(min, lower * 100)
      max = Math.max(max, upper * 100)
    }
    if (this.showMA)
      for (const series of this.ma) {
        for (const v of series.slice(start, end))
          if (v) {
            max = Math.max(max, v)
            min = Math.min(min, v)
          }
      }
    const padding = Math.max((max - min) * 0.1, max * 0.0014, 1)
    const hi = max + padding,
      lo = min - padding
    const y = (p) => top + ((hi - p) / (hi - lo)) * (split - top)
    const peak = Math.max(1, ...bars.map((b) => b[5]))
    const value = (py) => hi - ((clamp(py, top, split) - top) * (hi - lo)) / (split - top)
    this.scale = { start, n, x, y, value, dx, split }
    c.textBaseline = 'middle'
    c.font = '12px "Cascadia Mono", Consolas, monospace'
    const line = (x0, y0, x1, y1, color = grid, dash = []) => {
      c.strokeStyle = color
      c.lineWidth = 1
      c.setLineDash(dash)
      c.beginPath()
      c.moveTo(Math.round(x0) + 0.5, Math.round(y0) + 0.5)
      c.lineTo(Math.round(x1) + 0.5, Math.round(y1) + 0.5)
      c.stroke()
      c.setLineDash([])
    }
    const label = (text, px, py, color = gray, align = 'left') => {
      c.fillStyle = color
      c.textAlign = align
      c.fillText(text, px, py)
    }
    const badge = (text, py, fill, ink = cset['on-accent']) => {
      const at = clamp(py, 12, bottom - 10)
      c.fillStyle = fill
      c.beginPath()
      c.roundRect(right + 2, at - 10, width - right - 5, 20, 3)
      c.fill()
      label(text, (right + width) / 2, at, ink, 'center')
    }
    const yt = spacing(hi - lo, clamp((split - top) / 47, 2, 9))
    for (let p = Math.ceil(lo / yt) * yt; p <= hi; p += yt) {
      line(left, y(p), right, y(p))
      const overlapsLast = !this.offset && Math.abs(y(data.at(-1)[4]) - y(p)) < 18
      const overlapsCursor = this.mouse && this.mouse[1] < split && Math.abs(this.mouse[1] - y(p)) < 18
      if (!overlapsLast && !overlapsCursor) label(price(p), right + 8, y(p))
    }
    line(left, split + 4, right, split + 4)
    line(left, bottom, right, bottom)
    const step =
      [1, 2, 5, 10, 15, 30, 60, 120, 240].find((s) => (dx * s) / Math.max(1, this.interval) >= 64) || 240
    const ticks = []
    for (let i = start; i < end; i++) {
      const at = data[i][0]
      const newDay = this.quote.multiDay && (i === start || Math.floor(at / DAY) !== Math.floor(data[i - 1][0] / DAY))
      const boundary = i > start && at - data[i - 1][0] > Math.max(1, this.interval)
      if (boundary) line(x(i) - dx / 2, top, x(i) - dx / 2, bottom, cset.axis, [3, 4])
      if (!newDay && !boundary && (at - tradingSession(at, this.quote)[0]) % step) continue
      const px = Math.max(x(i), 24)
      if (ticks.length && px - ticks.at(-1).px < 55) {
        // Prefer the newest date/session to a nearby routine time tick.
        if (!newDay && (!boundary || ticks.at(-1).newDay)) continue
        ticks.pop()
      }
      ticks.push({ i, px, newDay })
    }
    for (const { i, px, newDay } of ticks) {
      line(x(i), top, x(i), bottom)
      if (this.mouse && this.mouse[0] <= right && this.mouse[1] <= bottom && this.mouse[1] >= top - 5 &&
          Math.abs(px - clamp(this.mouse[0], 27, right - 20)) < 50 + dx / 2) continue
      label(newDay ? chartDate(this.day, data[i][0]).slice(5) : minute(data[i][0]), px, bottom + 13, gray, 'center')
    }
    label(short(peak), right + 8, volumeTop + 6)
    const path = (points, color, fill = false) => {
      c.lineWidth = fill ? 1.8 : 1.45
      c.strokeStyle = color
      c.lineJoin = 'round'
      if (fill) {
        const fade = c.createLinearGradient(0, top, 0, split)
        fade.addColorStop(0, cset['graph-top'])
        fade.addColorStop(1, cset['graph-bottom'])
        c.fillStyle = fade
      }
      for (let i = start; i < end;) {
        if (points[i] == null) {
          i++
          continue
        }
        const first = i
        c.beginPath()
        c.moveTo(x(i), y(points[i]))
        while (++i < end && points[i] != null) c.lineTo(x(i), y(points[i]))
        c.stroke()
        if (fill) {
          c.lineTo(x(i - 1), split)
          c.lineTo(x(first), split)
          c.closePath()
          c.fill()
        }
      }
    }
    for (let i = start; i < end; i++) {
      const [, o, h, l, close, v] = data[i]
      if (!v) continue
      const tint = close > o ? red : close < o ? green : close >= (data[i - 1]?.[4] ?? o) ? red : green
      const cx = Math.round(x(i)),
        bx = cx - Math.floor(body / 2)
      const vHeight = Math.max(1, Math.round(((volumeBottom - volumeTop) * v) / peak))
      c.fillStyle = tint
      c.globalAlpha = 0.61
      c.fillRect(bx, volumeBottom - vHeight, body, vHeight)
      c.globalAlpha = 1
      if (!isLine) {
        line(cx, y(h), cx, y(l), tint)
        c.fillStyle = tint
        c.fillRect(
          bx,
          Math.round(y(Math.max(o, close))),
          body,
          Math.max(1.7, Math.round(Math.abs(y(o) - y(close)))),
        )
      }
    }
    if (this.study) {
      const mouse = this.mouse
      const at = mouse && mouse[0] <= right && mouse[1] <= bottom && mouse[1] >= top - 5
        ? clamp(Math.round((mouse[0] - left) / dx - .6) + start, start, end - 1) : end - 1
      const result = drawStudies(this.study, { c, colors: cset, x, y, start, end, body, left, right,
        top, split, paneTop, bottom, line, label, mouse }, at)
      canvas.dataset.studyReady = String(result.ready)
      canvas.dataset.indicatorMinute = data[at][0]
      canvas.dataset.indicatorValues = JSON.stringify(result.values)
      canvas.dataset.barCount = n
      canvas.dataset.panes = paneCount
      canvas.dataset.overlays = this.study.overlays.length
      canvas.dataset.paneTop = paneTop
      canvas.dataset.symbol = this.symbol
      canvas.setAttribute('aria-label', `${this.symbol} ${minute(data[at][0])}　` +
        result.values.map(([name, ...values]) => name + ' ' + values.map(v => v == null ? '待累積' : v.toFixed(2)).join(' / ')).join('，'))
    }
    if (isLine)
      path(
        data.map((b) => b[5] === null ? null : b[4]),
        blue,
        true,
      )
    if (this.showMA) {
      path(this.ma[0], ma5)
      path(this.ma[1], ma20)
    }
    const last = data.at(-1)[4]
    const color = !this.quote.ref ? gray : last >= this.quote.ref ? red : green
    const guide = (p, tint, text) => {
      if (p < lo || p > hi) return
      line(left, y(p), right, y(p), tint, [5, 4])
      if (text) label(text + ' ' + price(p), left + 4, y(p) - 10, tint)
      else badge(price(p), y(p), tint)
    }
    if (!this.offset) guide(last, color, '')
    // Draw quiet minutes above the last-price guide and moving averages.
    if (!isLine) {
      c.fillStyle = cset.ink
      for (let i = start; i < end; i++) {
        if (data[i][5] !== 0) continue
        c.fillRect(Math.round(x(i) - body / 2), Math.round(y(data[i][4])) - 1, body, 2)
      }
    }
    if (hasLine) guide(this.lines.get(this.symbol), blue, '水平')
    const markers = []
    for (const order of this.orders.slice(0, 8)) {
      const p = order.status === 'waiting' ? order.trigger : order.price
      if (p > hi || p < lo) continue
      line(left, y(p), right, y(p), order.side === 'buy' ? red : green, [3, 5])
      if (!markers.some((mark) => Math.abs(mark.y - y(p)) < 26)) markers.push({ order, p, y: Math.round(y(p)) })
    }
    this.showOrders(markers)
    this.cursor = null
    if (this.mouse) {
      const [mx, my] = this.mouse
      if (mx <= right && my <= bottom && my >= top - 5) {
        const i = (this.cursor = clamp(Math.round((mx - left) / dx - 0.6) + start, start, end - 1))
        line(x(i), top, x(i), bottom, cset['axis'], [4, 4])
        if (my <= split) {
          line(left, my, right, my, cset['axis'], [4, 4])
          badge(price(this.snap(value(my))), my, cset['accent'])
        }
        const tx = clamp(x(i), 27, right - 20)
        c.fillStyle = cset['accent']
        c.fillRect(tx - 24, bottom + 2, 48, 20)
        label(minute(data[i][0]), tx, bottom + 13, cset['on-accent'], 'center')
      }
    }
    const idx = this.cursor ?? end - 1
    const [m, o, h, l, close, v] = data[idx]
    const stamp = (this.quote.multiDay ? chartDate(this.day, m) + ' ' : '') + minute(m)
    let html = ''
    if (v === null) {
      html = '<span>' + stamp + '</span><span>行情中斷，無資料</span>'
    } else if (this.cursor != null) {
      html = `<span>${stamp}</span><span>開 ${price(o)}</span><span>高 ${price(h)}</span><span>低 ${price(l)}</span><span>收 ${price(close)}</span>`
    } else if (this.showMA) {
      for (const [i, tint] of [ma5, ma20].entries()) {
        const a = this.ma[i][idx]
        html += `<span style="color:${tint}">MA${i ? 20 : 5}　${a ? (a / 100).toFixed(2) : '—'}</span>`
      }
    }
    if (this.study && this.cursor == null && !this.showMA && v)
      html += `<span>${stamp}</span><span>收 ${price(close)}</span>`
    if (this.study && canvas.dataset.studyReady === 'false') html += '<span>指標待累積</span>'
    if (v === 0) html += '<span>' + (this.cursor == null ? stamp + ' ' : '') + '無成交</span>'
    if (v !== null && (this.cursor == null || width > 480)) html += `<span>量 ${v.toLocaleString('en-US')}</span>`
    if (this.legend.innerHTML !== html) this.legend.innerHTML = html
    this.canvas.dataset.revision = this.quote.revision
    this.canvas.dataset.minute = data.at(-1)[0]
  }
}
