import { $, dialog, fmt, price, time, ymd } from './ui.js'
import { tradingSession } from './chart.js'

// Each renderer keeps just its visible series. No Data response is ever inserted
// into state.bars, the trading quote, rolling tape, price picker or account data.
const series = new Map()
let revision = 0

export function acceptSeries(data) {
  series.set(data.symbol, { ...data, revision: ++revision })
}
export function retainSeries(symbols) {
  for (const code of series.keys()) if (!symbols.includes(code)) series.delete(code)
}
export const seriesFor = symbol => series.get(symbol)

// Use calendar offsets, not consecutive trading-day numbers. Friday evening
// can join Saturday morning, but never an unrelated Monday morning.
function dayNumber(day) {
  return Date.UTC(+day.slice(0, 4), +day.slice(4, 6) - 1, +day.slice(6)) / 86400000
}

export function chartSeries(bars, q, data, requested = '') {
  if (!data || (q.day && data.today !== q.day)) return { bars, quote: q }
  if (requested === 'range') {
    const current = chartSeries(bars, q, data)
    const previous = Object.keys(data.days).filter(d => d < data.today && data.days[d].length).sort()
    const today = dayNumber(data.today)
    const joined = previous.flatMap(day => {
      const offset = (dayNumber(day) - today) * 1440
      return data.days[day].map(([m, ...rest]) => [offset + m, ...rest])
    })
    joined.push(...current.bars)
    return {
      bars: joined, archive: true, loaded: joined.length, incomplete: current.incomplete,
      quote: {
        ...current.quote, day: data.today, multiDay: true, displayOnly: true, ref: 0,
        chartMinute: current.bars.length ? current.quote.chartMinute : null,
      },
    }
  }
  const day = requested || data.today
  const archive = day !== data.today
  const back = data.days[day] || []
  if (!archive && !back.length) return { bars, quote: q }
  if (archive || !bars.length) {
    // Before a first live print, extend only a close independently confirmed
    // by the latest dated snapshot. A delayed table alone cannot prove silence.
    const last = back.at(-1), snap = q.snapshot
    const confirmed = !archive && snap && snap.day === day && last?.[0] === Math.floor(snap.second / 60) &&
      last[4] === snap.price
    const quote = {
      ...q, day, chartActive: false, chartMinute: confirmed ? q.chartMinute : null, chartGaps: [],
      price: back.at(-1)?.[4] || 0, ref: archive ? 0 : q.ref || q.snapshot?.ref || 0,
      displayOnly: true, tickProblem: '', historyVersion: data.revision,
    }
    return { bars: back, quote, archive, loaded: back.length }
  }
  // An overlapping minute belongs to the real stream, even if the historical
  // query was slower. Never add a cumulative remote bar to locally observed volume.
  const merged = new Map(back.map(row => [row[0], row]))
  for (const b of bars) merged.set(b[0], b)
  const gaps = [...(q.chartGaps || [])]
  const last = back.at(-1)[0], first = bars[0][0]
  const incomplete = last + 1 < first && first <= tradingSession(last, q)?.[1]
  if (incomplete) gaps.push([last + 1, first])
  return {
    bars: [...merged.values()].sort((a, b) => a[0] - b[0]),
    quote: { ...q, chartGaps: gaps, historyVersion: data.revision },
    loaded: merged.size - bars.length,
    incomplete,
  }
}

export function syncDates(symbol, quote) {
  const select = $('chartDate'), trades = $('backfillTrades')
  const data = seriesFor(symbol)
  const current = data && (!quote.day || quote.day === data.today)
  const previous = current ? Object.keys(data.days).filter(d => d < data.today && data.days[d].length).sort().reverse() : []
  const key = [symbol, ...previous].join('/')
  if (select.dataset.key !== key) {
    const chosen = select.value
    select.dataset.key = key
    select.replaceChildren(new Option('今日', ''))
    if (previous.length) select.add(new Option('跨日', 'range'))
    for (const d of previous) select.add(new Option(ymd(d), d))
    select.value = previous.includes(chosen) || (chosen === 'range' && previous.length) ? chosen : ''
  }
  select.hidden = !previous.length
  trades.hidden = !(current && data.recent.length && !select.value)
  if (!trades.hidden) {
    const label = '回補明細 ' + data.recent.length
    if (trades.textContent !== label) trades.textContent = label
  }
  return select.value
}

export function showTrades(symbol) {
  const data = seriesFor(symbol)
  if (!data?.recent.length) return
  const rows = data.recent.map(([sec, px, volume]) =>
    `<tr><td>${time(sec)}</td><td>${price(px)}</td><td>${fmt(volume)}</td></tr>`).join('')
  dialog(symbol + ' · ' + ymd(data.today) + ' 回補明細',
    `<p>查詢當時最近 ${data.recent.length} 筆成交。即時串流可能包含相同成交，這裡分開顯示，未計入滾動內外盤。</p>
    <table><thead><tr><th>時間</th><th>成交價</th><th>單量</th></tr></thead><tbody>${rows}</tbody></table>`)
}
