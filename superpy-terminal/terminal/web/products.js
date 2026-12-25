import { $, dialog, empty, escape, html, icon, listen, txt } from './ui.js'

const normalize = (s) => s.normalize('NFKC').trim().replaceAll('臺', '台').toUpperCase()
const cache = new WeakMap()
const info = (cfg, s) => cfg.products?.items[s] || []
export const noDemo = (cfg, s) => cfg.source === 'demo' && cfg.synthetic && !cfg.synthetic.includes(s) && !cfg.funds?.[s]
export const missing = (cfg, s) => info(cfg, s)[5] === true
export const canOrder = (cfg, s) => (info(cfg, s)[3] ?? (cfg.funds?.[s] || /^[1-9]\d{3}$/.test(s))) && !noDemo(cfg, s)

// Keep the full reference file out of the quote render loop. Rebuild only after an SDK name change.
export function productMatches(state, text) {
  const cfg = state.config
  const key = normalize(text)
  if (!key) {
    const held = (state.paper?.positions || []).filter((p) => p.qty > 0).map((p) => p.symbol)
    return [...new Set([...state.watch, ...held, state.symbol, ...cfg.order])].filter((s) => cfg.symbols[s])
  }
  let index = cache.get(cfg)
  if (!index || index.version !== state.labelVersion) {
    const rows = Object.keys(cfg.symbols).sort().map((s) => {
      const [name, sector] = cfg.symbols[s]
      const [kind, market, alias] = info(cfg, s)
      return [s, normalize(name), normalize([name, alias, sector, kind, market].join(' '))]
    })
    cache.set(cfg, (index = { rows, version: state.labelVersion }))
  }
  if (/^\d[0-9A-Z]*$/.test(key)) return index.rows.filter(([s]) => s.startsWith(key)).map(([s]) => s)
  const exact = [], starts = [], rest = []
  const words = key.split(/\s+/)
  for (const [s, name, tags] of index.rows) {
    if (name === key) exact.push(s)
    else if (name.startsWith(key)) starts.push(s)
    else if (words.every((w) => tags.includes(w) || s.startsWith(w))) rest.push(s)
  }
  return [...exact, ...starts, ...rest]
}

