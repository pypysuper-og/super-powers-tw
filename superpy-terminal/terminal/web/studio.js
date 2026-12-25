import { $, html, txt, escape, toast, click, dialog, icon, pct, price, diff, tint, listen } from './ui.js'
import { bindWatchGroups, showWatchName } from './watch-groups.js'
import { drawPanel } from './panels.js'
import { PanelLibrary, postLocal } from './library.js'
import { drawCustom } from './custom.js'
import { ingestSparks } from './sparks.js'
import { WorkspaceTools } from './tools.js'
import { TimeMachine } from './replay.js'
import { AgentPanel } from './agent.js'
import { bindIndicators, chartPlan, chartTitle, indicatorReview, openIndicators, reportIndicators } from './indicators.js'

const groups = ['A', 'B', 'C']

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const clamp = (x, min, max) => Math.max(min, Math.min(max, x))
const close = () => $('modal').close()
const btn = (op, label, image, disabled = false) =>
  `<button class="only-icon" data-tool="${op}" title="${label}" aria-label="${label}" ${disabled ? 'disabled' : ''}>${icon(image)}</button>`
// Mirror the board's forward-only grid placement once per layout, never per quote.
// Extend into empty rows below a tile, stopping at the first overlapping neighbour.
// The saved sizes remain the source of truth while arranging or dragging a grip.
function displayRows(items) {
  const columns = Array(12).fill(null)
  let row = 0, col = 0, bottom = 0
  const slots = items.map(({ width, height }) => {
    // Width is validated by the workspace. The row below the grid is always free.
    while (row < bottom) {
      if (col + width > columns.length) {
        row++
        col = 0
      } else if (columns.slice(col, col + width).some(t => t && t.end > row)) col++
      else break
    }
    const slot = { row, end: row + height }
    bottom = Math.max(bottom, slot.end)
    for (let i = col; i < col + width; i++) {
      if (columns[i]) columns[i].below ??= row
      columns[i] = slot
    }
    col += width
    return slot
  })
  return slots.map(t => (t.below ?? bottom) - t.row)
}

function mergeBars(old, next) {
  const bars = old || []
  for (const b of next) {
    if (!bars.length || b[0] > bars.at(-1)[0]) bars.push(b)
    else if (bars.at(-1)[0] === b[0]) bars[bars.length - 1] = b
  }
  return bars.length > 480 ? bars.slice(-480) : bars
}

