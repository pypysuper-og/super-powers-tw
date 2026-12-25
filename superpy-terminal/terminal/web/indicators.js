import { $, click, dialog, escape, icon, toast, txt } from './ui.js'
import { compile } from './custom.js'
import { postLocal } from './library.js'

const shades = { blue: '藍', gold: '金', violet: '紫', teal: '青', red: '紅', green: '綠' }
const buttons = { bb: '布林通道', sma: 'SMA', ema: 'EMA', rsi: 'RSI', macd: 'MACD', range: '價差比', deviation: '價差動能' }
const group = { overlay: '主圖疊加', pane: '下方副圖' }
const keyOf = index => 'panel:' + (index + 1)
const copy = items => items.map(row => ({ ...row }))

function option(row, info, catalog) {
  return row.kind === 'original' ? info.originals[row.id] : catalog.kinds[row.kind]
}

export function chartTitle(studio, index) {
  const p = studio.current.panels[index]
  // User titles identify library versions. Built-in titles describe the visible studies.
  if (!p.indicators || p.kind === 'custom') return studio.library.name(p)
  const shown = new Map()
  for (const row of p.indicators) {
    if (!row.visible) continue
    if (!buttons[row.kind]) return studio.library.name(p)
    shown.set(row.kind, (shown.get(row.kind) || 0) + 1)
  }
  return [...shown].map(([kind, n]) => buttons[kind] + (n > 1 ? ' ×' + n : '')).join(' · ') || '分 K 圖'
}

function describe(row, info, catalog) {
  const def = option(row, info, catalog)
  const values = Object.keys(def.fields || {}).map(k => row[k]).join(', ')
  return def.label + (values ? ' (' + values + ')' : '') + (row.visible ? '' : ' · 已隱藏')
}

// Only enter this summary when the server tied this proposal to one chart.
export function indicatorReview(studio) {
  const change = studio.indicatorChange, plan = studio.pending
  if (!plan || change?.id !== plan.id || change.status !== 'pending') return ''
  const target = change.target, before = studio.indicatorTargets[target], after = plan.indicatorTargets[target]
  const catalog = studio.catalog.indicators
  const index = target === 'desk' ? -1 : Number(target.split(':')[1]) - 1
  const where = index < 0 ? '交易台' : '面板 ' + (index + 1) + ' · ' + chartTitle(studio, index)
  const label = (row, info) => escape(describe(row, info, catalog)) + (row.color ? ' · ' + shades[row.color] : '')
  const keys = [...new Set([...before.items, ...after.items].map(r => r.id))]
  const rows = keys.map(key => {
    const a = before.items.find(r => r.id === key), b = after.items.find(r => r.id === key)
    const moved = a && b && before.items.filter(r => after.items.some(n => n.id === r.id)).indexOf(a) !==
      after.items.filter(r => before.items.some(n => n.id === r.id)).indexOf(b)
    if (!moved && JSON.stringify(a) === JSON.stringify(b)) return ''
    const title = !a ? '新增' : !b ? '移除' : a.visible !== b.visible ? (b.visible ? '顯示' : '隱藏') :
      moved ? '排序' : '調整'
    return `<tr><td>${title}</td><td>${a ? label(a, before) : '—'}</td><td>${b ? label(b, after) : '—'}</td></tr>`
  }).join('')
  const order = after.items.filter(r => r.visible).map(r => label(r, after)).join('、')
  const height = index < 0 ? '' : ' · 高度 ' + plan.after.panels[index].height + ' 列'
  return `<div class="indicatorReview"><h3>圖表指標 · ${escape(where)}</h3>
    <p>${change.symbol}　${change.interval} 分 K${height} · 套用後顯示在${studio.catalog.views[plan.after.view]}</p>
    <table><thead><tr><th>操作</th><th>目前設定</th><th>套用後</th></tr></thead><tbody>${rows}</tbody></table>
    <p>套用後可見　${order || '只看 K 線與成交量'}</p></div>`
}

