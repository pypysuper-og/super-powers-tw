// No expression parser or code execution. Each step reads previously named columns.
const inputs = ['open', 'high', 'low', 'close', 'volume']
const operators = {
  add: (a, b) => a + b, sub: (a, b) => a - b, mul: (a, b) => a * b,
  div: (a, b) => b === 0 ? null : a / b, min: Math.min, max: Math.max,
}
const usable = (v) => Number.isFinite(v) && Math.abs(v) <= 1e12
function rolling(op, n) {
  let values = [], avg = null, previous = null, gain = 0, loss = 0, count = 0
  return (v) => {
    if (v == null) {
      values = []
      avg = previous = null
      count = gain = loss = 0
      return null
    }
    if (op === 'rsi') {
      const delta = previous == null ? null : v - previous
      previous = v
      if (delta == null) return null
      // Wilder smoothing, seeded with the first n actual changes.
      const weight = 1 / Math.min(++count, n)
      gain += (Math.max(0, delta) - gain) * weight
      loss += (Math.max(0, -delta) - loss) * weight
      if (count < n) return null
      return gain + loss === 0 ? 50 : 100 * gain / (gain + loss)
    }
    if (op === 'ema' || op === 'rma') {
      if (avg != null) return (avg += (v - avg) * (op === 'ema' ? 2 / (n + 1) : 1 / n))
    }
    values.push(v)
    const prior = values.length > n ? values.shift() : null
    if (op === 'change') return prior == null ? null : v - prior
    if (values.length < n) return null
    if (op === 'highest') return Math.max(...values)
    if (op === 'lowest') return Math.min(...values)
    const mean = values.reduce((sum, x) => sum + x, 0) / n
    if (op === 'stdev') return Math.sqrt(values.reduce((sum, x) => sum + (x - mean) ** 2, 0) / n)
    return (avg = mean)
  }
}

// Quiet minutes keep their x coordinate without advancing an indicator. An
// incomplete bucket clears the warm-up, including on aggregated charts.
export function studyData(bars, recipe, gaps = []) {
  const columns = new Map(inputs.map((key) => [key, []]))
  const steps = recipe.series.map(({ id, op, input, period, other }) => {
    const a = columns.get(input), b = columns.get(other), result = []
    columns.set(id, result)
    const window = period ? rolling(op, period) : null
    return (i, quiet, gap) => {
      const v = a[i], w = b ? b[i] : other
      let value = null
      if (quiet && !gap) value = result[i - 1]
      else if (window) value = window(v)
      else if (v != null && op === 'abs') value = Math.abs(v)
      else if (v != null && w != null) value = operators[op](v, w)
      result.push(usable(value) ? value : null)
    }
  })
  for (let i = 0; i < bars.length; i++) {
    const row = bars[i], quiet = row[5] === 0
    const gap = row[5] == null || gaps.some(([a, b]) => row[0] < b && row[0] + recipe.interval > a)
    inputs.forEach((key, k) => {
      const column = columns.get(key)
      column.push(gap ? null : quiet ? column.at(-1) ?? null : row[k + 1] / (k === 4 ? 1 : 100))
    })
    for (const step of steps) step(i, quiet, gap)
  }
  const plots = (items) => items.map(p => ({ ...p, values: columns.get(p.value), bases: columns.get(p.base) }))
  return { overlays: plots(recipe.overlays), panes: recipe.panes.map(p => ({ ...p, plots: plots(p.plots) })) }
}

export function extent(plots, start, end, low = Infinity, high = -Infinity) {
  for (const p of plots) {
    for (const points of [p.values, p.bases]) {
      if (!points) continue
      for (let i = start; i < end; i++) {
        const value = points[i]
        if (value != null) { low = Math.min(low, value); high = Math.max(high, value) }
      }
    }
  }
  return [low, high]
}

const fmt = v => v == null ? '—' : v.toFixed(2)
const tint = (palette, color) => ({
  blue: palette.graph, gold: palette.gold, violet: palette.b, teal: palette['study-teal'],
  red: palette.red, green: palette.green,
})[color]

function paintPlots(plots, y, { c, colors, x, start, end, body }) {
  for (const p of plots) {
    c.strokeStyle = c.fillStyle = tint(colors, p.color)
    c.lineWidth = p.bases ? 1.1 : 1.65
    c.lineJoin = 'round'
    for (let i = start; i < end;) {
      const first = i
      while (i < end && p.values[i] != null && (!p.bases || p.bases[i] != null)) i++
      if (i === first) { i++; continue }
      if (p.mark === 'histogram') {
        const base = y(0)
        for (let j = first; j < i; j++) {
          const top = y(p.values[j])
          c.globalAlpha = p.values[j] >= 0 ? .86 : .46
          c.fillRect(x(j) - body / 2, Math.min(top, base), body, Math.max(1, Math.abs(top - base)))
        }
        c.globalAlpha = 1
        continue
      }
      c.beginPath()
      for (let j = first; j < i; j++) c.lineTo(x(j), y(p.values[j]))
      c.stroke()
      if (p.bases) {
        for (let j = i - 1; j >= first; j--) c.lineTo(x(j), y(p.bases[j]))
        c.globalAlpha = .1
        c.fill()
        c.globalAlpha = 1
        c.beginPath()
        for (let j = first; j < i; j++) c.lineTo(x(j), y(p.bases[j]))
        c.stroke()
      }
    }
  }
}

