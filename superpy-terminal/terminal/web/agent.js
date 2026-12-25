import { $, click, dialog, escape, icon, toast } from './ui.js'
import { postLocal } from './library.js'
import { bindRecording } from './replay.js'

const tasks = {
  layout: {
    label: '整理版面',
    example: '把台積電和鴻海移到自選股最上方，保留其他股票。幫我把兩張分 K 圖並排，方便對照。',
    steps: '先讀 read_workspace。新增內建指標或熱力圖前，請讀 guidance.skill 與 guidance.reference 並按原需求查 check_data_requirements。用 preview_workspace 核對版面和 dataChecks，有缺口先告知並等我決定。符合需求才用 propose_workspace 送我預覽。',
  },
  panel: {
    label: '製作面板',
    example: '幫我做一張新三價線並在這個視窗打開，連動焦點股票，保留原有面板和自選順序。',
    steps: '查 list_panel_components，用 preview_panel 驗證 dataCheck。要新增並打開時，用 propose_panel_open 傳 profile、revision、definition、checkId。只入庫或編輯用 propose_panel。用 read_workspace 核對 panelOpen.id 和 displayed 的面板版本，只有 applied 仍待畫面確認。圖表與熱力圖須看 chartReady 為 true。逾時先核對，勿重送。',
  },
  indicators: {
    label: '調整指標',
    example: '在交易台這張 K 線保留原指標，再加兩組布林通道（20 期 2 倍、40 期 2.5 倍），下方加一格 RSI（14 期）。',
    steps: '讀 read_workspace.indicatorTargets 和 catalog.indicators，確認既有 K 線的 target、商品、週期與各組 id。新增計算或重新顯示前，先以該 target、週期及所需根數呼叫 check_data_requirements。只隱藏、移除或排序不需新資料。每次都用 preview_indicators 檢查 edits、dataCheck 及前後差異，非 ready 先說明。保持相同輸入，帶該預覽的 checkId 交給 propose_indicators。回讀 indicatorTargets 和 indicatorChange.displayed.chartReady 核對，未畫好不可說已顯示。',
  },
  alerts: {
    label: '監控提醒',
    example: '為本窗焦點股設定 Steamer 提醒。當日漲幅達 2% 時通知一次，列出商品和條件給我核對。',
    steps: '用 read_workspace 核對當前自選。先 preview_steamer_alerts，再 propose_steamer_alerts 並附 checkId。查 steamerProposal 的 saved、卡號、record 和 mcpRead，以及 steamerStatus 觸發次數。未提供授權時，由我在原視窗啟用並選擇是否錄製、允許 MCP 讀取。',
  },
  replay: {
    label: '解讀訊號',
    example: '找出最近一次 Steamer 訊號，說明是哪一筆成交觸發的，比較前後五檔，並把回放位置送回這個視窗。',
    steps: '只查已允許 MCP 讀取的片段。先核對來源和商品，若沒有相符的片段請直接告訴我。回放位置由我在工作台開啟。',
  },
}
const active = (el) => el?.isConnected && $('modal').open
const status = `<div class="mcpLine">
  <span id="mcpStatus" role="status">正在檢查本機 MCP…</span>
  <span id="agentActivity" role="status"></span>
  <button id="retryMcp" hidden>重試</button>
  <button id="revokePanel" hidden>撤銷一次授權</button></div>
  <div id="agentTarget"></div>`
const editHint = '可直接修改。複製時會附上連線資訊。'
function unavailable() {
  $('mcpStatus').dataset.state = 'failed'
  $('mcpStatus').textContent = 'MCP 未就緒'
  $('agentActivity').textContent = ''
  if ($('copyAgent')) $('copyAgent').disabled = true
  if ($('copyCommand')) $('copyCommand').disabled = true
  $('retryMcp').hidden = false
}

