// Definitions describe data, never code. Resolve blocks once on library change.
// The only inputs on the render path are the existing frame and the view's pins.
import { html, empty, escape, fmt, price, tint, pct, diff, table, time } from './ui.js'
import { plot, depth } from './panels.js'
import { direction, usableTick } from './market-view.js'
import { Chart, minute, threeLineBreak } from './chart.js'
import { chartSeries, seriesFor } from './history.js'

export const blockLabels = {
  metrics: '成交摘要',
  bookShare: '即時五檔委買賣比',
  ladder: '買賣價量',
  trend: '分時走勢',
  threeLineBreak: '新三價線 · 1 分收盤',
  chart: 'K 線與技術指標',
  heatmap: '自選漲跌熱力圖',
  trades: '逐筆成交',
  rank: '自選排行',
  breadth: '自選漲平跌家數',
}
export const labels = {
  last: '成交價',
  changePct: '漲跌幅',
  total: '累計量',
  open: '開盤',
  high: '最高',
  low: '最低',
  ref: '參考價',
  volume: '單量',
}
const quoteValue = (q, f) =>
  f === 'total' || f === 'volume'
    ? fmt(q[f])
    : f === 'changePct'
      ? pct(q)
      : price(q[f === 'last' ? 'price' : f])
const cell = (label, value, css = '') =>
  `<div><small>${label}</small><b class="num ${css}">${value}</b></div>`
const counts = (rows) => `<div class="panelFacts" style="--fields:${rows.length}">${rows.join('')}</div>`
const error = (reason) => `<div class="missingValue">—　${escape(reason)}</div>`
const drawings = new WeakMap()
const frames = new WeakMap()
const sum = (a) => a.reduce((x, b) => x + b[1], 0)

function watchData(s) {
  let data = frames.get(s.frame)
  const key = s.watch.join()
  if (!data || data.key !== key) {
    const good = s.watch.map((c) => s.quotes[c]).filter(usableTick)
    data = { key, good, markup: new Map() }
    frames.set(s.frame, data)
  }
  return data
}

