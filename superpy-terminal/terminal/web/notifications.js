import { $, empty, escape, fmt, html, icon, pct, price, time, toast, txt, ymd } from './ui.js'
import { postLocal } from './library.js'

const emptyFolder = {
  inbox: '還沒有通知。條件成立時，訊號會出現在這裡。',
  unread: '目前沒有未讀通知。',
  archive: '已封存的通知會保留在這裡，隨時可以還原。',
  saved: '儲存並啟用一張卡後，即可在這裡再次套用。',
}

export class SignalInbox {
  constructor(state, ctx) {
    this.state = state
    this.ctx = ctx
    this.folder = 'inbox'
    this.page = this.generation = 0
    this.revision = -1
    this.last = null
    this.rows = []
    this.missed = 0
    txt('noticeSource', (state.config.source === 'demo' ? '合成行情' : 'SuperPy') + ' · 僅本機')
    $('folders').onclick = e => {
      const tag = e.target.closest('[data-folder]')
      if (tag) this.switch(tag.dataset.folder)
    }
    $('refreshNotices').onclick = () => this.refresh()
    $('prevNotices').onclick = () => this.switch(this.folder, this.page - 1)
    $('nextNotices').onclick = () => this.switch(this.folder, this.page + 1)
    $('dismissSignal').onclick = () => this.dismiss()
    $('openSignal').onclick = () => {
      const signal = this.latest
      this.dismiss()
      if (state.view !== 'cards') ctx.view('cards')
      this.switch('inbox')
      this.detail(signal)
      this.change('read', signal.noticeId, true)
    }
    $('traces').addEventListener('click', e => {
      const b = e.target.closest('button')
      if (!b || b.dataset.replay) return
      if ('editRule' in b.dataset) {
        const rule = this.rows[Number(b.dataset.editRule)]
        if (rule && this.folder === 'saved') ctx.edit(rule)
      } else if (b.dataset.notice) {
        if (b.dataset.notice === this.latest?.noticeId) this.dismiss()
        this.change('read', b.dataset.notice)
      } else if (b.dataset.move) this.change(b.dataset.move, b.dataset.key)
    })
    $('noticeDetail').onclick = e => {
      const b = e.target.closest('button')
      if (b?.dataset.move) this.change(b.dataset.move, b.dataset.key)
      else if (b) this.closeDetail()
    }
  }

  sync(p) {
    const latest = p.signals[0]
    if (latest && this.last !== null && this.last !== latest.noticeId) {
      const i = p.signals.findIndex(s => s.noticeId === this.last)
      this.show(latest, i < 0 ? p.signals.length : i)
    }
    this.last = latest?.noticeId || ''
    if (this.revision === p.noticeRevision && this.missed === p.noticeErrors) return
    this.revision = p.noticeRevision
    this.missed = p.noticeErrors
    if (this.revision == null) {
      html('traces', empty('本次未啟用本機通知匣。'))
      $('refreshNotices').disabled = true
      return
    }
    if (this.pendingRead) {
      const id = this.pendingRead
      this.pendingRead = null
      this.change('read', id)
    } else this.refresh()
  }

