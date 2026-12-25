import { $, escape, icon, toast } from './ui.js'

// Old profiles keep their single list until the first group edit.
function groupsOf(state) {
  return state.watchGroups || { active: 0, items: [{ name: '自選股', watchlist: state.watchlist }] }
}

export function showWatchName(state) {
  const { items, active } = groupsOf(state)
  for (const button of document.querySelectorAll('[data-watch-switch]')) {
    const name = items[active].name
    button.querySelector('b').textContent = name
    button.title = '切換自選股群組 · ' + name
    button.setAttribute('aria-label', button.title)
  }
}

export function bindWatchGroups(studio) {
  const menu = $('watchMenu')
  let anchor, groups, revision, saving = false

  function position() {
    const r = anchor.getBoundingClientRect()
    menu.style.left = Math.max(6, Math.min(r.left, innerWidth - menu.offsetWidth - 6)) + 'px'
    const top = r.bottom + 5
    menu.style.top = Math.max(6, Math.min(top, innerHeight - menu.offsetHeight - 6)) + 'px'
  }
  function hide() {
    if (menu.hidden) return
    menu.hidden = true
    anchor.setAttribute('aria-expanded', 'false')
  }
  function list() {
    const { active, items } = groups
    const count = new Set(items.flatMap(g => g.watchlist)).size
    const live = studio.state.config.source !== 'demo'
    const stats = studio.state.frame?.stats?.subscriptions
    menu.innerHTML = `
      <div class="watchMenuLabel"><strong>自選股群組</strong><small>${items.length} 組 · 共 ${count} 檔</small></div>
      <div class="watchChoices">${items.map((g, i) => `
        <button data-watch-index="${i}" aria-pressed="${i === active}">
          <span>${escape(g.name)}</span><small>${g.watchlist.length} 檔</small>
        </button>`).join('')}</div>
      <button class="newWatchGroup" data-watch-action="new">${icon('plus')}新增群組</button>
      <div class="watchActions">
        <button data-watch-action="rename">重新命名</button>
        <button data-watch-action="copy">複製</button>
        <button data-watch-action="remove" ${items.length === 1 ? 'disabled' : ''}>刪除</button>
      </div>
      <p>${live ? '所有組別同時訂閱，同一檔只訂一次。' : '各組自動儲存，重複商品共用行情。'}
      ${stats?.waiting ? `<strong class="gold">額度外尚有 ${stats.waiting} 檔等候。</strong>` : ''}</p>`
    position()
    const chosen = menu.querySelector('[aria-pressed=true]')
    chosen.focus({ preventScroll: true })
    chosen.scrollIntoView({ block: 'nearest' })
  }
  async function save(next) {
    if (saving) return
    if (revision !== studio.rev || studio.saving) {
      hide()
      return toast('自選股已更新，請重新選擇群組', true)
    }
    saving = true
    menu.setAttribute('aria-busy', 'true')
    try {
      if (await studio.save({ watchGroups: next })) {
        hide()
        $('watchRows').scrollTop = 0
        anchor.focus({ preventScroll: true })
      } else hide()
    } finally {
      saving = false
      menu.removeAttribute('aria-busy')
    }
  }
  function edit(action) {
    const { items, active } = groups
    const current = items[active]
    const remove = action === 'remove'
    const title = { new: '新增群組', copy: '複製群組', rename: '重新命名', remove: '刪除群組' }[action]
    menu.innerHTML = `<form>
      <label for="watchGroupName">${title}</label>
      ${remove ? `<p>刪除「${escape(current.name)}」及其中 ${current.watchlist.length} 檔自選股？其他群組不受影響。</p>` :
        '<input id="watchGroupName" required maxlength="24" autocomplete="off" placeholder="例如 高股息 ETF">' }
      <small id="watchGroupError" class="up" role="alert"></small>
      <div class="watchActions"><button type="button" data-watch-action="cancel">取消</button>
      <button class="${remove ? 'up' : 'accent'}" type="submit">${remove ? '確定刪除' : '儲存'}</button></div></form>`
    const input = $('watchGroupName')
    if (input) {
      input.value = action === 'rename' ? current.name : action === 'copy' ? (current.name.slice(0, 21) + ' 副本') : ''
      input.focus()
      input.select()
    } else menu.querySelector('[type=button]').focus()
    position()
    menu.querySelector('form').onsubmit = e => {
      e.preventDefault()
      const next = items.slice()
      let index = active
      if (remove) {
        if (items.length < 2) return
        next.splice(active, 1)
        index = Math.min(active, next.length - 1)
      } else {
        const name = input.value.trim()
        if (!name || items.some((g, i) => (action !== 'rename' || i !== active) &&
            g.name.toLowerCase() === name.toLowerCase())) {
          $('watchGroupError').textContent = !name ? '請輸入組名' : '已有同名的自選股群組'
          position()
          return input.focus()
        }
        if (action === 'rename') next[index] = { ...current, name }
        else index = next.push({ name, watchlist: action === 'copy' ? [...current.watchlist] : [] }) - 1
      }
      save({ active: index, items: next })
    }
  }
  document.addEventListener('click', async e => {
    const button = e.target.closest('[data-watch-switch]')
    if (!button || saving) return
    if (!menu.hidden && button === anchor) return hide()
    if (studio.saving) await studio.queue
    hide()
    anchor = button
    revision = studio.rev
    groups = groupsOf(studio.current)
    menu.hidden = false
    anchor.setAttribute('aria-expanded', 'true')
    list()
  })
  menu.addEventListener('click', e => {
    const b = e.target.closest('button')
    if (!b || b.disabled || saving) return
    if (b.dataset.watchIndex != null) {
      const active = Number(b.dataset.watchIndex)
      return active === groups.active ? hide() : save({ ...groups, active })
    }
    const action = b.dataset.watchAction
    if (action === 'cancel') list()
    else if (action) edit(action)
  })
  const outside = e => {
    if (!menu.hidden && !menu.contains(e.target) && !e.target.closest('[data-watch-switch]')) hide()
  }
  document.addEventListener('pointerdown', outside, true)
  document.addEventListener('focusin', outside)
  window.addEventListener('resize', hide)
  menu.addEventListener('keydown', e => {
    e.stopPropagation()
    if (e.isComposing) return
    if (e.key === 'Escape') {
      e.preventDefault()
      hide()
      anchor.focus()
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const choices = [...menu.querySelectorAll('[data-watch-index]')]
      if (!choices.length) return
      e.preventDefault()
      const i = choices.indexOf(document.activeElement)
      choices[(i + choices.length + (e.key === 'ArrowUp' ? -1 : 1)) % choices.length].focus()
    }
  })
}