function watchBlock(s, ctx, block) {
  const { good, markup } = watchData(s)
  if (!good.length) return error(s.watch.length ? '等待有效的自選報價' : '請先加入自選股')
  const key = [block.type, block.sortBy, block.limit].join('/')
  if (markup.has(key)) return markup.get(key)
  let content
  const skipped = s.watch.length - good.length
  const warning = skipped ? `<div class="mutedNote">未計入 ${skipped} 檔無有效成交的商品</div>` : ''
  if (block.type === 'breadth') {
    const up = good.filter((a) => diff(a) > 0).length,
      down = good.filter((a) => diff(a) < 0).length,
      rest = good.length - up - down
    content =
      counts([cell('上漲', up, 'up'), cell('平盤', rest), cell('下跌', down, 'down')]) +
      `<div class="splitBar"><i style="flex:${up}"></i><i style="flex:${rest}"></i><i style="flex:${down}"></i></div>`
  } else {
    const sort = block.sortBy === 'total' ? (a) => a.total : diff
    const rows = good
      .slice()
      .sort((a, b) => sort(b) - sort(a))
      .slice(0, block.limit)
    content = table(
      ['商品', '成交價', '漲跌幅', '累計量'],
      rows.map(
        (q) =>
          `<tr><td><button data-focus="${q.symbol}">${q.symbol} ${escape(ctx.name(q.symbol))}</button></td><td>${price(q.price)}</td><td class="${tint(diff(q))}">${pct(q)}</td><td>${fmt(q.total)}</td></tr>`,
      ),
    )
  }
  markup.set(key, content + warning)
  return content + warning
}
function ladder(d, q, levels) {
  const max = Math.max(1, ...d.bids.map((a) => a[1]), ...d.asks.map((a) => a[1]))
  const show = (p) => (p ? `<span class="${q.ref ? tint(p[0] - q.ref) : ''}">${price(p[0])}</span>` : '—')
  const rows = []
  for (let i = 0; i < levels; i++) {
    const a = d.bids[i],
      b = d.asks[i]
    rows.push(
      `<tr><td class="depthBid" style="--volume:${(100 * (a?.[1] || 0)) / max}%">${fmt(a?.[1])}</td><td>${show(a)}</td><td>${show(b)}</td><td class="depthAsk" style="--volume:${(100 * (b?.[1] || 0)) / max}%">${fmt(b?.[1])}</td></tr>`,
    )
  }
  return table(['買量', '買價', '賣價', '賣量'], rows)
}
function breakChart(bars, quote, history) {
  const merged = chartSeries(bars, quote, history)
  const { lines, through, reset, run } = threeLineBreak(merged.bars, merged.quote)
  if (!lines.length) return error((reset ? '資料缺口後重新計算，' : '') +
    (through == null ? '等待第一根 1 分 K 收盤' : '等待下一個不同的收盤價'))
  const shown = lines.slice(-48)
  const edges = shown.flatMap(line => [line.open, line.close])
  const low = Math.min(...edges), high = Math.max(...edges)
  const y = px => 116 - (px - low) * 112 / (high - low)
  const step = 480 / Math.max(12, shown.length)
  const body = shown.map(({ at, open, close }, i) => {
    const top = y(Math.max(open, close)), height = Math.max(1, Math.abs(y(close) - y(open)))
    const x = 480 - (shown.length - i - 0.08) * step
    return `<rect x="${x}" y="${top}" width="${step * .84}" height="${height}" fill="var(--${close > open ? 'red' : 'green'})"><title>${minute(at)}　${price(open)} → ${price(close)}</title></rect>`
  }).join('')
  const last = lines.at(-1)
  const direction = run > 0 ? '上升' : '下降'
  const summary = `${direction} ${Math.abs(run)} 線 · ${price(last.close)}`
  return `<div class="breakChart" role="img" aria-label="新三價線，${summary}，計算至 ${minute(through)}">
    <svg viewBox="0 0 480 120" preserveAspectRatio="none">
      <path d="M0 4H480M0 60H480M0 116H480" stroke="var(--line)" fill="none" vector-effect="non-scaling-stroke"/>
      ${body}
    </svg>
    <div class="breakScale num"><span>${price(high)}</span><span>${price(low)}</span></div>
    <div class="breakNote"><b class="${run > 0 ? 'up' : 'down'}">${summary}</b>
      <span>${reset ? '缺口後重算 · ' : ''}截至 ${minute(through)}</span></div>
  </div>`
}

// The sector return is an equal-weight mean. Tile area never changes that mean.
export function heatGroups(quotes, sector, groupBy, sizeBy) {
  const groups = new Map()
  for (const q of quotes.filter(usableTick)) {
    const key = groupBy === 'symbol' ? q.symbol : sector(q.symbol)?.trim() || '未分類'
    if (!groups.has(key)) groups.set(key, { key, items: [], volume: 0, change: 0 })
    const g = groups.get(key)
    g.items.push(q)
    g.change += diff(q)
    g.volume += Math.max(0, q.total || 0)
  }
  for (const group of groups.values()) {
    group.change /= group.items.length
    group.weight = sizeBy === 'volume' ? group.volume : group.items.length
  }
  return [...groups.values()].sort((a, b) => b.weight - a.weight || a.key.localeCompare(b.key, 'zh-Hant'))
}

// Binary treemap. Divide the longest side by the actual ratio of the two sets.
function regions(groups, box = [0, 0, 100, 100]) {
  if (groups.length === 1) { groups[0].box = box; return }
  const total = groups.reduce((a, b) => a + b.weight, 0)
  let n = 1, sum = groups[0].weight
  while (n < groups.length - 1 && sum + groups[n].weight / 2 < total / 2) sum += groups[n++].weight
  const axis = box[2] * 1.9 >= box[3] ? 0 : 1
  const a = [...box], b = [...box]
  a[axis + 2] *= sum / total
  b[axis] += a[axis + 2]
  b[axis + 2] -= a[axis + 2]
  regions(groups.slice(0, n), a)
  regions(groups.slice(n), b)
}

