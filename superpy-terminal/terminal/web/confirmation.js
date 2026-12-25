// Shared by the workspace picker, command palette and compact ticket.
// Policy lives only in the engine. Changing a palette cannot grant trading authority.
import { escape, icon } from './ui.js'

export class GlobalConfirmation {
  constructor(send, config, applied = () => {}) {
    this.send = send
    this.config = config
    this.applied = applied
    this.policy = null
  }
  receive(next) {
    if (!next || this.policy?.revision >= next.revision) return
    this.policy = next
    this.applied(next)
    if (this.root?.isConnected) {
      if (this.asking && !this.busy) this.message = '其他視窗已變更總開關，請重新選擇。'
      this.dismiss()
    }
  }
  mount(root) {
    this.root = root
    this.message = ''
    this.asking = false
    const live = this.config.execution === 'broker'
    root.innerHTML = `<div class="globalHeader"><b>確認總開關</b><span id="globalState"></span></div>
      <div class="modeSwitch" role="group" aria-label="所有閃電下單窗的逐筆確認">
        <button id="allConfirm" type="button">全部逐筆確認</button>
        <button id="allDirect" type="button" aria-haspopup="dialog">全部免確認</button>
      </div>
      <div class="modeHint">套用至已開及新開的閃電窗，覆蓋個別設定。重啟後恢復逐筆確認。</div>
      <div id="globalMessage" role="status"></div>
      <dialog id="allReview" aria-labelledby="allTitle" aria-describedby="allHint">
        <div class="reviewScope">${icon('bolt')} ${live ? '券商實單 · ' + escape(this.config.account) : '本機模擬'} </div>
        <h2 id="allTitle">關閉所有閃電窗的逐筆確認？</h2>
        <p id="allHint">${live ? '以下操作會直接送到券商，可能立即成交。' : '以下操作會直接執行本機模擬。'}</p>
        <div class="affected"><b>左鍵</b>限價下單或改價<b>右鍵</b>依張數刪減同格，從最新掛單開始<b>市價</b>直接買進或賣出<b>明細</b>刪除該筆全部餘量</div>
        <p>適用現股、先賣、融資、融券。包含目前及之後新開的閃電窗，會覆蓋個別設定。交易台的下單和批次刪單仍須確認。</p>
        <div class="modeSwitch">
          <button type="button" id="backAll" autofocus>取消</button>
          <button type="button" id="applyAll">${live ? '啟用實單直送' : '關閉逐筆確認'}</button>
        </div>
      </dialog>`
    this.get = (id) => this.root.querySelector('#' + id)
    this.get('allConfirm').onclick = () => this.set(true)
    this.get('allDirect').onclick = () => {
      if (this.busy || this.asking || !this.policy) return
      this.asking = true
      this.message = ''
      this.paint()
      this.get('allReview').showModal()
      this.get('backAll').focus()
    }
    this.get('allReview').oncancel = (event) => {
      event.preventDefault()
      if (!this.busy) this.dismiss()
    }
    this.get('backAll').onclick = () => this.dismiss()
    this.get('applyAll').onclick = () => this.set(false)
    this.paint()
  }
  dismiss() {
    const review = this.get('allReview')
    this.asking = false
    this.paint()
    if (review.open) review.close()
  }
  paint() {
    if (!this.root?.isConnected) return
    const p = this.policy
    this.get('globalState').textContent = p ? (p.confirm ? '預設逐筆確認' : '預設免確認') : '正在同步'
    this.get('globalState').classList.toggle('directText', !!p && !p.confirm)
    for (const [id, choice] of [['allConfirm', true], ['allDirect', false]]) {
      const btn = this.get(id)
      btn.setAttribute('aria-pressed', String(p?.confirm === choice))
      btn.disabled = !!this.busy || !p || this.asking
    }
    this.get('applyAll').disabled = this.get('backAll').disabled = !!this.busy
    this.get('globalMessage').textContent = this.message
    this.root.closest('#flashPicker')?.querySelector('#launchFlash')
      ?.toggleAttribute('inert', !!(this.busy || this.asking))
  }
  async set(confirm) {
    if (this.busy || !this.policy || (!confirm && (!this.asking || !this.get('allReview').open))) return
    this.busy = true
    this.paint()
    try {
      const result = await this.send({ op: 'all', confirm, revision: this.policy.revision })
      this.receive(result)
      this.message = result.revision === this.policy.revision ? '已套用至所有閃電窗' : '其他視窗已更新設定'
    } catch (e) {
      this.message = e.message
    } finally {
      this.busy = false
      if (this.root?.isConnected) this.dismiss()
    }
  }
}
