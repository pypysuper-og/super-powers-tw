import { $, click, dialog, escape, icon, listen, store, toast, txt } from './ui.js'
import { compile, blockTitle, labels } from './custom.js'
import { sample } from './sample.js'

const usages = {
  bbRsi: '1 分 K 疊加布林通道 BB(20, 2)，下方顯示 RSI(14)。主圖與副圖共用時間軸。',
  bollinger: '布林通道 BB(20, 2) · 1 分 K 疊加 20 期均線，以及上下各 2 倍標準差的通道。',
  rsi: '1 分 K 下方顯示 RSI(14) 相對強弱指標，以 30 與 70 為參考線。',
  sectorHeatmap: '只看本組自選股。色塊表示產業內等權平均漲跌幅，面積依檔數。點選產業可查看成分股。',
  macd: '1 分 K 疊加 EMA 12、26，下方顯示 MACD 快慢線差、9 期訊號線和柱狀圖。',
  threeLineBreak: '新三價線以當日已收盤的 1 分 K 收盤價判斷突破與反轉，橫軸依突破順序排列。',
  rangeMomentum: '1 分 K 下方比較高低價差占收盤價的百分比、7 期 EMA 及兩者的偏離。',
  watch: '追蹤自選股的成交價和漲跌，迷你走勢顯示最近最多 60 根有成交的分線。',
  heat: '用色塊比較行情清單中的漲跌幅。',
  movers: '依漲跌幅排列本次行情，快速找出領漲股。',
  volume: '比較本次行情的成交總量。',
  breadth: '統計上漲、平盤與下跌家數。',
  sectors: '按訂閱股中有分類及有效成交的股票，比較各產業等權漲跌幅與領漲股。',
  candles: '以成交建立一分 K，開啟圖表時會依權限回補當日資料。沒有成交的分鐘沿用前一筆成交價，成交量為零。',
  trend: '對照分鐘收盤價與參考價的變化。',
  relative: '用 A／B／C 三組比較報酬率。起點可自訂，以第一個共同分鐘的開盤價為基準。',
  summary: '查看成交價、漲跌幅、總量和當日高低。',
  depth: '同時查看五檔買價、賣價和各檔掛單量。',
  tape: '依接收的近 50 筆成交量估算滾動內外盤比，未判定量另列。交易台成交明細可查看算法。',
  profile: '統計最近 50 筆成交在不同價位的分布。',
  pressure: '比較五檔委買量與委賣量的占比。',
  positions: '查看目前帳本的持倉、有效成交價與未另計費稅的未實現估算。',
  orders: '追蹤目前帳本的委託與成交進度。',
  fills: '查看目前帳本的成交價格、方向與張數。',
  signals: '顯示 Steamer 訊號卡的觸發紀錄。',
  health: '檢查工作台的處理延遲、佇列和行情接收狀態。',
}
const categoryIcon = { 圖表與指標: 'chart', 選股: 'grid', 個股: 'chart', 交易帳本: 'list', 監控: 'radar', 我的面板: 'star' }
const keyFor = (p) => (p.kind === 'custom' ? p.panelId + '-' + p.version : p.kind)
const versionKey = (p, v) => p.panelId + '-' + v
function preferredHeight(def) {
  const pixels =
    def?.blocks.reduce(
      (h, b) =>
        h +
        {
          metrics: b.fields?.length > 3 ? 139 : 85,
          bookShare: 109,
          ladder: 65 + 29 * b.levels,
          trend: 220,
          threeLineBreak: 220,
          chart: 265 + (b.panes?.length || 0) * 105,
          heatmap: 326,
          trades: 65 + 29 * b.limit,
          rank: 65 + 29 * b.limit,
          breadth: 108,
        }[b.type],
      0,
    ) || 0
  return pixels > 523 ? 4 : pixels > 346 ? 3 : 2
}
const customItem = (definition, owner, version) => {
  const plan = compile(definition)
  return {
    kind: 'custom',
    version,
    panelId: owner?.panelId,
    name: definition?.title || '無法載入的面板',
    group: '我的面板',
    plan,
    pinnable: !!plan?.single,
    owner,
    width: 6,
    height: preferredHeight(definition),
    desc: definition ? definition.blocks.map(blockTitle).join('、') : '此版本的格式無法顯示。',
  }
}
const button = (id, text, css = '') => `<button id="${id}" class="${css}">${text}</button>`
const pageError = '<div id="libError" role="alert"></div>'
const panelKey = (p) =>
  p.kind === 'custom'
    ? { kind: 'custom', panelId: p.panelId, version: p.version, width: p.width, height: p.height }
    : { kind: p.kind }