export function chartPlan(plan, info, revision) {
  if (!info?.recipe) return plan
  const def = plan?.def || { source: 'symbol', blocks: [{ type: 'chart' }] }
  return compile({ ...def, blocks: def.blocks.map(b => b.type === 'chart' ? { ...info.recipe, renderRevision: revision } : b) })
}

function button(op, label, path, disabled = false) {
  return `<button type="button" class="only-icon" data-action="${op}" aria-label="${label}"
    title="${label}" ${disabled ? 'disabled' : ''}>${icon(path)}</button>`
}

function editorRow(row, index, rows, info, catalog) {
  const def = option(row, info, catalog)
  const title = escape(def.label)
  const ordinal = rows.slice(0, index + 1).filter(other => other.kind === row.kind).length
  const which = title + ' 第 ' + ordinal + ' 組'
  const controls = Object.entries(def.fields || {}).map(([key, field]) =>
    `<label>${field.label}<input type="number" required data-field="${key}" aria-label="${which} ${field.label}"
      min="${field.min}" max="${field.max}" step="${field.step}" value="${row[key] ?? ''}"></label>`).join('')
  const chooser = row.color ? `<label class="inkPicker" data-color="${row.color}">線色<select data-field="color"
    aria-label="${which} 線色">${catalog.colors.map(c =>
      `<option value="${c}" ${row.color === c ? 'selected' : ''}>${shades[c]}</option>`).join('')}</select></label>` : ''
  return `<div class="studyRow" data-id="${row.id}" data-kind="${row.kind}" data-hidden="${!row.visible}">
    <div class="studyName" data-color="${row.color || ''}"><b>${title}</b><small>第 ${ordinal} 組${row.visible ? '' : ' · 已隱藏'}</small></div>
    <div class="studyFields">${controls || '<small>自訂公式保留原計算，請從面板庫修改公式。</small>'}${chooser}</div>
    <div class="studyActions">
      <button type="button" data-action="toggle" aria-label="${row.visible ? '隱藏' : '顯示'}${which}">${row.visible ? '隱藏' : '顯示'}</button>
      ${button('up', '往上移' + which, 'arrowUp', index === 0)}${button('down', '往下移' + which, 'arrowDown', index === rows.length-1)}
      ${button('remove', '移除' + which, 'trash')}
    </div></div>`
}