function heatmap(node, s, ctx, block) {
  const { good } = watchData(s)
  const groups = heatGroups(good, ctx.sector, block.groupBy, block.sizeBy)
  const tiles = groups.filter(g => g.weight > 0)
  if (!tiles.length) return html(node, error(!s.watch.length ? '請先加入自選股' :
    good.length ? '等待自選股有效成交量' : '等待自選股成交與參考價'))
  regions(tiles)
  const count = tiles.reduce((n, g) => n + g.items.length, 0)
  const note = `本組自選 · 納入 ${count}/${s.watch.length} 檔 · 等權平均漲跌幅 · 面積依${block.sizeBy === 'volume' ? '累計量' : '檔數'}`
  const selected = tiles.find(g => g.key === node.dataset.sector) || tiles[0]
  const signed = g => (g.change > 0 ? '+' : '') + g.change.toFixed(2) + '%'
  const byStock = block.groupBy === 'symbol'
  // Update tiles in place so live ticks do not steal focus from keyboard users.
  const keys = JSON.stringify(tiles.map(g => g.key))
  if (node.dataset.keys !== keys || !node.querySelector('.heatTiles')) {
    node.dataset.keys = keys
    html(node, `<div class="heatNote"></div><div class="heatTiles" role="group" aria-label="自選股漲跌熱力圖">${tiles.map(g =>
      `<button type="button" data-heat="${escape(g.key)}"><strong></strong><b class="num"></b><small></small></button>`).join('')}</div>
      <div class="heatMembers"></div>`)
  }
  node.querySelector('.heatNote').textContent = note
  const buttons = node.querySelector('.heatTiles').children
  for (const [i, g] of tiles.entries()) {
    const button = buttons[i], [x, y, width, height] = g.box
    const title = byStock ? g.key + ' ' + ctx.name(g.key) : g.key
    button.style.cssText = `left:${x}%;top:${y}%;width:${width}%;height:${height}%;--shade:${Math.min(52, 12 + Math.abs(g.change) * 10)}%`
    button.dataset.tone = g.change > 0 ? 'up' : g.change < 0 ? 'down' : 'flat'
    button.setAttribute('aria-pressed', String(g === selected))
    button.title = title + '　' + signed(g) + '　' + g.items.map(q => ctx.name(q.symbol)).join('、')
    button.setAttribute('aria-label', button.title)
    button.children[0].textContent = title
    button.children[1].textContent = signed(g)
    button.children[2].textContent = block.sizeBy === 'volume' ? fmt(g.volume) + ' 張' : g.items.length + ' 檔'
    button.onclick = () => { node.dataset.sector = g.key; heatmap(node, s, ctx, block) }
  }
  const members = node.querySelector('.heatMembers')
  html(members, '<strong></strong>' +
    selected.items.map(q => `<button data-focus="${escape(q.symbol)}">${escape(q.symbol)} ${escape(ctx.name(q.symbol))} <b></b></button>`).join(''))
  members.firstElementChild.textContent = selected.key + ' · ' + signed(selected)
  selected.items.forEach((q, i) => {
    const value = members.children[i + 1].lastElementChild
    value.className = tint(diff(q))
    value.textContent = pct(q)
  })
}

function technical(node, block, symbol, bars, quote, back, instance) {
  if (!instance.chart || instance.chart.canvas.parentElement !== node) {
    html(node, '<canvas tabindex="0" aria-label="K 線與技術指標"></canvas><div class="studyLegend num"></div><div class="studyMessage"></div>')
    instance.chart = new Chart(node.querySelector('canvas'), null, Math.round, () => {}, node)
    node.ondblclick = () => instance.chart.reset()
  }
  instance.chart.recipe = block
  instance.chart.renderRevision = block.renderRevision
  node.style.setProperty('--panes', block.panes.length)
  const merged = chartSeries(bars, quote, back)
  instance.chart.update(symbol, merged.bars, merged.quote, [], block.interval)
}