export class Studio {
  constructor(state, ctx) {
    this.state = state
    this.ctx = ctx
    this.catalog = state.config.catalog
    this.library = new PanelLibrary(this)
    this.tools = new WorkspaceTools(this)
    this.replay = new TimeMachine(this)
    this.agent = new AgentPanel(this)
    this.routes = new Map()
    this.visibility = new IntersectionObserver(
      (entries) => {
        let refresh = false
        for (const entry of entries) {
          if (entry.isIntersecting && entry.target.offscreen) refresh = true
          entry.target.offscreen = !entry.isIntersecting
        }
        if (refresh) this.render(true)
      },
      { root: $('board'), rootMargin: '80px 0px' },
    )
    this.saving = 0
    this.generation = 0
    this.queue = Promise.resolve()
    this.pinned = {}
    this.pins = ''
    this.last = 0
    this.epoch = 0
    this.editing = false
    this.held = false
  }
  async start() {
    const result = await this.fetch()
    this.receive(result, false)
    this.bind()
    this.replay.bind()
    setInterval(() => this.poll(), 1600)
    document.addEventListener('visibilitychange', () => this.poll())
    return result.current
  }
  async fetch(since = '', library = this.library.revision) {
    const res = await fetch(
      '/api/workspace?library=' +
        library +
        (since ? '&after=' + encodeURIComponent(since) : '') +
        (this.replay.cue ? '&cue=' + this.replay.cue.id : '') +
        (this.panelOpen ? '&opening=' + this.panelOpen.id + '-' + this.panelOpen.status : '') +
        (this.alertDraft ? '&alerts=' + this.alertDraft.id : ''),
    )
    if (!res.ok) throw Error('無法讀取版面設定')
    return res.status === 204 ? null : await res.json()
  }
  async poll() {
    if (
      this.polling ||
      this.saving ||
      document.hidden ||
      this.state.stopped ||
      this.dragging ||
      this.resizing
    )
      return
    this.polling = true
    this.agent.refresh()
    const epoch = this.epoch
    try {
      const next = await this.fetch(this.rev + '-' + (this.pending?.id || ''))
      if (this.epoch !== epoch || this.saving) return
      if (!next) {
        this.reportPanel()
        return
      }
      if (next.revision !== this.rev && ($('modal').open || this.editing)) {
        this.library.hydrate(next.library)
        this.badge()
        return
      }
      this.receive(next)
    } catch {
      // SSE reports service loss; retry a preference read on the next visible cycle.
    } finally {
      this.polling = false
    }
  }
  receive(result, apply = true) {
    const trendsChanged = this.sparksOn !== (result.current.sparks !== false)
    const changed = !same(this.current?.panels, result.current.panels)
    const deskChanged = !this.current || this.current.deskInterval !== result.current.deskInterval ||
      !same(this.current.deskIndicators, result.current.deskIndicators)
    const first = this.rev == null
    const proposal = result.pending && result.pending.id !== this.pending?.id
    this.rev = result.revision
    this.pending = result.pending
    if ('panelOpen' in result) {
      const opening = result.panelOpen
      if (opening?.status === 'pending' && opening.id !== this.panelOpen?.id && !first)
        toast('收到新增面板提案，按 AI 預覽並開啟')
      this.panelOpen = opening
    }
    if ('cue' in result) this.replay.receive(result.cue)
    if ('alertDraft' in result) {
      if (result.alertDraft && result.alertDraft.id !== this.alertDraft?.id && !first)
        toast('收到 Steamer 監控提案，點上方 AI 檢視條件')
      this.alertDraft = result.alertDraft
    }
    this.library.hydrate(result.library)
    const switched = this.current?.watchGroups?.active !== result.current.watchGroups?.active
    this.current = result.current
    this.indicatorTargets = result.indicatorTargets
    this.indicatorChange = result.indicatorChange
    if (deskChanged) this.ctx.applyDeskChart(this.indicatorTargets.desk, this.current, this.rev)
    showWatchName(this.current)
    this.layouts = result.layouts
    const name = result.layoutName || '自訂版面'
    txt('templateName', name)
    $('chooseTemplate').title = name
    this.canUndo = result.undo
    this.badge()
    $('undoWorkspace').disabled = !result.undo
    if (proposal && !first) toast('收到 AI 版面提案，點上方 AI 檢視差異')
    if (changed) {
      const top = $('board').scrollTop
      this.mount()
      if (!first && (this.indicatorChange || $('indicatorManager'))) $('board').scrollTop = top
    }
    this.controls()
    if (!apply) return
    const c = this.current,
      s = this.state
    this.syncing = true
    try {
      if (switched || trendsChanged || !same(c.watchlist, s.watch)) {
        s.watch = [...c.watchlist]
        s.sort = null
        this.ctx.watch()
      }
      if (s.view !== c.view) this.ctx.view(c.view)
      if (s.symbol !== c.symbol || this.want(c.symbol) !== this.pins) this.ctx.connect(c.symbol)
      this.render(true)
      this.reportPanel()
    } finally {
      this.syncing = false
    }
  }
  save(changes) {
    if (!this.syncing) return this.write({ op: 'edit', changes })
  }
  write(fields) {
    const generation = this.generation
    this.saving++
    this.epoch++
    this.queue = this.queue.then(async () => {
      let response
      try {
        if (this.generation !== generation) return false
        const r = await fetch('/api/workspace', {
          method: 'POST',
          headers: { 'X-Terminal-Token': this.state.config.token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ revision: this.rev, ...fields }),
        })
        response = await r.json()
        if (!r.ok) throw Error(response.error || '儲存失敗')
        this.receive(response, this.saving === 1)
        return true
      } catch (e) {
        this.generation++
        try {
          this.receive(await this.fetch())
        } catch {}
        const notice = e.message || '無法儲存工作區'
        if ($('modal').open) {
          let err = $('layoutError')
          if (!err) {
            err = document.createElement('p')
            err.id = 'layoutError'
            err.className = 'up'
            $('body').append(err)
          }
          err.textContent = notice
        }
        toast(notice, true)
        return false
      } finally {
        this.saving--
      }
    })
    return this.queue
  }
  get sparksOn() {
    return this.current?.sparks !== false
  }
  get target() {
    return (this.state.view === 'studio' && (this.pendingTarget?.target ?? this.current?.target)) || ''
  }
  async chooseTarget(target) {
    if (target === this.target) return
    const change = (this.pendingTarget = { target })
    // A watch click in the same input burst must go to the indicated group,
    // even if the local settings write has not returned yet.
    this.controls()
    this.render(true)
    await this.save(change)
    if (this.pendingTarget === change) {
      this.pendingTarget = null
      this.controls()
      this.render(true)
    }
  }
  get selectedSymbol() {
    return this.links?.groups[this.target] || this.state.symbol
  }
  toggleSparks() {
    return this.save({ sparks: !this.sparksOn })
  }
  controls() {
    const active = this.pendingTarget?.target ?? this.current?.target ?? ''
    const toggles = [$('watchTrend'), ...$('board').querySelectorAll('[data-tool=sparks]')]
    for (const button of toggles) button.setAttribute('aria-pressed', String(this.sparksOn))
    $('watch').classList.toggle('withSparks', this.sparksOn)
    html(
      'groupBar',
      ['', ...groups]
        .map((g) => {
          const stock = this.links?.groups[g] || ''
          const title = g
            ? `選股送到各視窗的 ${g} 組 · ${stock} ${stock ? this.ctx.name(stock) : ''}`
            : '選股只切換本窗焦點'
          return `<button data-target="${g}" aria-pressed="${g === active}" title="${escape(title)}">${g || '本窗'}${g ? `<span>${stock || '—'}</span>` : ''}</button>`
        })
        .join(''),
    )
  }
  pick(symbol, group = this.target) {
    if (!group) return this.ctx.connect(symbol)
    const active = this.routes.get(group)
    if (active) {
      active.next = symbol
      return active.work
    }
    const route = { next: symbol, scene: this.links?.scene ?? 0 }
    this.routes.set(group, route)
    route.work = this.sendGroup(group, route)
    return route.work
  }
  async sendGroup(group, route) {
    // At most one request and the newest pending choice for each group.
    try {
      while (route.next && this.routes.get(group) === route) {
        const symbol = route.next
        route.next = null
        await postLocal(this.state, 'links', { group, symbol, scene: route.scene })
        if (
          !route.next &&
          this.routes.get(group) === route &&
          !this.current.panels.some((p) => p.group === group || p.kind === 'relative')
        )
          toast(`${group} 組已切到 ${symbol}。點面板標題的商品即可加入該組。`)
      }
    } catch (e) {
      toast(e.message, true)
    } finally {
      if (this.routes.get(group) === route) this.routes.delete(group)
    }
  }
  async onLinks(next) {
    const old = this.links
    if (old && old.revision >= next.revision) return
    this.links = next
    this.controls()
    if (old && old.scene !== next.scene) {
      this.epoch++
      this.generation++
      this.pendingTarget = null
      this.routes.clear()
      this.editMode(false)
      this.held = false
      this.dragging = this.resizing = null
      if ($('modal').open) $('modal').close()
      await this.queue
      try {
        const result = await this.fetch('', -1)
        if (result.revision >= this.rev) this.receive(result)
      } catch {
        toast('還原後正在重新同步版面', true)
      }
    } else this.render(true)
  }
  get needsSparks() {
    return (
      this.sparksOn && (this.state.view !== 'studio' || this.current.panels.some((p) => p.kind === 'watch'))
    )
  }
  want(symbol) {
    const base = '&links=1' + (this.needsSparks ? '&sparks=2' : '')
    if (this.state.view !== 'studio') return base
    const list = this.current.panels
    const pins = [...new Set(list.map((p) => p.symbol).filter((s) => s && s !== symbol))].sort().join(',')
    const joined = groups.filter((g) => list.some((p) => p.group === g || p.kind === 'relative')).join('')
    return base + (pins ? '&pins=' + encodeURIComponent(pins) : '') + (joined ? '&groups=' + joined : '')
  }
  openStream(symbol) {
    this.pinned = {}
    this.trackTrends = this.needsSparks
    this.pins = this.want(symbol)
    if (this.state.view === 'studio') {
      for (const section of $('board').children) {
        const p = this.current.panels[Number(section.dataset.index)]
        if (p.kind === 'custom' || p.kind === 'relative' || this.library.info(p).pinnable)
          html(section.querySelector('.tileBody'), '<div class="empty">同步行情中…</div>')
      }
    }
    return this.pins
  }
  ingest(f) {
    if (this.trackTrends) ingestSparks(f)
    if (f.full) this.pinned = {}
    for (const [s, d] of Object.entries(f.pinned || {})) {
      this.pinned[s] = { ...d, bars: f.full ? d.bars : mergeBars(this.pinned[s]?.bars, d.bars) }
    }
  }
  changeView() {
    const yes = this.state.view === 'studio'
    $('workspace').hidden = yes
    $('studio').hidden = !yes
    if (!yes) this.editMode(false)
    if (!this.syncing && this.state.symbol && this.want(this.state.symbol) !== this.pins)
      this.ctx.connect(this.state.symbol)
    this.render(true)
  }
  mount() {
    const items = this.current.panels
    const fit = displayRows(items)
    this.visibility.disconnect()
    const markup = items
      .map((p, i) => {
        const k = this.library.info(p)
        const chart = this.indicatorTargets['panel:' + (i + 1)]
        const label = escape(chartTitle(this, i))
        const title = k.pinnable
          ? `<button class="panelSymbol" data-tool="config" title="固定股票或連動"></button>`
          : ''
        return `<article class="panel tile" data-index="${i}" data-kind="${p.kind}" style="--cols:${p.width};--rows:${p.height};--fit-rows:${fit[i]}">
    <header draggable="true" class="tileHead" title="拖曳標題以調整順序">
      <i class="tileGrip">${icon('grip')}</i><h2 title="${label}">${label}</h2>${title}<div class="grow"></div>
      <span class="tileHint"></span>
      ${p.kind === 'watch' ? btn('sparks', '顯示或隱藏迷你走勢', 'chart') : ''}
      ${chart ? btn('indicators', '調整技術指標', 'chart') : ''}
      ${this.state.config.desktop ? btn('detach', '在新視窗開啟' + label, 'popout') : ''}
      ${btn('config', '設定' + label, 'sliders')}
      <span class="toolsEdit">${btn('remove', '移除' + label, 'x', items.length === 1)}</span>
    </header>
    <div class="tileBody"></div>
    <div class="sizeGrip" title="拖曳調整大小"></div></article>`
      })
      .join('')
    html('board', markup)
    for (const tile of $('board').children) {
      const index = Number(tile.dataset.index)
      const target = this.indicatorTargets['panel:' + (index + 1)]
      if (target?.recipe) {
        tile.chartPlan = chartPlan(this.library.info(items[index]).plan, target, this.rev)
      } else delete tile.chartPlan
      this.visibility.observe(tile)
    }
    this.updateScope()
    this.render(true)
  }
  updateScope() {
    txt('studioScope', (this.state.config.desktop ? '視窗 ' + this.state.config.desktop.slot + ' · ' : '本次行情 ') +
      this.state.config.order.length + ' 檔')
  }
  render(force = false) {
    const s = this.state
    if (s.view !== 'studio' || !s.frame || !s.paper || this.held || this.resizing || this.dragging) return
    const now = performance.now()
    const interval = s.slow ? 180 : 40
    if (!force && now - this.last < interval) {
      if (!this.trailing)
        this.trailing = setTimeout(
          () => {
            this.trailing = 0
            this.render(true)
          },
          Math.ceil(interval - (now - this.last)),
        )
      return
    }
    clearTimeout(this.trailing)
    this.trailing = 0
    this.last = now
    this.fresh = !!this.ctx.streamFresh()
    const focus = s.quotes[this.selectedSymbol]
    html(
      'focusStock',
      `<strong>${this.target ? this.target + ' 組 · ' : ''}${this.selectedSymbol}　${this.ctx.name(this.selectedSymbol)}</strong><span class="num ${tint(diff(focus))}">${price(focus.price)}　${focus.price ? pct(focus) : '—'}</span>${icon('down')}`,
    )
    if (!this.current) return
    for (const el of $('board').children) {
      if (el.offscreen && !force) continue
      const index = Number(el.dataset.index)
      const p = this.current.panels[index],
        symbol = p.symbol || this.links?.groups[p.group] || s.symbol
      const detail = symbol === s.symbol ? { ...s.frame.detail, bars: s.bars } : this.pinned[symbol]
      const plan = el.chartPlan || this.library.info(p).plan
      const label = el.querySelector('.panelSymbol')
      if (label) {
        const q = s.quotes[symbol] || { tickProblem: '同步行情中', bookProblem: '同步行情中', problem: '同步行情中' }
        const mode = p.group ? p.group + ' 組' : p.symbol ? '固定' : '連動'
        if (label.code !== symbol || label.mode !== mode || label.labelVersion !== s.labelVersion) {
          label.labelVersion = s.labelVersion
          label.code = symbol
          label.mode = mode
          label.dataset.group = p.group || ''
          html(
            label,
            `<span class="linkMode">${icon(p.symbol ? 'pin' : 'chain')}<span>${mode}</span></span>${symbol} <span class="linkName">${escape(this.ctx.name(symbol))}</span>`,
          )
          label.title = mode + ' ' + symbol + ' ' + this.ctx.name(symbol) + ' · 點選設定商品'
          label.classList.toggle('pinned', !!p.symbol)
        }
        const hint = el.querySelector('.tileHint')
        const issue = plan ? (plan.tick && q.tickProblem) || (plan.book && q.bookProblem) || '' : q.problem
        if (hint.textContent !== (issue || '')) {
          hint.textContent = issue || ''
          hint.title = issue || ''
        }
      }
      const host = el.querySelector('.tileBody')
      if (plan || p.kind === 'custom') drawCustom(host, plan, s, symbol, detail, this.ctx, force, this.fresh)
      else drawPanel(host, p.group ? { ...p, symbol } : p, s, detail, this.ctx, this, force)
    }
    $('board').dataset.sent = String(s.frame.sent)
    $('board').dataset.seq = String(s.frame.seq)
  }
  reportPanel() {
    reportIndicators(this)
    const item = this.panelOpen, revision = this.rev
    if (item?.status !== 'applied' || this.reporting ||
        this.state.view !== 'studio' || this.current.view !== 'studio' || document.hidden) return
    const index = this.current.panels.findIndex(
      (p) => p.panelId === item.panelId && p.version === item.version,
    )
    const tile = $('board').children[index]
    if (!tile?.querySelector('.customBlock') ||
        tile.querySelector('h2')?.textContent !== this.library.name(this.current.panels[index])) return
    const charts = item.definition.blocks.filter(b => ['threeLineBreak', 'chart', 'heatmap'].includes(b.type))
    const chartReady = charts.length ? charts.every(b => {
      if (b.type === 'threeLineBreak') return !!tile.querySelector('.breakChart svg rect')
      if (b.type === 'heatmap') return !!tile.querySelector('.heatTiles [data-heat]')
      const chart = tile.querySelector('[data-block=chart] canvas')
      return chart?.dataset.studyReady === 'true' && chart.dataset.symbol === this.current.symbol
    }) : null
    if (this.reported?.revision === revision && this.reported.chartReady === chartReady) return
    this.reporting = true
    requestAnimationFrame(async () => {
      try {
        if (document.hidden || this.rev !== revision || !tile.isConnected || !tile.clientWidth ||
            this.state.view !== 'studio' || this.state.symbol !== this.current.symbol) return
        if (item.definition.source === 'symbol' &&
            tile.querySelector('.panelSymbol')?.code !== this.current.symbol) return
        if (item.appliedRevision === revision && this.reported?.revision !== revision) $('board').scrollTop = 0
        await postLocal(this.state, 'agent', {
          op: 'displayPanel', id: item.id, revision, panelId: item.panelId, version: item.version,
          symbol: this.state.symbol, chartReady,
        })
        this.reported = { revision, chartReady }
      } catch {
        // No positive acknowledgement until the next successful display check.
      } finally {
        this.reporting = false
      }
    })
  }
  editMode(yes) {
    this.editing = yes
    $('board').classList.toggle('arrange', yes)
    $('editPanels').classList.toggle('on', yes)
    $('editPanels').setAttribute('aria-pressed', String(yes))
    $('editPanels').innerHTML = icon('edit') + (yes ? '完成' : '編排')
    this.render(true)
  }
  async replace(panels) {
    if (await this.save({ panels })) {
      close()
      this.render(true)
    }
  }
  async reorder(from, to) {
    if (from === to) return
    const items = [...this.current.panels]
    items.splice(to, 0, items.splice(from, 1)[0])
    await this.replace(items)
  }

  chooseTemplate() {
    const preview = (panels) =>
      `<div class="layoutMock">${panels.map((p) => `<span style="grid-column:span ${p.width};grid-row:span ${p.height}"></span>`).join('')}</div>`
    dialog(
      '選擇工作區範本',
      `<p>保留自選清單與焦點商品，套用後可復原。</p><div class="templateList" id="templates">${Object.entries(
        this.catalog.templates,
      )
        .map(
          ([key, t]) =>
            `<button data-template="${key}">${preview(t.panels)}<b>${t.name}</b><small>${t.panels.length} 個面板</small></button>`,
        )
        .join('')}</div><h3>我的版面</h3>
        <div class="layoutNames" id="myLayouts">${this.layouts.map((t) => `<div><button data-load="${t.id}">${escape(t.name)}<small>${t.panels.length} 個面板</small></button><button data-forget="${t.id}" aria-label="移除儲存的版面 ${escape(t.name)}">${icon('trash')}</button></div>`).join('')}</div>
        <div class="saveLayout"><input id="layoutName" maxlength="24" aria-label="新版面名稱" placeholder="例如　開盤觀察" autocomplete="off"><button id="saveLayout">儲存目前版面</button></div>`,
      true,
    )
    click('saveLayout', async () => {
      if (await this.write({ op: 'save', name: $('layoutName').value.trim() })) {
        this.chooseTemplate()
        toast('已儲存版面')
      }
    })
    listen('myLayouts', 'load', async (id) => {
      if (await this.write({ op: 'load', id })) {
        close()
        $('board').scrollTop = 0
      }
    })
    listen('myLayouts', 'forget', (id) => {
      const item = this.layouts.find((t) => t.id === id)
      if (!item) return
      dialog(
        '移除儲存的版面？',
        `<p>移除「${escape(item.name)}」後，正在使用的面板與自選清單會保留。</p><div class="panelButtons"><button id="keepLayout">返回</button><span class="grow"></span><button class="danger" id="forgetLayout">移除</button></div>`,
      )
      click('keepLayout', () => this.chooseTemplate())
      click('forgetLayout', async () => {
        if (await this.write({ op: 'forget', id })) this.chooseTemplate()
      })
    })
    listen('templates', 'template', async (template) => {
      if (await this.save({ template })) {
        close()
        $('board').scrollTop = 0
      }
    })
  }
  badge() {
    const count = [this.pending, this.library.pending, this.replay.cue, this.alertDraft,
      this.panelOpen?.status === 'pending'].filter(Boolean).length
    $('agent').classList.toggle('pending', count > 0)
    $('proposalDot').hidden = !count
    txt('proposalDot', count)
    if ($('reviewIncoming')) $('reviewIncoming').hidden = !count
  }
  async openWindow(index) {
    if (!this.state.config.desktop || this.opening) return
    this.opening = true
    try {
      if (this.saving) await this.queue
      const obj = index === undefined ? { op: 'open' } : { op: 'detach', revision: this.rev, index }
      const result = await postLocal(this.state, 'windows', obj)
      toast('正在開啟視窗 ' + result.slot + '，共用目前的行情引擎')
    } catch (e) {
      toast(e.message, true)
    } finally {
      this.opening = false
    }
  }
  addPanel() {
    this.library.open()
  }
  configure(i) {
    const panels = this.current.panels,
      p = panels[i],
      kind = this.library.info(p)
    const value = (id, title, selected, options) =>
      `<label>${title}<select id="${id}">${options.map(([val, label]) => `<option value="${val}" ${val === selected ? 'selected' : ''}>${label}</option>`).join('')}</select></label>`
    const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => [i + from, i + from])
    const stocks = this.state.config.order.map((s) => [s, s + '　' + this.ctx.name(s)])
    dialog(
      '設定' + kind.name,
      `<div class="panelForm">
    ${
      kind.owner
        ? value(
            'tileVersion',
            '使用版本',
            p.version,
            kind.owner.versions
              .filter((v) => v.definition)
              .map((v) => [v.version, 'v' + v.version + '　' + escape(v.definition.title)]),
          )
        : ''
    }
    ${kind.pinnable ? value('tilePin', '商品', p.group ? '@' + p.group : p.symbol || '', [['', '跟隨本窗焦點'], ...groups.map((g) => ['@' + g, g + ' 組 · ' + (this.links?.groups[g] || '跨窗連動')]), ...stocks]) : ''}
    ${value(
      'tileOrder',
      '排列順序',
      i,
      panels.map((a, j) => [j, '第 ' + (j + 1) + ' 個']),
    )}
    ${value(
      'tileWidth',
      '寬度',
      p.width,
      range(3, 12).map(([v]) => [v, v + ' / 12 欄']),
    )}
    ${value(
      'tileHeight',
      '高度',
      p.height,
      range(1, 4).map(([v]) => [v, v + ' 列']),
    )}
   </div><p>寬度不足時會自動換行。個股面板可固定商品，最多同時固定 4 檔。</p>
   <div class="panelButtons"><button class="danger" id="removeTile" ${panels.length === 1 ? 'disabled' : ''}>移除面板</button><span class="grow"></span>
   <button id="duplicateTile" ${panels.length >= 12 ? 'disabled' : ''}>複製一份</button><button class="applyLayout" id="applyTile">套用</button></div>`,
    )
    const save = (copy) => {
      const next = [...panels]
      const item = {
        ...p,
        width: Number($('tileWidth').value),
        height: Number($('tileHeight').value),
      }
      if ($('tileVersion')) item.version = Number($('tileVersion').value)
      if (item.version !== p.version) delete item.indicators
      delete item.symbol
      delete item.group
      if (this.library.info(item).pinnable && $('tilePin')?.value) {
        const choice = $('tilePin').value
        if (choice.startsWith('@')) item.group = choice.slice(1)
        else item.symbol = choice
      }
      if (!copy) next.splice(i, 1)
      next.splice(Number($('tileOrder').value) + (copy ? 1 : 0), 0, item)
      this.replace(next)
    }
    if ($('tileVersion') && $('tilePin'))
      $('tileVersion').onchange = () => {
        $('tilePin').disabled = !this.library.info({ ...p, version: Number($('tileVersion').value) })
          .pinnable
      }
    click('applyTile', () => save(false))
    click('duplicateTile', () => save(true))
    click('removeTile', () => this.replace(panels.filter((_, j) => i !== j)))
  }
  review(layoutOnly = false) {
    if (!layoutOnly && this.panelOpen?.status === 'pending') return this.library.review(this.panelOpen)
    if (!layoutOnly && this.alertDraft) return this.agent.reviewAlerts(this.alertDraft)
    if (!layoutOnly && this.replay.cue) return this.replay.review()
    if (!layoutOnly && this.library.pending) {
      this.library.review()
      return
    }
    const plan = this.pending,
      cur = this.current
    const summary = (doc) => `<dl class="plan">
    <dt>頁籤</dt><dd>${this.catalog.views[doc.view]}</dd>
    <dt>焦點</dt><dd>${doc.symbol} ${this.ctx.name(doc.symbol)}</dd>
    <dt>自選股</dt><dd>${doc.watchlist.join('、') || '空白'}</dd>
    <dt>連動目標</dt><dd>${doc.target ? doc.target + ' 組' : '本窗'}</dd>
    <dt>迷你走勢</dt><dd>${doc.sparks === false ? '關閉' : '開啟'}</dd>
    <dt>面板</dt><dd>${doc.panels.map((p, i) => `<div>${i + 1}. ${escape(this.library.name(p))}　${p.width} × ${p.height} ${p.kind === 'relative' ? ' · 起點 ' + (p.start || '09:00') : p.group ? ' · ' + p.group + ' 組' : p.symbol ? ' · 固定 ' + p.symbol : ''}</div>`).join('')}</dd></dl>`
    const key = `<p>工作區 <code id="profile">${escape(this.state.config.profile)}</code>　版本 <b id="revision">${this.rev}</b></p>`
    if (!plan) return this.agent.compose()
    const changes = indicatorReview(this)
    dialog(
      changes ? '檢視 AI 指標提案' : '檢視 AI 版面提案',
      key + (changes || `<div class="comparison"><section><h3>目前設定</h3>${summary(cur)}</section><section><h3>套用後</h3>${summary(plan.after)}</section></div>`) + `
    <p>套用後會依畫面需要調整行情訂閱。可復原上一次版面變更，不會建立訊號或送出委託。</p><div class="panelButtons"><button id="discardPlan">捨棄提案</button><span class="grow"></span><button id="acceptPlan" class="applyLayout">套用提案</button></div>`,
      true,
    )
    const revision = this.rev
    for (const op of ['accept', 'discard'])
      click(op + 'Plan', async () => {
        $('acceptPlan').disabled = $('discardPlan').disabled = true
        const ok = await this.write({ op, revision, id: plan.id })
        close()
        if (ok) toast(op === 'accept' ? '已套用 AI 版面提案' : '已捨棄提案')
      })
  }
  bind() {
    bindIndicators(this)
    this.tools.bind()
    click('watchTrend', () => this.toggleSparks())
    listen('groupBar', 'target', (target) => this.chooseTarget(target))
    click('agent', () => this.agent.open())
    if (this.state.config.desktop) {
      $('newWindow').hidden = false
      click('newWindow', () => this.openWindow())
    }
    click('chooseTemplate', () => this.chooseTemplate())
    click('undoWorkspace', () => this.write({ op: 'undo' }))
    click('editPanels', () => this.editMode(!this.editing))
    click('addPanel', () => this.addPanel())
    bindWatchGroups(this)
    click('studioWatch', () => this.ctx.search(true))
    click('focusStock', () => this.ctx.search(false))
    const board = $('board')
    const focus = (s) => this.pick(s)
    listen('board', 'focus', focus)
    listen('board', 'goto', focus)
    listen('board', 'tool', (action, button) => {
      const index = Number(button.closest('.tile').dataset.index)
      if (action === 'config') this.configure(index)
      else if (action === 'indicators') openIndicators(this, 'panel:' + (index + 1))
      else if (action === 'sparks') this.toggleSparks()
      else if (action === 'detach') this.openWindow(index)
      else if (action === 'remove') this.replace(this.current.panels.filter((_, i) => i !== index))
    })
    board.addEventListener('dragstart', (e) => {
      if (!e.target.matches('.tileHead') || this.saving) {
        e.preventDefault()
        return
      }
      const tile = e.target.closest('.tile')
      this.dragging = tile
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('text/plain', tile.dataset.index)
      tile.classList.add('moving')
    })
    board.addEventListener('dragover', (e) => {
      if (!this.dragging) return
      const target = e.target.closest('.tile')
      if (!target || target === this.dragging) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      board.querySelector('.over')?.classList.remove('over')
      target.classList.add('over')
    })
    const done = () => {
      board.querySelector('.over')?.classList.remove('over')
      this.dragging?.classList.remove('moving')
      this.dragging = null
      this.held = false
    }
    board.addEventListener('dragend', done)
    board.addEventListener('drop', (e) => {
      e.preventDefault()
      const target = e.target.closest('.tile')
      if (target && this.dragging)
        this.reorder(Number(this.dragging.dataset.index), Number(target.dataset.index))
      done()
    })
    board.addEventListener('pointerdown', (e) => {
      this.held = !!e.target.closest('.tileBody')
      if (!e.target.closest('.sizeGrip') || this.saving || e.button !== 0) return
      e.preventDefault()
      const tile = e.target.closest('.tile')
      const index = Number(tile.dataset.index)
      const p = this.current.panels[index]
      this.resizing = {
        tile,
        index,
        p,
        x: e.clientX,
        y: e.clientY,
        next: p,
        id: e.pointerId,
        col: (board.clientWidth + 7) / 12,
        row: (tile.offsetHeight + 7) / (this.editing ? p.height : Number(tile.style.getPropertyValue('--fit-rows'))),
      }
      tile.classList.add('resizing')
      board.setPointerCapture(e.pointerId)
    })
    board.addEventListener('pointermove', (e) => {
      const a = this.resizing
      if (!a || e.pointerId !== a.id) return
      const width = clamp(a.p.width + Math.round((e.clientX - a.x) / a.col), 3, 12)
      const height = clamp(a.p.height + Math.round((e.clientY - a.y) / a.row), 1, 4)
      a.tile.style.setProperty('--cols', width)
      a.tile.style.setProperty('--rows', height)
      a.next = { ...a.p, width, height }
    })
    const finish = (e) => {
      this.held = false
      const a = this.resizing
      if (!a) return
      this.resizing = null
      a.tile.classList.remove('resizing')
      a.tile.style.setProperty('--cols', a.p.width)
      a.tile.style.setProperty('--rows', a.p.height)
      if (e.type === 'pointerup' && e.pointerId === a.id && !same(a.p, a.next))
        this.replace(this.current.panels.map((p, i) => (i === a.index ? a.next : p)))
    }
    for (const key of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(key, finish)
    window.addEventListener('resize', () => this.render(true))
  }
}