const example = {
  format: 'superpy.panel/1',
  title: '盤口觀測器',
  source: 'symbol',
  blocks: [
    { type: 'metrics', fields: ['last', 'changePct', 'total'] },
    { type: 'bookShare' },
    { type: 'ladder', levels: 3 },
  ],
}
const ranking = {
  format: 'superpy.panel/1',
  title: '自選強弱榜',
  source: 'watchlist',
  blocks: [{ type: 'breadth' }, { type: 'rank', sortBy: 'changePct', limit: 4 }],
}

export async function postLocal(state, path, data) {
  const res = await fetch('/api/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Terminal-Token': state.config.token },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(path === 'windows' ? 18000 : 6500),
  }).catch(() => {
    throw Error('無法確認操作結果，請重新檢視後再決定。')
  })
  const result = await res.json()
  if (!res.ok) throw Error(result.error || '無法完成操作')
  return result
}
export class PanelLibrary {
  constructor(studio) {
    this.studio = studio
    this.revision = -1
    this.items = new Map()
    this.native = Object.entries(studio.catalog.kinds).map(([kind, k]) => ({
      ...k,
      kind,
      desc: usages[kind],
      plan: k.recipe ? compile(studio.state.config.panelTemplates[k.recipe]) : null,
    }))
    this.recent = store.get('panel-recent', [])
    if (!Array.isArray(this.recent)) this.recent = []
  }
  hydrate(data) {
    if (!data || data.revision <= this.revision) return
    const notify = this.revision >= 0 && data.pending && data.pending.id !== this.pending?.id
    this.revision = data.revision
    this.pending = data.pending
    this.cards = data.panels
    this.items = new Map(this.native.map((a) => [a.kind, a]))
    for (const card of data.panels)
      for (const saved of card.versions) {
        const item = customItem(saved.definition, card, saved.version)
        this.items.set(keyFor(item), item)
      }
    if (notify) toast('收到自訂面板提案，按 AI 預覽')
    if ($('modal').open && $('panelReview') && !$('panelReview').dataset.opening &&
        $('panelReview').dataset.proposal !== data.pending?.id) {
      $('acceptPanel').disabled = $('discardPanel').disabled = true
      txt('libError', '這份提案已在其他視窗處理，請返回面板庫。')
    }
    if (!this.busy && $('modal').open && $('shelf')) {
      const shelf = $('shelf')
      this.open(shelf.dataset.tab, shelf.dataset.selected, $('panelSearch').value)
    }
  }
  info(p) {
    return this.items.get(keyFor(p)) || customItem(null, null, p.version)
  }
  name(p) {
    const item = this.info(p)
    return item.name + (p.kind === 'custom' ? ' · v' + p.version : '')
  }
  privateList(archived = false) {
    return this.cards
      .filter((a) => a.archived === archived)
      .map((a) => this.items.get(versionKey(a, a.version)))
      .filter(Boolean)
  }
  async send(data, after) {
    if (this.busy) return
    this.busy = true
    const dialogBody = $('libError')
    try {
      const result = await postLocal(this.studio.state, 'library', data)
      const value = await this.studio.fetch('', -1)
      this.hydrate(value?.library)
      this.studio.badge()
      if ($('modal').open && dialogBody === $('libError')) after(result)
    } catch (e) {
      if ($('modal').open && dialogBody && dialogBody === $('libError')) dialogBody.textContent = e.message
      else toast(e.message, true)
    } finally {
      this.busy = false
    }
  }
  async add(item) {
    if (this.busy || !item || item.owner?.archived || this.full) return
    this.busy = true
    try {
      const panels = [...this.studio.current.panels, panelKey(item)]
      if (await this.studio.save({ panels })) {
        const key = keyFor(item)
        this.recent = [key, ...this.recent.filter((v) => v !== key)].slice(0, 8)
        store.set('panel-recent', this.recent)
        $('modal').close()
        $('board').lastElementChild?.scrollIntoView({ block: 'nearest' })
        toast('已加入「' + item.name + '」')
      }
    } finally {
      this.busy = false
    }
  }
  get full() {
    return this.studio.current.panels.length >= this.studio.catalog.limits.panels
  }
  open(tab = 'builtin', selected = '', query = '') {
    const mine = this.privateList(),
      hidden = this.privateList(true)
    const tabs = [
      ['builtin', '內建面板', this.native.length],
      ['mine', '我的面板', mine.length],
      ['recent', '最近使用', null],
    ]
    if (hidden.length) tabs.push(['archived', '已封存', hidden.length])
    if (!tabs.some((t) => t[0] === tab)) tab = 'mine'
    dialog(
      '面板庫',
      `<div id="shelf">
    <div class="shelfTop"><label>${icon('search')}<input id="panelSearch" placeholder="搜尋名稱、用途或元件" autocomplete="off" aria-label="搜尋面板"></label>
     ${button('makePanel', icon('plus') + '建立面板', 'shelfCreate')}
     ${this.pending ? button('pendingPanel', '有待審面板', 'shelfNotice') : ''}
    </div>
    <div class="shelfTabs">${tabs.map(([id, name, n]) => `<button data-shelf="${id}" aria-pressed="${id === tab}">${name}${n == null ? '' : ` <small>${n}</small>`}</button>`).join('')}</div>
    <div class="shelfGrid"><div id="shelfRows" aria-label="可選面板"></div><div id="shelfPreview"></div></div>
    <div class="shelfFoot"><span>${this.studio.current.panels.length} / ${this.studio.catalog.limits.panels} 個面板</span>
    <span>${this.full ? '版面已滿，移除一張後再加入' : '↑ ↓ 選取　Enter 加入　Esc 關閉'}</span></div>${pageError}</div>`,
      true,
    )
    $('shelf').dataset.tab = tab
    $('panelSearch').value = query
    const recent = this.recent.map((id) => this.items.get(id)).filter((a) => a && !a.owner?.archived)
    const list =
      tab === 'builtin' ? this.native : tab === 'mine' ? mine : tab === 'archived' ? hidden : recent
    let visible = [],
      index = 0,
      chosen
    const select = (i, version = null) => {
      if (!visible[i]) return
      index = i
      for (const el of $('shelfRows').querySelectorAll('.shelfRow'))
        el.classList.toggle('chosen', el.dataset.idx === String(i))
      const row = visible[index]
      chosen = version ? this.items.get(versionKey(row, version)) : row
      $('shelf').dataset.selected = keyFor(chosen)
      this.preview(chosen, (v) => select(i, v))
    }
    const display = () => {
      const q = $('panelSearch').value.trim().toLowerCase()
      visible = list.filter((a) => [a.name, a.group, a.kind, a.desc].join(' ').toLowerCase().includes(q))
      const markup = []
      let group = ''
      for (const [i, item] of visible.entries()) {
        if (item.group !== group && tab !== 'recent') {
          group = item.group
          markup.push(`<h3>${icon(categoryIcon[group])}${group}</h3>`)
        }
        const label = escape(item.name)
        markup.push(`<div class="shelfRow" data-idx="${i}">
         <button class="shelfPick" data-pick="${i}" title="預覽${label}">${label}${item.version ? `<small>v${item.version}</small>` : ''}</button>
         ${tab === 'archived' || (item.owner && !item.plan) ? '' : `<button data-add="${keyFor(item)}" aria-label="加入${label}" class="only-icon" ${this.full ? 'disabled' : ''}>${icon('plus')}</button>`}
       </div>`)
      }
      $('shelfRows').innerHTML =
        markup.join('') ||
        `<div class="shelfEmpty">${q ? '找不到相符的面板' : tab === 'mine' ? '還沒有自訂面板。先從範例建立，或請 Agent 送來一份提案。' : '最近使用的面板會出現在這裡。'}</div>`
      chosen = null
      if (visible.length) {
        const pinned = this.items.get(selected)
        const index = visible.findIndex((v) => keyFor(v) === selected)
        if (index < 0 && pinned?.panelId && visible.some((v) => v.panelId === pinned.panelId))
          select(
            visible.findIndex((v) => v.panelId === pinned.panelId),
            pinned.version,
          )
        else select(Math.max(0, index))
        $('shelfRows').querySelector('.chosen').scrollIntoView({ block: 'nearest' })
      } else {
        $('shelfPreview').innerHTML =
          `<div class="shelfIntro">${icon('grid')}<h3>組合自己的看盤資訊</h3><p>把成交摘要、買賣價量、走勢或自選排行做成面板。確認後就能在其他版面重複使用。</p>${button('useExample', '從範例開始', 'shelfCreate')}</div>`
        click('useExample', () => this.editor())
      }
    }
    display()
    listen('shelf', 'shelf', (id) => this.open(id))
    listen('shelfRows', 'pick', (i) => select(Number(i)))
    listen('shelfRows', 'add', (id) =>
      this.add(chosen && keyFor(visible[index]) === id ? chosen : this.items.get(id)),
    )
    click('makePanel', () => this.editor())
    if (this.pending) click('pendingPanel', () => this.review())
    $('panelSearch').oninput = () => {
      selected = ''
      display()
    }
    $('panelSearch').onkeydown = (e) => {
      if (e.isComposing || !visible.length) return
      if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
        e.preventDefault()
        select((index + (e.key === 'ArrowDown' ? 1 : -1) + visible.length) % visible.length)
        $('shelfRows').querySelector('.chosen').scrollIntoView({ block: 'nearest' })
      }
      if (e.key === 'Enter' && !e.repeat && chosen && (!chosen.owner || chosen.plan)) this.add(chosen)
    }
    if (innerWidth > 700) $('panelSearch').focus({ preventScroll: true })
  }
  showSample(item) {
    const single = item.pinnable
    $('sampleTools').innerHTML = `<span class="sampleTag">合成預覽</span>
    ${single ? '<select id="sampleStock" aria-label="預覽商品"><option value="2330">2330 台積電</option><option value="2317">2317 鴻海</option></select>' : ''}
    ${item.plan ? `<select id="sampleMode" aria-label="資料情境"><option value="normal">資料正常</option>${item.plan.blocks.some((b) => b.book) ? '<option value="missing">缺五檔</option>' : ''}<option value="stale">串流中斷</option></select>` : ''}`
    const draw = () => {
      const host = $('sampleBody')
      sample(host, item, $('sampleStock')?.value, $('sampleMode')?.value)
      for (const control of host.querySelectorAll('button,input,select,a')) control.inert = true
    }
    $('sampleTools').onchange = draw
    draw()
  }
  preview(item, changeVersion) {
    const card = item.owner
    $('shelfPreview').innerHTML = `<div class="shelfName"><strong>${escape(item.name)}</strong>
  ${
    card
      ? `<select id="chooseRevision" aria-label="選擇面板版本">${card.versions
          .map(
            (v) =>
              `<option value="${v.version}" ${v.version === item.version ? 'selected' : ''}>v${v.version}${card.version === v.version ? ' 最新' : ''}</option>`,
          )
          .reverse()
          .join('')}</select>`
      : ''
  }
  </div><p>${escape(item.desc)}</p>
  <div class="samplePanel"><div id="sampleTools"></div><div class="tileBody" id="sampleBody" role="region" aria-label="合成資料預覽" tabindex="0"></div></div>
  <div class="shelfScope">${item.pinnable ? '加入後可跟隨焦點或固定商品' : item.plan ? '依這個視窗的自選清單更新' : escape(item.group)} · ${item.width} × ${item.height}</div>
  <div class="panelButtons">
  ${card ? button('archivePanel', card.archived ? '還原面板' : '封存') + (item.plan ? button('editPanel', card.archived ? '複製' : '編輯規格') : '') : ''}
  ${item.recipe && item.plan ? button('copyRecipe', '複製並調整') : ''}
  <span class="grow"></span>
  ${card?.archived ? '' : button('usePanel', '加入工作區', 'applyLayout')}</div>`
    this.showSample(item)
    if ($('copyRecipe')) click('copyRecipe', () => this.editor(item))
    if ($('usePanel')) {
      $('usePanel').disabled = this.full || !!(card && !item.plan)
      click('usePanel', () => this.add(item))
    }
    if (!card) return
    $('chooseRevision').onchange = (e) => changeVersion(Number(e.target.value))
    if ($('editPanel')) click('editPanel', () => this.editor(item))
    click('archivePanel', () =>
      this.send(
        {
          op: card.archived ? 'restore' : 'archive',
          panelId: card.panelId,
          version: card.version,
          revision: this.revision,
        },
        () => {
          this.open('mine')
          toast(card.archived ? '已還原面板' : '已封存，使用中的版面仍會保留')
        },
      ),
    )
  }
  editor(item = null) {
    if (this.pending) {
      this.review()
      return
    }
    const editing = item?.owner && !item.owner.archived
    const spec = item?.plan.def || example
    dialog(
      editing ? '編輯「' + item.name + '」' : '建立我的面板',
      `<div class="specEditor">
    <p>可從下方範例修改，或請 AI 核對資料後提案。工作台接受內建元件、欄位和序列運算。</p>
   <details id="panelAgent"><summary>請 AI 製作面板</summary>${this.studio.agent.form(true)}</details>
    <div class="exampleButtons"><span>載入範例</span>${button('depthExample', '盤口觀測器')}${button('rankExample', '自選強弱榜')}
      ${button('studyExample', '布林通道與 RSI')}${button('momentumExample', '均線與 MACD')}${button('heatExample', '產業熱力圖')}</div>
   <label for="specInput">面板規格 · JSON</label>
   <textarea id="specInput" maxlength="8192" autocomplete="off" spellcheck="false"></textarea>
   <details><summary>可用欄位及元件</summary><p>symbol 可組合 metrics、bookShare、ladder、trend、threeLineBreak（新三價線，採 1 分收盤）、trades。摘要欄位選 1–6 個，支援 last、changePct、total、open、high、low、ref、volume。ladder 的 levels 為 1–5，trades 的 limit 為 1–12。watchlist 可組合 breadth 和 rank，排行依 changePct 或 total 排序，limit 為 1–20。每個元件限用一次。</p></details>
   <details><summary>組合指標與熱力圖</summary><p>chart 依序執行 series 的運算。input 可用 open、high、low、close、volume 或前面的 id。overlays 疊在分 K 上，panes 最多兩個同步副圖。可用線、色帶和副圖柱狀圖。heatmap 僅使用本組自選股，groupBy 選 sector 或 symbol，sizeBy 選 count 或 volume。請從上方範例開始修改。</p></details>
   ${pageError}<div class="panelButtons">${button('toShelf', '返回面板庫')}<span class="grow"></span>
   ${editing ? button('saveAsPanel', '另存新面板…') : ''}${button('previewPanel', editing ? '預覽新版' : '預覽面板', 'applyLayout')}</div>
   </div>`,
      true,
    )
    $('panelAgent').ontoggle = (e) => {
      if (e.target.open && e.target.isConnected) this.studio.agent.bindForm('panel')
    }
    const fill = (v) => {
      $('specInput').value = JSON.stringify(v, null, 2)
    }
    fill(spec)
    click('depthExample', () => fill(example))
    click('rankExample', () => fill(ranking))
    for (const [id, key] of [['studyExample', 'studies'], ['momentumExample', 'momentum'], ['heatExample', 'sectors']])
      click(id, () => fill(this.studio.state.config.panelTemplates[key]))
    click('toShelf', () => item?.recipe ? this.open('builtin', item.kind) : this.open('mine'))
    const propose = (edit) => {
      const data = { op: 'propose', definition: $('specInput').value }
      if (edit) Object.assign(data, { panelId: item.panelId, baseVersion: item.owner.version })
      this.send(data, () => this.review())
    }
    click('previewPanel', () => propose(editing))
    if (editing) click('saveAsPanel', () => propose(false))
  }
  review(opening = null) {
    const draft = opening || this.pending
    if (!draft) {
      this.open('mine')
      return
    }
    const { definition, version, baseVersion, panelId, id, digest } = draft
    const prior = baseVersion ? this.items.get(versionKey(draft, baseVersion)) : null
    const item = customItem(definition, null, version)
    dialog(
      opening ? '建立並開啟面板' : '預覽自訂面板',
      `<div id="panelReview" data-proposal="${id}" ${opening ? 'data-opening="1"' : ''}>
   <div class="shelfGrid">
    <div class="reviewDetails">
     <span class="reviewKind">${prior ? `修改「${escape(prior.name)}」 · v${baseVersion} → v${version}` : '新增至我的面板 · v1'}</span>
     <h3>${escape(item.name)}</h3>
     <p>${item.pinnable ? '單一商品 · 可固定或跟隨焦點' : '自選清單 · 跟隨各視窗'}<br>使用本機行情，只顯示資訊。</p>
     <ol>${definition.blocks.map((b) => `<li>${escape(blockTitle(b))}${b.fields ? `<small>${escape(b.fields.map((f) => labels[f]).join(' · '))}</small>` : ''}</li>`).join('')}</ol>
     <details><summary>檢視完整規格${prior ? '和原版' : ''}</summary>
     <pre>${escape(JSON.stringify(definition, null, 2))}</pre>
     ${prior ? `<strong>原版 v${baseVersion}</strong><pre>${escape(JSON.stringify(prior.plan?.def ?? null, null, 2))}</pre>` : ''}
     </details>
    </div>
    <div class="samplePanel"><div id="sampleTools"></div><div class="tileBody" id="sampleBody" role="region" aria-label="合成資料預覽" tabindex="0"></div></div>
   </div>
   <p>${opening ? '確認後存入面板庫，並加到本窗工作區最前面。保留原面板、自選順序，可復原版面。不會啟用監控、錄製或交易。'
       : prior ? '儲存後，現有版面保留原版本。您可以分別在各面板的設定切換版本。' : '確認後會加入這台電腦的面板庫，現有版面及行情訂閱不會改變。'}</p>
   ${pageError}<div class="panelButtons">
    ${button('discardPanel', '捨棄提案', 'danger')}
    ${button('laterPanel', '稍後處理')}
    ${this.studio.pending ? button('otherPlan', '查看版面提案') : ''}
    <span class="grow"></span>
    <button id="acceptPanel" disabled class="applyLayout">${opening ? '建立並開啟' : prior ? '確認儲存 v' + version : '確認加入我的面板'}</button>
   </div></div>`,
      true,
    )
    this.showSample(item)
    $('acceptPanel').disabled = false
    click('laterPanel', () => $('modal').close())
    if ($('otherPlan')) click('otherPlan', () => this.studio.review(true))
    if (opening) {
      const accept = $('acceptPanel'), discard = $('discardPanel'), error = $('libError')
      if (this.studio.rev !== draft.revision || this.full || this.studio.pending) {
        accept.disabled = true
        error.textContent = '版面已變更、尚有待審版面或空間不足。請捨棄後依最新版本重新預覽。'
      }
      for (const button of [accept, discard]) button.onclick = async () => {
        if (this.busy) return
        this.busy = accept.disabled = discard.disabled = true
        try {
          const op = button === accept ? 'acceptOpen' : 'discardOpen'
          const receipt = await postLocal(this.studio.state, 'agent', { op, id, digest })
          if (this.studio.panelOpen?.id === id) this.studio.panelOpen = receipt
          this.studio.badge()
          if (button.isConnected && $('modal').open) $('modal').close()
          await this.studio.poll()
          toast(button === accept ? '已儲存「' + item.name + '」，可復原版面' : '已捨棄提案')
        } catch (e) {
          error.textContent = e.message + ' 請重新檢視，勿重複送出。'
          discard.disabled = false
          await this.studio.poll()
        } finally { this.busy = false }
      }
      return
    }
    for (const op of ['accept', 'discard'])
      click(op + 'Panel', () =>
        this.send({ op, id, digest }, (result) => {
          this.open('mine', result.panelId ? versionKey(result, result.version) : '')
          toast(op === 'discard' ? '已捨棄提案' : '面板已儲存。可從「我的面板」重複選用。')
        }),
      )
  }
}