function partBody(b, q, d, s, ctx) {
  switch (b.type) {
    case 'metrics':
      return counts(
        b.fields.map((f) =>
          cell(labels[f], quoteValue(q, f), ['last', 'changePct'].includes(f) ? tint(diff(q)) : ''),
        ),
      )
    case 'bookShare':
      return sum(d.bids) + sum(d.asks) > 0 ? depth(d, q, true) : error('委買賣量皆為零')
    case 'ladder':
      return d.bids.length || d.asks.length ? ladder(d, q, b.levels) : error('等待五檔')
    case 'trades':
      return d.tape.length
        ? table(
            ['時間', '成交價', '單量', '內外盤估計'],
            d.tape
              .slice(0, b.limit)
              .map(
                ([sec, px, v, side], i) =>
                  `<tr><td>${time(sec)}</td><td class="${tint(px - q.ref)}">${price(px)}</td><td>${fmt(v)}</td><td class="${tint(side)}">${direction(side, d.tapeReasons?.[i])}</td></tr>`,
              ),
          )
        : error('等待成交')
    case 'rank':
    case 'breadth':
      return watchBlock(s, ctx, b)
    default:
      return error('元件不相容')
  }
}
export function blockTitle(b) {
  const title = blockLabels[b.type] || '不相容的元件'
  if (b.type === 'chart') return [b.interval + ' 分 K', ...b.overlays.filter(p => !p.companion).map(p => p.label), ...b.panes.map(p => p.title)].join(' · ')
  if (b.type === 'heatmap') return title + ' · ' + (b.groupBy === 'sector' ? '依產業' : '依個股')
  if (b.type === 'ladder') return title + ' · ' + b.levels + ' 檔'
  if (b.type === 'rank') return title + ' · ' + labels[b.sortBy] + '前 ' + b.limit + ' 名'
  if (b.type === 'trades') return title + ' · 最近最多 ' + b.limit + ' 筆'
  return title
}
export function compile(def) {
  if (!def) return null
  const blocks = def.blocks.map((b) => ({ ...b, book: ['bookShare', 'ladder'].includes(b.type) }))
  const markup = blocks
    .map(
      (b) =>
        `<section class="customBlock" data-block="${b.type}"><div class="blockTitle">${escape(blockTitle(b))}</div><div class="blockBody"></div></section>`,
    )
    .join('')
  return {
    blocks,
    markup,
    single: def.source === 'symbol',
    tick: blocks.some((b) => !b.book),
    book: blocks.some((b) => b.book),
    def,
  }
}
export function drawCustom(host, plan, s, symbol, d, ctx, force = false, fresh = s.connected) {
  if (!plan) {
    html(host, empty('此版本無法使用。請開啟面板設定改選其他版本。'))
    return
  }
  let instance = drawings.get(host)
  if (instance?.plan !== plan || !host.querySelector('.customBlock')) {
    html(host, plan.markup)
    instance = { plan, nodes: [...host.querySelectorAll('.blockBody')], versions: [], chart: instance?.chart }
    drawings.set(host, instance)
    force = true
  }
  const q = s.quotes[symbol]
  const offline = (!fresh ? '行情串流中斷' : s.frame.issue) || ''
  for (let i = 0; i < plan.blocks.length; i++) {
    const b = plan.blocks[i],
      node = instance.nodes[i]
    if (b.type === 'heatmap') {
      if (offline) html(node, error(offline))
      else heatmap(node, s, ctx, b)
      continue
    }
    const isChart = b.type === 'threeLineBreak' || b.type === 'chart'
    const back = isChart && !s.sampleDetails ? seriesFor(symbol) : null
    const problem =
      !plan.single ? '' : !q || !d ? '正在同步報價' :
        isChart && (d.bars.length || back?.days[back.today]?.length) ? '' :
        (b.book ? d.bids.length || d.asks.length : q.price) ? '' : offline || (b.book ? q.bookProblem : q.tickProblem)
    if (plan.single) {
      // Tick and depth can change independently, even during the same second.
      const key = `${symbol}/${q?.day}/${b.book ? q?.bookRevision : q?.revision}/${b.type === 'trend' || isChart ? q?.chartMinute : ''}/${q?.ref}/${problem}/${back?.revision || ''}`
      if (!force && instance.versions[i] === key) continue
      instance.versions[i] = key
    }
    if (problem) html(node, error(problem))
    else if (b.type === 'chart') technical(node, b, symbol, d.bars, q, back, instance)
    else if (b.type === 'threeLineBreak') html(node, breakChart(d.bars, q, back))
    else if (b.type === 'trend') plot(node, d.bars, q, true, true, d)
    else html(node, partBody(b, q, d, s, ctx))
  }
}