export function searchProducts(state, studio, edit, toggle, save, initial = '') {
  const cfg = state.config
  const target = studio.target
  const groups = studio.current.watchGroups
  const current = groups?.items[groups.active].name
  const title = edit ? '管理自選股' + (current ? ' · ' + current : '') : target ? '搜尋商品 · 送到 ' + target + ' 組' : '搜尋商品'
  dialog(title, `<section id="products">
    <div class="productInput">${icon('search')}<input id="keyword" autocomplete="off" spellcheck="false"
        role="combobox" aria-autocomplete="list" aria-controls="matches" aria-expanded="true"
        placeholder="輸入代號、名稱或產業，例如 009、台積電" aria-label="搜尋代號、名稱或產業">
      <button class="only-icon" id="clearKeyword" aria-label="清除搜尋" title="清除搜尋" hidden>${icon('x')}</button></div>
    <div class="productSummary"><strong id="productCount" role="status"></strong>
    <span>${cfg.products ? '本機商品檔 · ' + escape(cfg.products.date) : '本次工作區'}</span></div>
    <div id="matches" class="selectionList" role="listbox" aria-label="商品搜尋結果"></div>
    <div class="productHelp"><span><kbd>↑</kbd><kbd>↓</kbd> 選擇　<kbd>Enter</kbd> ${edit ? '加入並切換' : target ? '送到 ' + target + ' 組' : '切換商品'}</span>
    <span>點星號${edit ? '增減自選，右側箭頭排序' : '加入或移除自選'}</span></div>
    <p>${cfg.source === 'demo' ? '自選股會自動儲存。離線與正式行情各自保留清單，只有「合成」提供離線行情。'
      : '自選股會自動儲存。即時行情依 SuperPy 訂閱結果顯示，整張委託支援普通股及台幣 ETF，仍須核對交易資格。'}</p>
  </section>`, true)
  const input = $('keyword'), list = $('matches')
  let selected = -1, results = []
  function highlight(i, scroll = true) {
    list.children[selected]?.setAttribute('aria-selected', 'false')
    selected = Math.max(0, Math.min(i, results.length - 1))
    const row = list.children[selected]
    if (!results.length || !row) {
      input.removeAttribute('aria-activedescendant')
      selected = -1
      return
    }
    input.setAttribute('aria-activedescendant', row.id)
    row.setAttribute('aria-selected', 'true')
    if (scroll) row.scrollIntoView({ block: 'nearest' })
  }
  function fill(keep) {
    const text = input.value.trim()
    $('clearKeyword').hidden = !input.value
    results = productMatches(state, text)
    txt('productCount', text ? `找到 ${results.length} 檔` : `自選 ${state.watch.length} 檔 · 本次看盤`)
    const order = new Map(state.watch.map((s, i) => [s, i]))
    const held = new Set((state.paper?.positions || []).filter((p) => p.qty > 0).map((p) => p.symbol))
    const rows = results.map((s, n) => {
      const i = order.get(s) ?? -1
      const [name, sector] = cfg.symbols[s], [kind, market, , tradable, sdk] = info(cfg, s)
      const tag = missing(cfg, s) ? '無行情' : cfg.source === 'demo' ? noDemo(cfg, s) ? '離線無行情' : '合成' :
        tradable === false ? '僅看盤' : cfg.products && !sdk ? '本機商品檔' : ''
      const about = [market, kind === '股票' ? sector : kind || sector, held.has(s) ? '庫存' : ''].filter(Boolean)
      return `<div class="searchRow" role="option" id="product-${n}" aria-selected="false">
        <button class="only-icon ${i >= 0 ? 'gold' : ''}" aria-label="切換自選 ${s}" title="${i >= 0 ? '移除自選' : '加入自選'}" aria-pressed="${i >= 0}" data-star="${s}">${icon('star')}</button>
        <button class="choice" data-go="${s}" title="${s} ${escape(name)}">
          <span class="num">${s}</span><span class="productName"><b>${escape(name || '名稱未取得')}</b>
          <small>${escape(about.join(' · '))}</small></span>
          ${tag ? `<span class="productTag">${tag}</span>` : ''}</button>
        ${edit && i >= 0 ? `<button class="only-icon" data-move="${s}" data-n="-1" title="上移" aria-label="上移 ${s}" ${i === 0 ? 'disabled' : ''}>${icon('arrowUp')}</button>
          <button class="only-icon" data-move="${s}" data-n="1" title="下移" aria-label="下移 ${s}" ${i === state.watch.length - 1 ? 'disabled' : ''}>${icon('arrowDown')}</button>` : ''}
        </div>`
    })
    html('matches', rows.join('') || empty('商品檔查無符合的標的，請檢查代號或改用名稱搜尋。'))
    if (!keep) list.scrollTop = 0
    highlight(keep ? results.indexOf(keep) : 0, !!keep)
  }
  input.oninput = () => fill()
  $('clearKeyword').onclick = () => {
    input.value = ''
    fill()
    input.focus()
  }
  input.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return
    if (!['Enter', 'ArrowUp', 'ArrowDown'].includes(e.key)) return
    e.preventDefault()
    if (e.key === 'Enter') list.children[selected]?.querySelector('[data-go]')?.click()
    else highlight(selected + (e.key === 'ArrowUp' ? -1 : 1))
  }
  listen('matches', 'star', (s) => {
    toggle(s)
    fill(s)
    input.focus({ preventScroll: true })
  })
  listen('matches', 'go', (s) => {
    if (edit && !state.watch.includes(s)) toggle(s)
    $('modal').close()
    studio.pick(s)
  })
  listen('matches', 'move', (s, el) => {
    const i = state.watch.indexOf(s), j = i + Number(el.dataset.n)
    if (i < 0 || j < 0 || j >= state.watch.length) return
    ;[state.watch[i], state.watch[j]] = [state.watch[j], state.watch[i]]
    state.sort = null
    save()
    fill(s)
  })
  input.value = initial
  fill()
  input.focus()
}

export const priceBands = (cfg, symbol) => cfg.funds?.[symbol] ? cfg.etfBands : cfg.bands