export class AgentPanel {
  constructor(studio) {
    this.studio = studio
  }
  ensure() {
    if (!this.starting) {
      const state = this.studio.state
      this.starting = postLocal(state, 'agent', { op: 'ensure' }).then((link) => {
        if (!link.ready || !link.command || link.profile !== state.config.profile)
          throw Error('無法確認本機 MCP 的工作區')
        return link
      }).finally(() => { this.starting = null })
    }
    return this.starting
  }
  activity(result) {
    const { connected, lastSeen, lastRead } = result.activity
    const stamp = (ms) => new Date(ms).toLocaleTimeString('zh-TW', { hour12: false })
    $('agentActivity').textContent = connected ? 'Agent 已連入'
      : lastSeen ? 'Agent 上次使用 ' + stamp(lastSeen) : '尚無 Agent 連入'
    $('agentActivity').title = lastRead ? '上次讀取工作區 ' + stamp(lastRead) : '尚未讀取工作區'
    $('revokePanel').hidden = !result.canRevoke
  }
  async refresh() {
    const el = $('mcpStatus')
    if (!active(el) || el.dataset.state !== 'ready' || this.checking) return
    this.checking = true
    try {
      const result = await postLocal(this.studio.state, 'agent', { op: 'status' })
      if (active(el)) this.activity(result)
    } catch {
      if (active(el)) unavailable()
    } finally {
      this.checking = false
    }
  }
  prompt(link, request, task, grant) {
    const shell = link.command.startsWith('& ') ? 'PowerShell' : 'shell'
    let permission = ''
    if (task === 'panel') {
      permission = grant
        ? `本次已授權在版本 ${link.revision} 建立並開啟一張顯示面板。只在 propose_panel_open 的 grant 欄位傳入 ${grant}。請用標準輸入傳送 JSON，勿將授權碼放入命令列、檔案或回覆。`
        : grant === null ? '按下「授權並複製」時才會附上一次授權。' : '沒有直接套用授權，請送我預覽。'
    } else if (task === 'indicators') {
      permission = grant
        ? `本次已授權在版本 ${link.revision} 調整一張既有 K 線的指標。只在 propose_indicators 的 grant 欄位傳入 ${grant}。請用標準輸入傳送 JSON，勿將授權碼放入命令列、檔案或回覆。`
        : grant === null ? '按下「授權並複製」時才會附上一次指標授權。' : '沒有直接調整授權，請送我預覽。'
    } else if (task === 'alerts') {
      permission = grant
        ? `本次已授權直接儲存並啟用一批純訊號提醒。只在 propose_steamer_alerts 帶 revision ${link.revision}，grant 欄位傳入 ${grant}。請用標準輸入傳送 JSON，勿將授權碼放入命令列、檔案或回覆。不錄製、不分享。`
        : grant === null ? '按下「授權並複製」時才會附上一次監控授權。' : '請送我預覽，等我在原視窗決定。'
    }
    return `${request.trim()}

請在這台電腦用 Super Powers 的 MCP，目標工作區為 ${link.profile}。請勿使用 fixture_only 示範連接器。用 ${shell} 執行這一行列出工具。
${link.command}
先用 read_workspace 核對 window.id ${link.window.id}、行情來源 ${link.source}、焦點 ${link.symbol} 和自選順序 ${link.watchlist.join('、') || '空白'}。不符時先停下核對。依本窗版本、能力和工具清單操作。
${['panel', 'alerts', 'indicators'].includes(task) ? '製作前先讀 guidance.skill 和 guidance.reference，核對 SuperPy（kgi-superpy-tw）能提供的資料。正式行情來源用 superpy-readonly，合成行情用 demo。' +
    (task === 'indicators' ? '' : '先依我的原需求呼叫 check_data_requirements 核對範圍、欄位、來源、週期及樣本。') +
    '非 ready 或工具缺失，請先說明限制及替代差異，等我同意，不得先做介面或改用其他資料。' : ''}${tasks[task].steps}${permission}不得下單。若功能缺少或連線失效，請說明保留版面、儲存快照與重啟中斷行情的影響，不要代我重啟。`
  }
  async copy(field, message) {
    try {
      await navigator.clipboard.writeText(field.value)
    } catch {
      if (!active(field)) return false
      // WebView2 or a browser policy may deny the async clipboard API.
      const details = field.closest('.agentFull')
      const expanded = details?.open
      const hidden = field.hidden
      const focus = document.activeElement
      if (details) details.open = true
      field.hidden = false
      field.focus()
      field.select()
      let copied = false
      try { copied = document.execCommand('copy') } catch {}
      if (!copied) {
        const hint = $('agentHint') || $('replayCopyHint')
        if (hint) hint.textContent = '已選取完整提示詞，請按 Ctrl+C 複製。'
        return false
      }
      if (details) details.open = expanded
      field.hidden = hidden
      focus?.focus({ preventScroll: true })
    }
    if (active(field)) toast(message)
    return true
  }
  open() {
    // A pending proposal still takes priority and remains reviewable if MCP is unavailable.
    this.studio.review()
    if (!$('mcpStatus')) {
      $('body').insertAdjacentHTML('afterbegin', status)
      this.prepare()
    }
  }
  prepare(onReady) {
    const indicator = $('mcpStatus'), retry = $('retryMcp')
    const revoke = $('revokePanel')
    revoke.onclick = async () => {
      revoke.disabled = true
      try {
        await postLocal(this.studio.state, 'agent', { op: 'revokePanel' })
        revoke.hidden = true
        toast('已撤銷未使用的授權')
      } catch (e) { toast(e.message, true) }
      finally { revoke.disabled = false }
    }
    const check = async () => {
      retry.hidden = true
      indicator.dataset.state = 'starting'
      indicator.textContent = '正在檢查本機 MCP…'
      try {
        const link = await this.ensure()
        if (!active(indicator)) return
        if (link.window?.contract !== 1 || link.source !== this.studio.state.config.source) {
          $('agentTarget').textContent = '無法核對本窗版本。請先儲存版面與行情快照，等方便中斷連線時再重啟工作台。'
          return unavailable()
        }
        indicator.dataset.state = 'ready'
        indicator.textContent = 'MCP 已就緒'
        this.activity(link)
        const target = $('agentTarget'), list = link.watchlist.join(' → ') || '空白'
        target.textContent = `視窗 ${link.window.slot} · ${link.window.id}　${$('sourceName').textContent} · ${link.source}　焦點 ${link.symbol}`
        if (link.watchlist.length > 5) {
          const detail = document.createElement('details'), summary = document.createElement('summary')
          summary.textContent = `自選 ${link.watchlist.length} 檔 · ${link.watchlist.slice(0, 3).join(' → ')} …`
          detail.append(summary, list)
          target.append(detail)
        } else target.append('　自選 ' + list)
        if ($('agentCommand')) $('agentCommand').value = link.command
        onReady?.(link)
      } catch {
        if (!active(indicator)) return
        unavailable()
      }
    }
    retry.onclick = check
    check()
  }
  form(panelOnly = false) {
    const choices = Object.entries(tasks)
      .filter(([key]) => key !== 'alerts' || this.studio.state.frame?.steamer.available)
      .map(([key, item]) => `<button type="button" data-task="${key}">${item.label}</button>`)
      .join('')
    return `<section class="agentForm">
      ${status}
      <p>把提示詞貼給同機的 Agent，讓它連接此視窗。若只看到示範資料，請改用下方的本窗指令。</p>
      ${panelOnly ? '' : `<div class="agentChoices" role="group" aria-label="選擇提問範例">${choices}</div>`}
      <textarea id="agentTask" aria-label="想請 AI 做的事" rows="4" maxlength="1600" placeholder="輸入想請 AI 做的事…"></textarea>
      <label id="grantOption" class="recordOption" hidden>
        <input id="grantOnce" type="checkbox" /><span id="grantText"></span>
      </label>
      <div class="panelButtons">
        <span class="grow" id="agentHint" role="status">${editHint}</span>
        <button id="copyAgent" class="applyLayout" disabled>複製提示詞</button>
      </div>
      <details class="agentFull"><summary>查看完整提示詞</summary>
        <textarea id="agentPrompt" readonly rows="7" aria-label="完整提示詞"></textarea>
        <div class="panelButtons"><input id="agentCommand" aria-label="本窗連線指令" readonly />
          <button id="copyCommand" disabled>複製本窗指令</button></div>
      </details>
    </section>`
  }
  bindForm(task = 'layout') {
    const field = $('agentPrompt'), input = $('agentTask'), copy = $('copyAgent')
    const grant = $('grantOnce'), command = $('agentCommand'), copyCommand = $('copyCommand')
    const choices = [...input.closest('.agentForm').querySelectorAll('[data-task]')]
    const drafts = this.drafts ??= {}
    let link
    const update = () => {
      const request = input.value.trim()
      copy.disabled = !link || !request
      copy.textContent = grant.checked ? '授權並複製' : '複製提示詞'
      $('agentHint').textContent = grant.checked ? '複製時產生一次授權，只交給信任的 Agent。' : editHint
      field.value = copy.disabled ? '' : this.prompt(link, request, task, grant.checked ? null : undefined)
    }
    const choose = (key) => {
      task = key
      grant.checked = false
      $('grantOption').hidden = !['panel', 'alerts', 'indicators'].includes(task) || !!input.closest('#panelAgent')
      $('grantText').textContent = task === 'alerts'
        ? '允許這次儲存並啟用一批自選股訊號（本窗 5 分鐘內有效，最多 32 張）。不錄製、不分享、不下單。'
        : task === 'indicators'
        ? '允許這次調整並顯示一張既有 K 線的指標（本窗 5 分鐘內有效，可復原）。不會新增面板、啟用監控或下單。'
        : '允許這次建立並開啟一張面板（本窗 5 分鐘內有效，可復原）。不含監控、錄製或交易。'
      for (const b of choices) b.setAttribute('aria-pressed', String(b.dataset.task === task))
      input.value = drafts[task] ?? tasks[task].example
      update()
    }
    for (const b of choices) b.onclick = () => choose(b.dataset.task)
    grant.onchange = update
    copyCommand.onclick = () => this.copy(command, '已複製本窗指令')
    input.oninput = () => {
      drafts[task] = input.value
      update()
    }
    choose(task)
    const ready = (result) => {
      link = result
      copyCommand.disabled = false
      update()
    }
    this.prepare(ready)
    copy.onclick = async () => {
      const requested = input.value, selected = task, once = ['alerts', 'panel', 'indicators'].includes(selected) && grant.checked
      copy.disabled = true
      try {
        const result = await this.ensure()
        if (!active(field) || input.value !== requested || task !== selected || once !== grant.checked) return
        link = result
        let permit
        if (once) {
          if (link.revision !== this.studio.rev || this.studio.saving ||
              (selected === 'panel' && (this.studio.editing || this.studio.library.full || this.studio.pending)) ||
              (selected === 'indicators' && (this.studio.editing || this.studio.pending || !link.window.indicatorEditing))) {
            toast('請先核對本窗版本，並完成待處理的編排。', true)
            return
          }
          if (selected === 'alerts' && (!link.window.directAlerts || this.studio.alertDraft)) {
            toast('本窗無法直接啟用，或已有待確認的監控提案。', true)
            return
          }
          try {
            permit = await postLocal(this.studio.state, 'agent', {
              op: { alerts: 'grantAlerts', panel: 'grantPanel', indicators: 'grantIndicators' }[selected], revision: link.revision,
            })
          } catch (e) { toast(e.message, true); return }
          if (!active(field) || input.value !== requested || task !== selected || !grant.checked) return
          $('revokePanel').hidden = false
        }
        field.value = this.prompt(link, requested, selected, permit?.grant)
        if (await this.copy(field, '已複製，請貼給你的 AI Agent')
            && active(field) && input.value === requested && task === selected) {
          copy.textContent = '已複製'
          $('agentHint').textContent = '貼給 AI 後，請保持這個工作台視窗開啟。'
          if (once) {
            field.value = ''
            $('modal').close()
          }
        }
      } catch {
        if (!active(field)) return
        link = null
        update()
        unavailable()
      } finally {
        copy.disabled = !link || !input.value.trim()
      }
    }
  }
  reviewAlerts(draft) {
    const { state, ctx } = this.studio
    const demo = state.config.source === 'demo'
    const rows = draft.cards.map(c => `<tr>
      <td class="text">${escape(c.symbol)}　${escape(ctx.name(c.symbol))}</td>
      <td class="text">${escape(c.card)}　${escape(ctx.cardNames[c.card])}</td>
      <td class="text">${ctx.cardCondition(c.card, c)}</td>
    </tr>`).join('')
    const recurring = draft.cards.some(c => c.card === 'TW-C23')
    dialog('檢視 Steamer 監控提案', `
      <p>${demo ? '合成行情' : 'SuperPy 正式行情'} · 共 ${draft.cards.length} 張訊號卡。從啟用後的下一筆有效成交開始判斷，不會送出委託。</p>
      <div class="alertRows"><table><thead><tr><th>商品</th><th>條件卡</th><th>門檻</th></tr></thead>
        <tbody>${rows}</tbody></table></div>
      <p>${draft.repeatAfter ? '這批條件已啟用過，確認後將新增一批卡片。' : ''}累計量採當日數值，回落高點從啟用後開始計算。切換股票不停止監控。規則與觸發當下的成交摘要保留在本機。</p>
      ${recurring ? '<p>這批包含重複提醒，只保存通知。其他卡片如需錄製，請分批設定。</p>' : ''}
      <label class="recordOption"><input type="checkbox" id="recordAlerts" ${recurring ? 'disabled' : ''} />
        在本機錄製這批卡片觸發前後的行情、五檔與條件</label>
      <label class="recordOption"><input type="checkbox" id="shareAlerts" disabled />
        允許本機 MCP 讀取這批卡片的錄製片段</label>
      <p id="alertError" role="alert"></p>
      <div class="panelButtons"><button id="discardAlerts">捨棄提案</button><span class="grow"></span>
      <button id="acceptAlerts" class="applyLayout">啟用並查看 Steamer</button></div>`)
    const accept = $('acceptAlerts'), discard = $('discardAlerts'), record = $('recordAlerts')
    const share = $('shareAlerts')
    bindRecording(record, share)
    for (const button of [accept, discard]) button.onclick = async () => {
      if (button === accept && (!ctx.streamFresh() || state.frame?.issue)) {
        $('alertError').textContent = '行情未連線，請待恢復後再啟用。'
        return
      }
      accept.disabled = discard.disabled = record.disabled = share.disabled = true
      try {
        const result = await postLocal(state, 'agent', {
          op: button.id, id: draft.id,
          ...(button === accept ? { record: record.checked, mcpRead: share.checked } : {}),
        })
        if (this.studio.alertDraft?.id === draft.id) this.studio.alertDraft = null
        this.studio.badge()
        if (active(button)) {
          $('modal').close()
          if (button === accept) ctx.view('cards')
        }
        toast(button === accept ? `已啟用 ${result.ids.length} 張訊號卡${result.saved ? '並儲存規則' : '，規則未存入，請勿重送'}`
          : '已捨棄監控提案', result.saved === false)
      } catch (e) {
        if (active(button)) $('alertError').textContent = e.message + ' 請關閉後重新檢視，勿重複送出。'
        await this.studio.poll()
      }
    }
  }
  compose() {
    dialog('請 AI 幫忙', `${this.form()}
      <button id="reviewIncoming" hidden>已收到提案或回放，按此檢視</button>
      <div class="agentLinks">
        <button id="authorPanel">${icon('plus')}從範例建立</button>
        <button id="myPanels">${icon('grid')}我的面板</button>
      </div>`)
    this.bindForm()
    click('reviewIncoming', () => this.open())
    click('myPanels', () => this.studio.library.open('mine'))
    click('authorPanel', () => this.studio.library.editor())
  }
}