function legend(plots, at, title, py, { c, colors, left, right, label }) {
  let px = left + 3
  // On narrow charts keep all overlay identities visible before showing values.
  // The band and its centre are one setting, with one shared colour.
  if (!title && plots.length) {
    const width = right - px
    const entries = plots.map(p => [p.label + ' ' + fmt(p.values[at]) + (p.bases ? ' / ' + fmt(p.bases[at]) : ''), p.color])
    const size = a => a.reduce((sum, [text]) => sum + c.measureText(text).width + 12, -12)
    if (size(entries) > width) {
      const names = plots.filter(p => !p.companion).map(p =>
        [p.label.replace(/^BB (\d+), /, 'BB$1×').replace(/^(SMA|EMA) /, '$1'), p.color])
      const condensed = names.map(([text, color]) => [text.replace(/^SMA/, 'S').replace(/^EMA/, 'E'), color])
      const list = size(names) <= width ? names : condensed
      const step = Math.min(12, (width - size(list) + (list.length - 1) * 12) / Math.max(1, list.length - 1))
      for (let i = 0; i < list.length; i++) {
        const [name, color] = list[i], len = c.measureText(name).width
        if (step < 6 && px + len + (i === list.length - 1 ? 0 : 35) > right) {
          label('+' + (list.length - i), px, py, colors.muted)
          break
        }
        label(name, px, py, tint(colors, color))
        px += len + Math.max(6, step)
      }
      return
    }
  }
  if (title) {
    label(title, px, py, colors.ink)
    px += c.measureText(title).width + 14
  }
  for (const p of plots) {
    const values = fmt(p.values[at]) + (p.bases ? ' / ' + fmt(p.bases[at]) : '')
    let text = (title === p.label || title.startsWith(p.label + ' ') ? '' : p.label + ' ') + values
    if (px + c.measureText(text).width > right) text = values
    if (px + c.measureText(text).width > right) break
    label(text, px, py, tint(colors, p.color))
    px += c.measureText(text).width + 16
  }
}

export function drawStudies(study, g, at) {
  const { c, colors, x, y, start, end, left, right, line, label, top, split, paneTop, bottom, mouse } = g
  function clipped(plots, a, b, ordinate) {
    c.save()
    c.beginPath()
    c.rect(left, a, right - left, b - a)
    c.clip()
    paintPlots(plots, ordinate, g)
    c.restore()
  }
  clipped(study.overlays, top, split, v => y(v * 100))
  legend(study.overlays, at, '', top - 12, g)
  const h = (bottom - paneTop) / Math.max(1, study.panes.length)
  study.panes.forEach((pane, index) => {
    const head = paneTop + h * index, a = head + 19, b = head + h - 4
    line(left, head, right, head, colors.axis)
    legend(pane.plots, at, pane.title, head + 11, g)
    if (b <= a) return
    let [lo, hi] = pane.bounds
    if (!pane.bounds.length) {
      const refs = pane.plots.some(p => p.mark === 'histogram') ? [0, ...pane.levels] : pane.levels
      ;[lo, hi] = extent(pane.plots, start, end, Math.min(...refs), Math.max(...refs))
      if (!Number.isFinite(lo)) return
      const margin = (hi - lo) * .08 || Math.max(.01, Math.abs(lo) * .01)
      lo -= margin
      hi += margin
    }
    const py = value => b - (value - lo) * (b - a) / (hi - lo)
    if (pane.levels.length >= 2) {
      const upper = py(Math.max(...pane.levels)), lower = py(Math.min(...pane.levels))
      c.fillStyle = tint(colors, pane.plots[0].color)
      c.globalAlpha = .075
      c.fillRect(left, upper, right - left, lower - upper)
      c.globalAlpha = 1
    }
    const cursor = mouse && mouse[0] <= right && mouse[1] >= a && mouse[1] <= b
    for (const level of pane.levels) {
      line(left, py(level), right, py(level), colors.axis, [3, 4])
      if (!cursor || Math.abs(mouse[1] - py(level)) > 14)
        label(String(level), right + 8, py(level), colors.muted)
    }
    clipped(pane.plots, a, b, py)
    if (cursor) {
      line(left, mouse[1], right, mouse[1], colors.axis, [4, 4])
      label(fmt(lo + (b - mouse[1]) * (hi - lo) / (b - a)), right + 6, mouse[1], colors.accent)
      for (const p of pane.plots) {
        if (p.values[at] == null || p.values[at] < lo || p.values[at] > hi) continue
        c.beginPath()
        c.fillStyle = tint(colors, p.color)
        c.arc(x(at), py(p.values[at]), 3, 0, 2 * Math.PI)
        c.fill()
      }
    }
  })
  const plots = [...study.overlays, ...study.panes.flatMap(p => p.plots)]
  // Match the price cursor even when an indicator is still warming up.
  return {
    ready: plots.every(p => p.values.slice(start, end).some((v, j) =>
      v != null && (!p.bases || p.bases[start + j] != null))),
    values: plots.map(p => [p.label, p.values[at], ...(p.bases ? [p.bases[at]] : [])]),
  }
}