  show(item, count) {
    this.latest = item
    this.batch = $('signalPopup').hidden ? count : this.batch + count
    const name = escape(this.ctx.fullName(item.symbol))
    const more = this.batch > 1 ? ' · 共 ' + this.batch + ' 則' : ''
    html($('openSignal').querySelector('span'),
      `<small>Steamer　訊號已觸發${more}</small><strong>${name}　${this.ctx.cardNames[item.card]}</strong>` +
      `<small class="num">${time(item.second)}　成交 ${price(item.price)} 元　查看通知 ›</small>`)
    $('signalPopup').hidden = false
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      if (!$('signalPopup').matches(':hover, :focus-within')) this.dismiss()
    }, 9500)
  }

  dismiss() {
    clearTimeout(this.timer)
    $('signalPopup').hidden = true
  }

  switch(folder, page = 0) {
    this.folder = folder
    this.page = page
    this.closeDetail()
    $('traces').scrollTop = 0
    for (const b of $('folders').children) b.setAttribute('aria-pressed', b.dataset.folder === folder)
    this.rows = []
    html('traces', empty('讀取中…'))
    this.refresh()
  }

  message(problem = '') {
    const reason = problem || (this.missed ? `有 ${this.missed} 則訊號未寫入通知匣，請檢查本機磁碟。` : '')
    txt('noticeError', reason)
    $('noticeError').hidden = !reason
  }

  async refresh() {
    const turn = ++this.generation
    const {folder, page} = this
    try {
      const result = await postLocal(this.state, 'notifications', { op: 'list', folder, page })
      if (turn !== this.generation) return
      const {rows, counts} = result
      this.page = result.page
      this.rows = rows
      this.message()
      txt('noticeBadge', counts.unread > 99 ? '99+' : counts.unread)
      $('noticeBadge').title = counts.unread + ' 則未讀訊號'
      $('noticeBadge').hidden = !counts.unread
      for (const b of $('folders').children) b.querySelector('b').textContent = counts[b.dataset.folder]
      const markup = rows.map((s, i) => folder === 'saved' ? this.saved(s, i) : this.notice(s)).join('')
      const focus = document.activeElement?.dataset.notice
      html('traces', markup || empty(emptyFolder[folder]))
      if (focus) $('traces').querySelector('[data-notice="' + CSS.escape(focus) + '"]')?.focus({preventScroll:true})
      $('noticePager').hidden = !result.page && !result.hasMore
      $('prevNotices').disabled = !result.page
      $('nextNotices').disabled = !result.hasMore
      txt('noticePage', `第 ${result.page + 1} 頁`)
      txt('noticeNote', folder === 'saved' ? '只記住條件。套用後請核對商品和門檻，重新啟用才會開始監控。'
        : '點選通知查看當時的成交與條件。封存不會停止監控或刪除錄製片段。')
    } catch (e) {
      if (turn === this.generation) this.message(e.message)
    }
  }

  saved(s, i) {
    const stamp = new Date(s.savedAt).toLocaleString('zh-TW', { hour12: false, dateStyle: 'short', timeStyle: 'short' })
    return `<article class="savedRule"><span><strong>${escape(this.ctx.fullName(s.symbol))}</strong>　${this.ctx.cardNames[s.card]}
      <small>${this.ctx.cardCondition(s.card, s)} · ${stamp}</small></span>
      <button data-edit-rule="${i}">套用條件</button></article>`
  }

  moveButton(s) {
    const label = s.archived ? '還原' : '封存'
    return `<button class="moveSignal" data-move="${s.archived ? 'restore' : 'archive'}" data-key="${escape(s.noticeId)}"
      title="${label}這則通知">${label}</button>`
  }

  notice(s) {
    const replay = s.replayId ? `<button data-replay="${escape(s.replayId)}">回放</button>` : ''
    return `<article class="noticeRow${s.seen ? '' : ' new'}">
      <button class="noticeSummary" data-notice="${escape(s.noticeId)}">
        <i aria-label="${s.seen ? '已讀' : '未讀'}"></i>
        <span><strong>${escape(this.ctx.fullName(s.symbol))}</strong>　${this.ctx.cardNames[s.card]}
          <small>${this.ctx.cardCondition(s.card, s.config)}${s.replayId ? '' : s.replayId === null ? ' · 未存入回放' : ' · 未錄製'}</small></span>
        <span class="num">${time(s.second)}<small>${escape(ymd(s.day))}</small></span>
      </button>${replay}${this.moveButton(s)}</article>`
  }

  detail(s) {
    this.selected = s.noticeId
    const target = $('noticeDetail')
    const pair = (title, value) => `<div><dt>${title}</dt><dd class="num">${value}</dd></div>`
    const extra = s.peak ? pair('啟用後高點', price(s.peak) + ' 元') :
      s.card === 'TW-C03' ? pair('參考價', price(s.ref) + ' 元') : pair('第幾次觸發', s.occurrence)
    html(target, `<div class="noticeTitle">
      <strong>${escape(this.ctx.fullName(s.symbol))}　${this.ctx.cardNames[s.card]}</strong>
      <button class="only-icon" aria-label="關閉通知詳情" title="關閉通知詳情">${icon('x')}</button></div>
      <small>${escape(ymd(s.day))}　${time(s.second)}　${escape(s.card)} · #${s.id}</small>
      <p>觸發條件　<b>${this.ctx.cardCondition(s.card, s.config)}</b></p>
      <dl>${pair('成交價', price(s.price) + ' 元')}${pair('漲跌幅', pct(s))}${pair('當日累計量', fmt(s.total))}${extra}</dl>
      <div class="noticeTitle"><small>僅通知 · ${s.replayId ? '已要求錄製' : s.replayId === null ? '回放未存入' : '未錄製行情'}</small>
        ${this.moveButton(s)}</div>`)
    target.hidden = false
    target.focus({preventScroll:true})
    target.scrollIntoView({block:'nearest'})
  }

  closeDetail() {
    this.selected = this.pendingRead = null
    $('noticeDetail').hidden = true
  }

  async change(op, noticeId, justTriggered = false) {
    if (this.busy) return
    this.busy = true
    const folder = this.folder
    try {
      const item = await postLocal(this.state, 'notifications', {op, noticeId})
      if (op === 'read') {
        if (folder === this.folder) this.detail(item)
      } else {
        if (this.selected === noticeId) this.closeDetail()
        toast(op === 'archive' ? '已移至「已封存」' : '已還原至收件匣')
      }
      this.refresh()
    } catch (e) {
      // A click can precede the archive worker's first commit by a fraction of a second.
      if (justTriggered && this.selected === noticeId && !this.missed) {
        this.pendingRead = noticeId
        this.message('通知正在寫入，稍後將更新已讀狀態。')
      } else this.message(e.message)
    } finally { this.busy = false }
  }
}
