import { $, html, escape, toast, click, dialog, icon, listen, time } from './ui.js'
import { postLocal } from './library.js'
import { GlobalConfirmation } from './confirmation.js'
import { canOrder, productMatches } from './products.js'

const targets = ['', 'A', 'B', 'C']
const groupName = (g) => (g ? g + ' 組' : '本窗')
const legend = (groups) =>
  Object.entries(groups)
    .map(([g, code]) => `<span data-group="${g}"><b>${g}</b> ${escape(code)}</span>`)
    .join('')

export class WorkspaceTools {
  constructor(studio) {
    this.studio = studio
    this.state = studio.state
    this.confirmation = new GlobalConfirmation((obj) => postLocal(this.state, 'flash', obj), this.state.config)
  }
  bind() {
    click('command', () => this.palette())
    click('flashOpen', () => this.flash())
    if (this.state.config.desktop) {
      $('scenes').hidden = false
      click('scenes', () => this.scenes())
    }
    window.addEventListener('keydown', (e) => {
      if (e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && e.key.toLowerCase() === 'p') {
        e.preventDefault()
        if (!e.repeat && !e.isComposing && !$('modal').open) this.palette()
      }
    })
  }
  async request(obj) {
    await Promise.all([this.studio.queue, ...[...this.studio.routes.values()].map((r) => r.work)])
    return postLocal(this.state, 'windows', obj)
  }
  flash() {
    const { state, studio } = this
    const focus = studio.selectedSymbol || state.symbol
    if (!state.config.desktop) {
      if (!canOrder(state.config, focus)) return toast('請選擇有行情的普通股或台幣 ETF', true)
      window.open(
        '/flash.html?symbol=' + encodeURIComponent(focus),
        '_blank',
        'popup,noopener,width=362,height=652',
      )
      return
    }
    const order = [...new Set([focus, ...state.watch, ...state.config.order])].filter((s) => canOrder(state.config, s))
    const group = Object.values(studio.links?.groups || {}).filter((s) => order.includes(s))
    dialog(
      '閃電下單',
      `<section id="flashPicker"><div class="flashPolicy" id="globalSettings"></div><div class="pickerHead"><b>選擇商品</b>
      <button id="focusOnly" ${order.includes(focus) ? '' : 'disabled'}>目前股票</button><button id="pickGroup" ${group.length ? '' : 'disabled'}>A / B / C</button></div>
      <p>各窗獨立選股和設定張數，${state.config.execution === 'broker' ? '共用券商實單帳號 ' + escape(state.config.account) + '。' : '共用本機模擬帳本，不會送到券商。'}</p>
      <div id="pickStocks">${order.length ? '' : '<p>請先在工作台選擇有行情的普通股或台幣 ETF。</p>'}${order.map((s) => `<label><input type="checkbox" value="${s}" ${s === focus ? 'checked' : ''}><span>${s}</span> ${escape(studio.ctx.name(s))}</label>`).join('')}</div>
      <div class="copies"><label>每檔 <select id="copies"><option value="1">1 窗</option><option value="2">2 窗</option><option value="3">3 窗</option></select></label>工作台與小窗合計最多 ${state.config.desktop.limit} 窗</div>
      <div role="alert" id="pickerError"></div><div class="actions"><button class="secondary" id="flashBack">取消</button><button class="primary" id="launchFlash"></button></div></section>`,
    )
    this.confirmation.mount($('globalSettings'))
    const checks = [...$('pickStocks').querySelectorAll('input')]
    const selected = () =>
      checks.filter((c) => c.checked).flatMap((c) => Array(Number($('copies').value)).fill(c.value))
    const update = () => {
      const n = selected().length
      $('launchFlash').textContent = '開啟 ' + n + ' 個小窗'
      $('launchFlash').disabled = !n || n >= state.config.desktop.limit
      $('pickerError').textContent = n >= state.config.desktop.limit ? '請保留一個工作台視窗的空間' : ''
    }
    const choose = (codes) => {
      checks.forEach((c) => (c.checked = codes.includes(c.value)))
      update()
    }
    $('pickStocks').onchange = update
    $('copies').onchange = update
    click('focusOnly', () => choose([focus]))
    click('pickGroup', () => choose(group))
    click('flashBack', () => $('modal').close())
    click('launchFlash', async () => {
      if (this.confirmation.busy || this.confirmation.asking || this.launching) return
      this.launching = true
      const el = $('launchFlash'),
        symbols = selected()
      el.disabled = true
      try {
        await this.request({ op: 'flash', symbols })
        if (el.isConnected) $('modal').close()
        toast('已要求開啟 ' + symbols.length + ' 個閃電下單窗')
      } catch (e) {
        if (el.isConnected) {
          el.disabled = false
          $('pickerError').textContent = e.message
        }
      } finally {
        this.launching = false
      }
    })
    update()
  }
  palette() {
    const { state, studio } = this,
      { ctx, library } = studio
    const desktop = state.config.desktop
    dialog(
      '快速指令盤',
      `<section id="palette">
      <label class="quickSearch">${icon('search')}<input id="commandQuery" autocomplete="off" placeholder="搜尋股票、面板${desktop ? '、情境' : ''}，或輸入 A 2330" aria-label="搜尋快速指令" role="combobox" aria-controls="commandRows" aria-expanded="true"/></label>
      <div class="destinations" id="commandTargets" role="group" aria-label="選股目標"></div>
      <div id="commandRows" role="listbox" aria-label="指令結果"></div>
      <div class="keyHints"><span><kbd>↑</kbd><kbd>↓</kbd> 選擇　<kbd>Enter</kbd> 執行</span><span>僅調整顯示</span></div>
      </section>`,
      true,
    )
    const input = $('commandQuery')
    let target = studio.target,
      index = 0,
      results = [],
      inventory
    const run = (i) => {
      if (!results[i]) return
      $('modal').close()
      results[i].action()
    }
    const highlight = (n, scroll = true) => {
      const count = results.length
      if (!count) {
        input.removeAttribute('aria-activedescendant')
        return
      }
      $('cmd' + index)?.setAttribute('aria-selected', 'false')
      index = (n + count) % count
      const el = $('cmd' + index)
      el.setAttribute('aria-selected', 'true')
      input.setAttribute('aria-activedescendant', el.id)
      if (scroll) el.scrollIntoView({ block: 'nearest' })
    }
    const draw = (keep = false) => {
      const previous = keep && results[index]?.label
      const text = input.value.trim()
      const prefix = text.match(/^([abc])(?:\s+|(?=\d))/i)
      const dest = prefix ? prefix[1].toUpperCase() : target
      const query = text
        .slice(prefix?.[0].length || 0)
        .toLowerCase()
        .trim()
      html(
        'commandTargets',
        '<span>選股送到</span>' +
          targets
            .map((g) => `<button data-dest="${g}" aria-pressed="${dest === g}">${groupName(g)}</button>`)
            .join(''),
      )
      results = []
      const add = (image, label, tag, action, aliases = '') => {
        const value = [label, tag, aliases].join(' ').toLowerCase()
        if (!query || query.split(/\s+/).every((word) => value.includes(word)))
          results.push({ image, label, tag, action })
      }
      const stock = (s) => results.push({
        image: 'cross', label: s + '　' + ctx.name(s), tag: '送到' + groupName(dest),
        action: () => studio.pick(s, dest),
      })
      if (query || prefix) productMatches(state, query).forEach(stock)
      if (!prefix) {
        const seen = new Set()
        for (const sig of state.frame?.steamer.signals || []) {
          const s = sig.symbol
          if (seen.has(s) || seen.size >= 3 || !state.config.symbols[s]) continue
          seen.add(s)
          add(
            'radar',
            `${s} ${ctx.name(s)} · ${ctx.cardNames[sig.card] || 'Steamer'} ${time(sig.second)}`,
            '訊號 → ' + groupName(dest),
            () => studio.pick(s, dest),
            'Steamer 訊號',
          )
        }
        if (desktop) {
          add('stack', '看盤情境', '儲存或還原整組視窗', () => this.scenes(), '多螢幕')
          add('popout', '新增視窗', 'Ctrl + N', () => studio.openWindow())
          for (const item of [...(inventory?.items || []), inventory?.previous].filter(Boolean)) {
            add('stack', item.name, `情境 · ${item.windows.length} 個視窗`, () =>
              this.confirm('restoreScene', item, inventory),
            )
          }
        }
        add('bolt', '閃電下單', '獨立下單小窗', () => this.flash(), 'flash 價格梯')
        add(
          'bolt',
          '閃電確認總開關',
          '套用至所有小窗',
          () => {
            dialog('閃電下單 · 確認總開關', '<section id="globalSettings" class="flashPolicy"></section>')
            this.confirmation.mount($('globalSettings'))
          },
          '免確認 逐筆確認',
        )
        add('replay', '盤中時光機', 'Steamer 訊號回放', () => studio.replay.list(), 'replay 重播')
        add('grid', '開啟面板庫', '預覽與加入', () => library.open())
        add('star', '我的面板', '自訂面板', () => library.open('mine'), 'AI')
        add(
          'chart',
          (studio.sparksOn ? '隱藏' : '顯示') + '自選股迷你走勢',
          '本窗',
          () => studio.toggleSparks(),
          '分線',
        )
        add('list', '管理自選股', '本窗', () => ctx.search(true))
        add('edit', 'AI 提案', '檢視變更', () => studio.review(), 'Agent')
        for (const [key, name] of Object.entries(studio.catalog.views))
          add('window', name, '切換頁籤', () => ctx.view(key), key)
        for (const p of [...library.privateList(), ...library.native]) {
          const custom = p.kind === 'custom'
          const key = custom ? p.panelId + '-' + p.version : p.kind
          add(
            custom ? 'star' : 'grid',
            p.name,
            custom ? '我的面板 · v' + p.version : '面板 · ' + p.group,
            () => library.open(custom ? 'mine' : 'builtin', key),
            p.kind,
          )
        }
        if (!query) state.watch.forEach(stock)
      }
      html(
        'commandRows',
        results
          .map(
            (r, i) =>
              `<button tabindex="-1" data-run="${i}" id="cmd${i}" role="option" aria-selected="false">${icon(r.image)}<span>${escape(r.label)}</span><small>${escape(r.tag)}</small></button>`,
          )
          .join('') || '<p class="empty">找不到符合的指令或商品</p>',
      )
      highlight(
        previous
          ? Math.max(
              0,
              results.findIndex((r) => r.label === previous),
            )
          : 0,
        !keep,
      )
    }
    listen('commandRows', 'run', (i) => run(Number(i)))
    listen('commandTargets', 'dest', (g) => {
      target = g
      input.value = input.value.replace(/^\s*[abc](?:\s+|(?=\d))/i, '')
      input.focus()
      draw()
    })
    input.oninput = () => draw()
    input.onkeydown = (e) => {
      if (e.isComposing || !['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) return
      e.preventDefault()
      if (e.key === 'Enter') run(index)
      else highlight(index + (e.key === 'ArrowDown' ? 1 : -1))
    }
    draw()
    input.focus()
    if (desktop)
      this.request({ op: 'scenes' })
        .then((result) => {
          if (input.isConnected && $('modal').open) {
            inventory = result
            draw(true)
          }
        })
        .catch(() => {})
  }
  async scenes() {
    dialog('看盤情境', '<p id="sceneLoading">正在讀取視窗與情境…</p>', true)
    const el = $('sceneLoading')
    try {
      const data = await this.request({ op: 'scenes' })
      if (el.isConnected && $('modal').open) this.list(data)
    } catch (e) {
      if (el.isConnected) el.textContent = e.message
    }
  }
  list(data) {
    const { items, active, previous, limit } = data
    const full = items.length >= limit
    const card = (item, i) => `<article class="sceneItem">
      <div><strong>${escape(item.name)}</strong><small>${item.windows.length} 個視窗</small><div class="groupLegend">${legend(item.groups)}</div></div>
      <button class="sceneGo" data-restore="${i}">${i < 0 ? '切回上一組' : '還原'}${icon('swap')}</button>
      ${i < 0 ? '' : `<button data-replace="${i}" title="以目前所有視窗更新">更新</button><button class="only-icon" data-delete="${i}" aria-label="刪除${escape(item.name)}" title="刪除">${icon('trash')}</button>`}
    </article>`
    dialog(
      '看盤情境',
      `<section id="sceneList">
      <div class="sceneHead"><b>目前共 <strong id="sceneCount">${active.length}</strong> 個視窗</b>
        <button id="refreshScenes" class="only-icon" title="重新整理" aria-label="重新整理情境">${icon('reset')}</button></div>
      <p>儲存工作台的位置、尺寸、頁籤、面板、自選股與連動群組。閃電下單小窗${data.flashCount ? '（' + data.flashCount + ' 個）' : ''}不存入情境，切換時會保留。</p>
      <form id="sceneForm"><input id="sceneName" maxlength="28" required autocomplete="off" aria-label="情境名稱" placeholder="例如 開盤掃描、雙股比對" ${full ? 'disabled' : ''}><button class="applyLayout" id="saveScene" ${full ? 'disabled' : ''}>${icon('plus')}儲存情境</button></form>
      <div id="sceneError" role="alert"></div>
      ${previous ? `<div class="previousScene">${card(previous, -1)}</div>` : ''}
      <div class="sectionLabel">我的情境　${items.length} / ${limit}${full ? '　已滿，可更新或刪除現有情境' : ''}</div>
      ${items.map(card).join('') || '<div class="empty">輸入名稱，儲存第一組看盤畫面。</div>'}
      </section>`,
      true,
    )
    click('refreshScenes', () => this.scenes())
    $('sceneForm').onsubmit = (e) => {
      e.preventDefault()
      this.execute({ op: 'saveScene', name: $('sceneName').value, stamp: data.stamp })
    }
    listen('sceneList', 'restore', (i) =>
      this.confirm('restoreScene', i === '-1' ? previous : items[i], data),
    )
    listen('sceneList', 'replace', (i) => this.confirm('replaceScene', items[i], data))
    listen('sceneList', 'delete', (i) => this.confirm('deleteScene', items[i], data))
  }
  confirm(op, item, data) {
    const { windows, groups, closing } = item
    const add = windows.filter((w) => w.opening).length
    const what = { restoreScene: '還原', replaceScene: '更新', deleteScene: '刪除' }[op]
    const restore = op === 'restoreScene'
    const explain = restore
      ? `將套用到 ${windows.length} 個視窗，新增 ${add} 個、關閉 ${closing.length} 個。${closing.length ? '將關閉視窗 ' + closing.join('、') + '。' : ''}`
      : op === 'replaceScene'
        ? `用目前 ${data.active.length} 個視窗覆蓋已儲存的 ${windows.length} 個視窗配置。`
        : '只刪除這組情境，已開啟的視窗會保留。'
    const row = (w) => {
      const p = w.placement
      const display = p.display.match(/DISPLAY(\d+)$/i)?.[1]
      const view = this.studio.catalog.views[w.view]
      return `<div class="sceneWindow"><b>視窗 ${w.slot}<small>${w.opening ? '新增' : '沿用'}</small></b><span>${view} · ${escape(w.symbol)}
        <small>${w.panels} 個面板 · 自選 ${w.watch} 檔</small></span>
        <span>${display ? '螢幕 ' + display : '原螢幕'}<small>${p.maximized ? '最大化' : p.width + ' × ' + p.height}</small></span></div>`
    }
    dialog(
      what + '看盤情境',
      `<section id="sceneCheck">
      <h3>${escape(item.name)}</h3><p class="impact">${explain}</p>
      ${
        restore
          ? `<div class="groupLegend">${legend(groups)}</div>${windows.map(row).join('')}
      <p>若找不到原螢幕，會移回主螢幕。可在情境中切回上一組。切換不會重設帳本、Steamer 或變更委託。未送出的輸入不會儲存。</p>`
          : ''
      }
      <div id="sceneError" role="alert"></div>
      <div class="actions"><button id="sceneBack" class="secondary">取消</button>
        <button id="applyScene" class="${op === 'deleteScene' ? 'secondary danger' : 'applyLayout'}">確認${what}</button></div>
    </section>`,
      true,
    )
    click('sceneBack', () => this.scenes())
    click('applyScene', () => this.execute({ op, stamp: data.stamp, id: item.id }))
    $('sceneBack').focus()
  }
  async execute(obj) {
    if (this.busy) return
    this.busy = true
    const feedback = $('sceneError'),
      submit = $('applyScene') || $('saveScene')
    submit.disabled = true
    feedback.textContent = '正在處理…'
    try {
      const result = await this.request(obj)
      if (obj.op === 'restoreScene') {
        if (feedback.isConnected) $('modal').close()
        toast(`已還原「${result.name}」· ${result.windows} 個視窗`)
      } else {
        if (feedback.isConnected && $('modal').open) await this.scenes()
        toast((obj.op === 'deleteScene' ? '已刪除' : '已儲存') + '「' + result.name + '」')
      }
    } catch (e) {
      if (feedback.isConnected && $('modal').open) {
        feedback.textContent = e.message
        submit.disabled = false
      } else toast(e.message, true)
    } finally {
      this.busy = false
    }
  }
}
