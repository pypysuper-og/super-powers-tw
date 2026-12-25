import { escape, fmt, time } from './ui.js'

export const usableTick = (q) => Boolean(q?.price && q.ref && !q.tickProblem)
export const hasRange = (q) => usableTick(q) && q.low > 0 && q.high >= q.price && q.low <= q.price

export function barScope(detail, chart = false) {
  if (detail?.barStart == null) return '等待成交'
  return [
    '接收自 ' + time(detail.barStart),
    detail.partial && '首根可能不完整',
    detail.gap && '期間有缺口',
    chart ? '無成交沿用末價 · 含形成中 K 棒' : '僅含實收成交 · 含形成中 K 棒',
  ].filter(Boolean).join(' · ')
}

const reasons = {
  same: '同秒無可用前價',
  missing: '缺有效五檔',
  spread: '無雙邊價差',
  future: '五檔較晚',
  stale: '未採用前價',
  between: '價差內',
  auction: '首筆或競價時段',
}

export function direction(side, reason) {
  if (side) {
    const origin = reason === 'sameBook' ? '・同秒五檔' : reason === 'prior' ? '・沿用前價' : ''
    return (side > 0 ? '外盤' : '內盤') + origin
  }
  return '未判定' + (reasons[reason] ? '・' + reasons[reason] : '')
}

const share = (n, total) => total ? (100 * n / total).toFixed(1) + '%' : '—'

export function tapeScope(d) {
  const n = d.tape.length, size = d.tapeSize || 50
  const span = n ? ' · ' + time(d.tape[n - 1][0]) + '–' + time(d.tape[0][0]) : ''
  return '近 ' + size + ' 筆 · 實收 ' + n + '/' + size + span + (d.restart ? ' · ' + d.restart + '後重計' : '')
}

// Compute only when rendering an actual tape. Unknowns occupy window slots but
// contribute only to the coverage denominator, never to either direction.
export function tradeFlow(d) {
  let inside = 0, outside = 0, unknown = 0, same = 0
  for (let i = 0; i < d.tape.length; i++) {
    const [, , volume, side] = d.tape[i]
    if (side > 0) outside += volume
    else if (side < 0) inside += volume
    else {
      unknown += volume
      if (d.tapeReasons?.[i] === 'same') same += volume
    }
  }
  const known = inside + outside, total = known + unknown
  return {
    inside, outside, unknown, same, known, total,
    insideShare: share(inside, known),
    outsideShare: share(outside, known),
    coverage: share(known, total),
  }
}

export function flowSummary(d, stopped = false) {
  const f = tradeFlow(d)
  return `<div class="tradeFlow">
    <div><b>滾動內外盤比</b><span>依成交量估算</span>
      <strong class="down">內 ${f.insideShare}</strong><strong class="up">外 ${f.outsideShare}</strong>
      <span>可判定 ${fmt(f.known)}/${fmt(f.total)}（${f.coverage}）</span>
      <span>未判定量 ${fmt(f.unknown)}${f.same ? '（含同秒 ' + fmt(f.same) + '）' : ''}</span></div>
    <div>${stopped ? '<b class="gold">暫停更新</b>' : ''}${escape(tapeScope(d))}<span>依已收到的最新買一、賣一估算</span></div>
  </div>`
}

export const flowGuide = `
  <p><b>本機估算，僅取本次接收的最近 50 筆成交。</b>滾動樣本不納入回補明細，樣本不足就用實收筆數。逐筆中斷、累計量不連續或換日會重新計算。</p>
  <p>用收到成交時，當天同一商品最近一筆有效五檔估算。成交價達賣一以上估外盤，買一以下估內盤。「同秒五檔」表示五檔與成交同秒，依本機收到的順序估算。「沿用前價」表示這筆成交以先前的五檔估算方向。</p>
  <p>缺雙邊、五檔時間晚於成交、價格落在價差內、當日首筆，以及 09:00:00 以前（含）與 13:25:00 起的成交均列未判定。方向僅估主動成交方，無法得知持倉或開平倉意圖。</p>
  <p>內盤比 ＝ 內盤量 ÷ 可判定量。外盤比 ＝ 外盤量 ÷ 可判定量。可判定量為兩者總量，未判定仍占樣本筆數及總成交量。</p>
  <p>例如內盤 2、外盤 3、未判定 5，則內盤 40%、外盤 60%，可判定量占 50%。若全部未判定，比例顯示「—」。五檔委買賣比另按當下掛單量計算。</p>`