export function openIndicators(studio, target = 'desk') {
  if (studio.saving) {
    const current = studio.current.panels
    studio.queue.then(ok => {
      if (ok && !$('modal').open && (target === 'desk' || JSON.stringify(current) === JSON.stringify(studio.current.panels)))
        openIndicators(studio, target)
    })
    return
  }
  const info = studio.indicatorTargets[target]
  if (!info) return
  const revision = studio.rev, catalog = studio.catalog.indicators
  const symbol = info.symbol || (info.group ? studio.links?.groups[info.group] : studio.current.symbol)
  const index = target === 'desk' ? -1 : Number(target.split(':')[1]) - 1
  const subject = index < 0 ? '交易台' : '面板 ' + (index + 1) + ' · ' + chartTitle(studio, index)
  let draft = copy(info.items), reset = false
  const section = slot => draft.filter(row => option(row, info, catalog).slot === slot)
  const limit = slot => slot === 'pane' ? catalog.maxPanes : catalog.maxOverlays

  dialog('技術指標', `<form id="indicatorManager">
    <div class="studyContext"><strong>${escape(subject)}</strong><span>${escape(symbol || '連動商品')}　${info.interval} 分 K</span></div>
    <div id="indicatorGroups"></div>
    <p class="studyHelp">同一指標可加入多組。成交量固定保留，副圖最多 2 格。依有效 K 棒計算，包含尚未收線的 K 棒。</p>
    <div id="studyError" role="alert"></div>
    <div class="panelButtons">
      <button type="button" id="resetStudies">還原預設</button><button type="button" id="clearStudies">清除全部</button>
      <span class="grow"></span><button type="button" id="cancelStudies">取消</button>
      <button type="submit" id="applyStudies" class="applyLayout">套用至本圖</button>
    </div></form>`, true)
  const form = $('indicatorManager'), groups = $('indicatorGroups')
  const render = () => {
    txt('studyError', '')
    groups.innerHTML = Object.entries(group).map(([slot, title]) => {
      const rows = section(slot)
      const full = rows.length >= limit(slot)
      const choices = Object.entries(catalog.kinds).filter(([, def]) => def.slot === slot)
        .map(([kind, def]) => `<button type="button" data-add="${kind}" aria-label="加入${def.label}"
          title="加入${def.label}" ${full ? 'disabled' : ''}>${icon('plus')}${buttons[kind]}</button>`).join('')
      return `<section class="studyGroup" data-slot="${slot}">
        <div class="studyHeading"><h3>${title} <small>${rows.length} / ${limit(slot)}</small></h3>
        <div class="studyChoices">${choices}</div></div>
        ${rows.map((r, i) => editorRow(r, i, rows, info, catalog)).join('') ||
          `<div class="noStudies">${slot === 'overlay' ? '目前只顯示 K 線' : '目前只有成交量'}，可從上方加入指標。</div>`}
        ${full ? '<div class="studyFull">已達上限，請先移除一組再加入。</div>' : ''}
      </section>`
    }).join('')
  }
  const find = el => draft.find(r => r.id === el.closest('[data-id]')?.dataset.id)
  groups.oninput = ({ target: field }) => {
    const key = field.dataset.field, row = find(field)
    if (!row || !key) return
    reset = false
    row[key] = field.type === 'number' ? (field.value === '' ? null : field.valueAsNumber) : field.value
    if (key === 'color') {
      field.closest('[data-id]').querySelector('.studyName').dataset.color = field.value
      field.closest('label').dataset.color = field.value
    }
    txt('studyError', '')
  }
  groups.onclick = e => {
    const btn = e.target.closest('button')
    if (!btn || btn.disabled) return
    const kind = btn.dataset.add, op = btn.dataset.action
    reset = false
    let focus
    if (kind) {
      const spec = catalog.kinds[kind], rows = section(spec.slot)
      if (rows.length >= limit(spec.slot)) return
      const colors = [spec.color, ...catalog.colors]
      const color = colors.find(c => !rows.some(r => r.color === c)) || spec.color
      let n = 1
      while (draft.some(r => r.id === kind + n)) n++
      const id = kind + n
      draft.push({ id, kind, visible: true, color,
        ...Object.fromEntries(Object.entries(spec.fields).map(([key, field]) => [key, field.default])) })
      focus = `[data-id="${id}"] input`
    } else {
      const row = find(btn), rows = section(option(row, info, catalog).slot)
      if (op === 'remove') draft.splice(draft.indexOf(row), 1)
      if (op === 'toggle') row.visible = !row.visible
      if (op === 'up' || op === 'down') {
        const to = rows[rows.indexOf(row) + (op === 'up' ? -1 : 1)]
        if (!to) return
        const a = draft.indexOf(row), b = draft.indexOf(to)
        draft[a] = to
        draft[b] = row
      }
      if (op !== 'remove') focus = `[data-id="${row.id}"] [data-action="${op}"]`
    }
    render()
    if (focus) groups.querySelector(focus)?.focus()
  }
  click('resetStudies', () => { reset = true; draft = copy(info.defaults); render() })
  click('clearStudies', () => { reset = false; draft = []; render() })
  click('cancelStudies', () => $('modal').close())
  form.onsubmit = async event => {
    event.preventDefault()
    if (form.dataset.saving) return
    for (const row of draft) {
      const error = row.kind === 'rsi' && row.low >= row.high ? 'RSI 下界必須低於上界' :
        row.kind === 'macd' && row.fast >= row.slow ? 'MACD 快線期數必須小於慢線' : ''
      if (error) {
        txt('studyError', error)
        groups.querySelector(`[data-id="${row.id}"] input`)?.focus()
        return
      }
    }
    if (revision !== studio.rev) {
      txt('studyError', '版面已變更，請重新開啟這張圖的設定。')
      return
    }
    if (!reset && JSON.stringify(info.items) === JSON.stringify(draft) && (target !== 'desk' || studio.current.deskInterval !== 0)) {
      $('modal').close()
      return
    }
    form.dataset.saving = '1'
    $('applyStudies').disabled = true
    const changes = reset ? { chart: target, reset: true } : { chart: target, items: draft }
    const ok = await studio.write({ op: 'edit', revision, changes })
    if (!form.isConnected) return
    if (ok) {
      $('modal').close()
      toast('已套用指標')
    } else {
      delete form.dataset.saving
      $('applyStudies').disabled = false
    }
  }
  render()
}

export function bindIndicators(studio) {
  const open = (e, target) => {
    if (!studio.indicatorTargets[target] || $('modal').open) return
    e.preventDefault()
    openIndicators(studio, target)
  }
  $('chart').addEventListener('contextmenu', e => open(e, 'desk'))
  $('board').addEventListener('contextmenu', e => {
    const tile = e.target.closest('.tile')
    if (tile && e.target.closest('[data-block=chart], [data-kind=candles] .tileBody'))
      open(e, keyOf(Number(tile.dataset.index)))
  })
  click('indicators', () => openIndicators(studio))
  click('averages', () => {
    const info = studio.indicatorTargets.desk, items = copy(info.items)
    const isMA = item => item.kind === 'sma'
    const list = items.filter(isMA)
    if (list.length) {
      const show = !list.some(item => item.visible)
      for (const row of list) row.visible = show
    } else {
      if (items.filter(r => option(r, info, studio.catalog.indicators).slot === 'overlay').length + 2 >
          studio.catalog.indicators.maxOverlays) return openIndicators(studio)
      for (const row of info.defaults) {
        let id = row.id
        while (items.some(i => i.id === id)) id += 'a'
        items.push({ ...row, id })
      }
    }
    studio.write({ op: 'edit', revision: studio.rev, changes: { chart: 'desk', items } })
  })
}

// A stored layout alone does not prove the workbench drew it. Report only after the
// targeted canvas has rendered this symbol, interval and configuration.
export function reportIndicators(studio) {
  const item = studio.indicatorChange
  if (!item || item.status !== 'applied' || studio.reportingIndicators || document.hidden ||
      studio.rev !== item.revision || studio.state.view !== studio.current.view) return
  const desk = item.target === 'desk'
  const tile = desk ? null : $('board').children[Number(item.target.split(':')[1]) - 1]
  const canvas = desk ? $('chart') : tile?.querySelector('[data-block=chart] canvas')
  if (!canvas || !canvas.clientWidth || !canvas.clientHeight || canvas.dataset.drawnSymbol !== item.symbol ||
      Number(canvas.dataset.drawnInterval) !== item.interval || canvas.dataset.drawnRevision !== String(item.revision)) return
  const chartReady = canvas.dataset.studyReady !== 'false'
  if (studio.lastIndicator?.id === item.id && studio.lastIndicator.chartReady === chartReady) return
  studio.reportingIndicators = true
  requestAnimationFrame(async () => {
    try {
      if (!canvas.isConnected || document.hidden || studio.rev !== item.revision ||
          canvas.dataset.drawnSymbol !== item.symbol || !canvas.clientWidth) return
      if (tile && studio.lastIndicator?.id !== item.id) tile.scrollIntoView({ block: 'nearest' })
      await postLocal(studio.state, 'agent', { op: 'displayIndicators', id: item.id, target: item.target,
        revision: item.revision, symbol: item.symbol, interval: item.interval, chartReady })
      studio.lastIndicator = { id: item.id, chartReady }
    } catch {
      // A later poll checks visibility and the pending display again.
    } finally { studio.reportingIndicators = false }
  })
}
