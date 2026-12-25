import {
  $,
  html,
  txt,
  escape,
  price,
  fmt,
  change,
  time,
  ymd,
  icon,
  toast,
  listen,
  click,
  dialog,
  empty,
  tint,
  plus,
} from './ui.js'
import { postLocal } from './library.js'

export function bindRecording(record, share) {
  const sync = () => {
    share.disabled = !record.checked
    if (!record.checked) share.checked = false
  }
  record.onchange = sync
  sync()
}

const environments = { demo: '合成行情', 'superpy-readonly': 'SuperPy 正式' }
const verification = {
  matched: '重算相符',
  mismatch: '重算結果不符',
  unverified: '未驗證卡片版本',
  unavailable: '無法載入原卡片',
}
const signed = (n) => plus(n) + n
const percent = (v) => (v == null ? '—' : plus(v) + v.toFixed(2) + '%')
const active = (el) => el?.isConnected && $('modal').open
const bookRow = (b, a) => `<div class="recordLevel">
  <span>${fmt(b?.[1])}</span><b class="up">${price(b?.[0])}</b>
  <b class="down">${price(a?.[0])}</b><span>${fmt(a?.[1])}</span></div>`
const stat = (name, value, css = '') =>
  `<div><small>${name}</small><strong class="${css}">${value}</strong></div>`
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function timeline(steps, trigger) {
  const values = steps.map((e) => e.tick?.price).filter(Boolean)
  const lo = Math.min(...values),
    hi = Math.max(...values)
  const x = (i) => (steps.length < 2 ? 500 : 10 + (980 * i) / (steps.length - 1))
  const y = (v) => (lo === hi ? 55 : 90 - ((v - lo) / (hi - lo)) * 70)
  let path = '',
    last
  steps.forEach(({ tick }, i) => {
    if (!tick) {
      last = null
      return
    }
    path += last ? ` H${x(i)} V${y(tick.price)}` : ` M${x(i)} ${y(tick.price)}`
    last = tick
  })
  const position = x(trigger)
  html(
    'replayChart',
    `<svg viewBox="0 0 1000 110" preserveAspectRatio="none" aria-hidden="true">
     <rect x="${position}" width="${1000 - position}" height="110" fill="var(--sel)" opacity=".5"/>
     <path d="M0 20H1000 M0 55H1000 M0 90H1000" fill="none" stroke="var(--line)" vector-effect="non-scaling-stroke"/>
     <path d="${path}" fill="none" stroke="var(--graph)" stroke-width="1.8" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
     <path d="M${position} 0V110" stroke="var(--gold)" stroke-width="1.5" stroke-dasharray="4 3" vector-effect="non-scaling-stroke"/></svg>
     <span class="triggerFlag" style="left:clamp(23px,${position / 10}%,calc(100% - 23px))">觸發</span>
     <i id="replayGuide"></i><b id="replayPoint"></b>`,
  )
  return (i, step) => {
    $('replayGuide').style.left = $('replayPoint').style.left = x(i) / 10 + '%'
    $('replayPoint').hidden = !step.tick
    if (step.tick) $('replayPoint').style.top = y(step.tick.price) / 1.1 + '%'
  }
}

export class TimeMachine {
  constructor(studio) {
    this.studio = studio
    this.state = studio.state
    this.cue = null
  }
  request(body) {
    return postLocal(this.state, 'replay', body)
  }
  bind() {
    click('timeMachine', () => this.list())
    for (const id of ['traces', 'historyRows', 'board']) listen(id, 'replay', (key) => this.open(key))
    $('modal').addEventListener('close', () => this.pause())
  }
  receive(cue) {
    if (cue && cue.id !== this.cue?.id) toast('AI 已定位 Steamer 訊號，點上方 AI 開啟回放')
    this.cue = cue
  }
  review() {
    const cue = this.cue
    dialog(
      'AI · 盤中時光機',
      `<div id="cueReview">
      <h3>${escape(cue.symbol)} ${escape(this.studio.ctx.name(cue.symbol))}　${escape(cue.card)}</h3>
      <p>Agent 建議從${cue.offset ? '觸發' + (cue.offset < 0 ? '前' : '後') + Math.abs(cue.offset) + ' 筆' : '觸發點'}開始檢視，播放速度 ${cue.speed}×。只讀取歷史片段，不會切換即時行情或操作委託。</p>
      <div class="actions"><button id="ignoreCue" class="secondary">略過</button><button id="openCue" class="primary">開啟回放</button></div></div>`,
    )
    const dismiss = async (open) => {
      if (this.cue?.id !== cue.id || cue.expires * 1000 < Date.now()) {
        $('modal').close()
        toast('提示已更新或過期，請重新檢視', true)
        return
      }
      const owner = $('cueReview')
      $('ignoreCue').disabled = $('openCue').disabled = true
      try {
        await this.request({ op: 'dismiss', cue: cue.id })
        if (this.cue?.id === cue.id) this.cue = null
        this.studio.badge()
        if (!active(owner)) return
        if (open) this.open(cue.replayId, cue.offset, cue.speed)
        else $('modal').close()
      } catch (e) {
        if (active(owner)) {
          $('modal').close()
          toast(e.message, true)
        }
      }
    }
    click('ignoreCue', () => dismiss(false))
    click('openCue', () => dismiss(true))
  }
  list(source = this.state.config.source) {
    this.pause()
    const cfg = this.state.config
    const sourceLabel =
      cfg.source === 'demo'
        ? `<label>歷史來源 <select id="archiveSource" aria-label="選擇歷史片段來源">${Object.entries(
            environments,
          )
            .map(([code, name]) => `<option value="${code}">${name}</option>`)
            .join('')}</select></label>`
        : `<b>${environments[cfg.source]} · 訊號片段</b>`
    dialog(
      '盤中時光機',
      `<section id="replayIndex">
    <div class="recordHead">${sourceLabel}
      <button id="reloadList" aria-label="重新整理">${icon('reset')}重新整理</button></div>
    <div class="clipFilters"><input id="archiveCode" placeholder="股票代碼" aria-label="股票代碼" autocapitalize="characters" maxlength="6">
    <select id="archiveCard" aria-label="條件卡"><option value="">全部條件卡</option>
      ${Object.entries(this.studio.ctx.cardNames)
        .map(([k, name]) => `<option value="${k}">${k} ${escape(name)}</option>`)
        .join('')}</select>
    <input type="date" id="archiveDay" aria-label="交易日"></div>
    <div id="clipList">正在載入…</div>
    <button id="moreClips" hidden>載入更多</button>
    <p>每個來源保留最近 200 段本機錄製，只有勾選允許的片段才供 MCP 讀取。匯入片段另存，僅供工作台查閱。移除卡片不會刪除片段。</p>
    </section>`,
      true,
    )
    const root = $('replayIndex')
    const picker = $('archiveSource')
    const selected = () => picker?.value || cfg.source
    if (picker) picker.value = source
    let cursor,
      request = 0,
      items = []
    const refresh = async (more = false) => {
      const serial = ++request
      if (!more) html('clipList', '正在載入…')
      const symbol = $('archiveCode').value.trim().toUpperCase(),
        day = $('archiveDay').value.replaceAll('-', ''),
        card = $('archiveCard').value
      $('moreClips').hidden = true
      if (symbol && !/^\d{4}[0-9A-Z]{0,2}$/.test(symbol)) return html('clipList', empty('請輸入完整的商品代號'))
      try {
        const result = await this.request({
          op: 'list',
          source: selected(),
          ...(symbol ? { symbol } : {}),
          ...(day ? { day } : {}),
          ...(card ? { card } : {}),
          ...(more ? { before: cursor } : {}),
        })
        if (!active(root) || serial !== request) return
        cursor = result.nextBefore
        items = more ? items.concat(result.items) : result.items
        html(
          'clipList',
          items
            .map(
              (s) => `<button data-clip="${escape(s.replayId)}">
          <span>${s.imported ? '匯入 · ' : s.localOnly ? '本機 · ' : 'MCP · '}${ymd(s.day)}<b>${time(s.second)}</b></span>
          <span><b>${escape(s.symbol)} ${escape(cfg.symbols[s.symbol]?.[0] || '')}</b>${escape(s.card)} · ${escape(this.studio.ctx.cardNames[s.card])}</span>
          <span><b>${price(s.price)}</b>${s.coverage.status === 'recording' ? '收錄中' : `前 ${s.coverage.before} · 後 ${s.coverage.after}`}</span>
          ${icon('play')}</button>`,
            )
            .join('') || empty('沒有符合的片段。到 Steamer 勾選錄製，觸發後就能回放。'),
        )
        $('moreClips').hidden = !cursor
      } catch (e) {
        if (active(root) && serial === request) html('clipList', empty(e.message))
      }
    }
    if (picker) picker.onchange = () => refresh()
    listen('clipList', 'clip', (key) => this.open(key, 0, 1, selected()))
    click('reloadList', () => refresh())
    click('moreClips', () => refresh(true))
    for (const id of ['archiveCode', 'archiveCard', 'archiveDay']) $(id).oninput = () => refresh()
    refresh()
  }
  pause() {
    clearInterval(this.timer)
    clearTimeout(this.reload)
    this.timer = this.reload = null
  }
  async open(key, offset = 0, speed = 1, source = this.state.config.source) {
    this.pause()
    dialog('盤中時光機', '<div id="replayLoading">讀取訊號片段…</div>', true)
    const owner = $('replayLoading')
    try {
      let result
      try {
        result = await this.request({ op: 'read', replayId: key, source })
      } catch {
        await wait(350)
        if (!active(owner)) return
        result = await this.request({ op: 'read', replayId: key, source })
      }
      if (active(owner)) this.draw(result, offset, speed)
    } catch (e) {
      if (!active(owner)) return
      html(owner, empty(e.message) + '<button id="retryClip" class="secondary">重試</button>')
      click('retryClip', () => this.open(key, offset, speed, source))
    }
  }
  draw(clip, offset, speed) {
    const { signal: s, analysis: a, coverage: c, steps } = clip
    const key = s.replayId
    const focus = c.before
    const cfg = this.state.config
    const name = cfg.symbols[s.symbol]?.[0] || ''
    const verificationLabel = verification[a.verification] || '未重算'
    const status = escape(c.label) + (c.prefixLost ? ' · 前段資料不完整' : '')
    const prompt =
      `請用 MCP 回放 Steamer 訊號 ${key}，用 analyze_steamer_signal 核對觸發依據，用 replay_steamer_signal 比較前後五檔與逐筆，說明資料缺口。` +
      (cfg.source === s.source && cfg.symbols[s.symbol]
        ? `使用 cue_steamer_replay 將觸發點送到工作區 ${cfg.profile}。`
        : '')
    dialog(
      '盤中時光機',
      `<section id="tapeReplay" data-key="${escape(key)}">
      <header class="recordHead"><div><strong>${escape(s.symbol)} ${escape(name)}</strong>　${escape(s.card)} · ${escape(this.studio.ctx.cardNames[s.card])}</div>
      <button id="backToClips">${icon('list')}所有片段</button></header>
      <div class="recordMeta">${clip.imported ? '換機匯入 · 僅供本機查閱　' : clip.localOnly ? '僅供本機查閱　' : '允許 MCP 讀取　'}${environments[s.source]}　${ymd(s.day)} · 觸發 ${time(s.second)}　<span id="coverage">${status}</span></div>
      <div class="decision"><span class="${a.verification === 'matched' ? 'accent' : 'gold'}">${verificationLabel}</span>${escape(a.reason)}</div>
      <div class="replayStats" id="stepStats"></div>
      <div id="replayChart" title="點一下跳至該筆事件"></div>
      <input id="scrub" type="range" min="0" max="${steps.length - 1}" step="1" aria-label="回放位置">
      <div class="playControls">
        <button id="prevStep" aria-label="上一步" title="上一筆（←）">‹</button>
        <button id="playClip" aria-label="播放">${icon('play')}</button>
        <button id="nextStep" aria-label="下一步" title="下一筆（→）">›</button>
        <button id="atTrigger">回觸發點</button>
        <select id="clipSpeed" aria-label="回放速度" title="1× 每秒 4 筆，按事件順序播放">
          ${[0.5, 1, 2, 4].map((v) => `<option value="${v}">${v}×</option>`).join('')}
        </select>
        <span id="stepIndex"></span>
      </div>
      <div class="replayBottom"><section>
        <h3>當時五檔</h3><div id="recordBook"></div>
      </section><section>
        <h3>卡片 #${s.id} · 第 ${fmt(s.count)} 次判斷觸發</h3>
        <div class="clipFacts">
          <span>此筆狀態</span><b id="recordState"></b>
          <span>監控高點</span><b id="recordPeak"></b>
          <span>前次判斷價</span><b>${price(s.previous?.price)}</b>
          <span>觸發價</span><b>${price(s.price)}</b>
          <span>觸發時價差</span><b>${a.spreadCents == null ? '—' : change(a.spreadCents) + ' 元'}</b>
        </div></section></div>
      <div id="outcome" class="replayStats">
       ${stat('後續成交', fmt(a.subsequentTicks) + ' 筆')}
       ${stat('最高', price(a.highCents))}${stat('最低', price(a.lowCents))}
       ${stat('末筆相對觸發價', percent(a.changePct), tint(a.changePct))}
      </div>
      <div class="recordFoot"><span>歷史片段 · 前 ${c.before} 筆／後 ${c.after} 筆，1× 每秒 4 筆</span>
       <button id="aiPrompt" ${clip.imported || clip.localOnly ? 'hidden disabled' : ''}>複製 AI 提問</button></div>
      <textarea id="agentPrompt" hidden readonly aria-label="AI 提問內容"></textarea>
      <div id="replayCopyHint" role="status"></div>
    </section>`,
      true,
    )
    const root = $('tapeReplay')
    const paint = timeline(steps, focus)
    const scrub = $('scrub')
    $('clipSpeed').value = String(speed)
    let pos
    const stop = () => {
      clearInterval(this.timer)
      this.timer = null
      if (!active(root)) return
      html('playClip', icon('play'))
      $('playClip').setAttribute('aria-label', '播放')
    }
    const seek = (i, manual = true) => {
      if (manual) stop()
      pos = Math.min(steps.length - 1, Math.max(0, i))
      const row = steps[pos],
        t = row.tick,
        b = row.book
      root.dataset.offset = row.offset
      scrub.value = pos
      $('prevStep').disabled = pos === 0
      $('nextStep').disabled = pos === steps.length - 1
      $('playClip').disabled = steps.length === 1
      txt('stepIndex', `${pos + 1} / ${steps.length}`)
      const card = row.cardState
      txt(
        'recordState',
        card?.state === 'fired'
          ? '已觸發'
          : card?.state === 'armed'
            ? `監控中 · 第 ${fmt(card.count)} 筆`
            : card
              ? '尚未觀測'
              : '未記錄',
      )
      txt('recordPeak', price(card?.peakCents))
      $('recordState').classList.toggle('gold', card?.state === 'fired')
      const marker =
        row.offset === 0 ? '觸發成交' : (row.kind === 'tick' ? '成交 ' : '五檔 ') + signed(row.offset)
      scrub.setAttribute('aria-valuetext', time(row.second) + ' ' + marker)
      html(
        'stepStats',
        stat(marker, time(row.second), row.offset ? '' : 'gold') +
          stat('最近成交價', price(t?.price), tint(t?.price - t?.ref)) +
          stat('單量', fmt(t?.qty)) +
          stat('累計量', fmt(t?.total)),
      )
      html(
        'recordBook',
        !b
          ? empty('這一筆沒有可用五檔')
          : `<div class="recordLevel"><small>買量</small><small>買價</small><small>賣價</small><small>賣量</small></div>${Array.from({ length: 5 }, (_, j) => bookRow(b.bids[j], b.asks[j])).join('')}`,
      )
      paint(pos, row)
    }
    const play = () => {
      if (pos === steps.length - 1) seek(0)
      html('playClip', icon('pause'))
      $('playClip').setAttribute('aria-label', '暫停')
      this.timer = setInterval(
        () => {
          if (!active(root) || document.hidden) return stop()
          seek(pos + 1, false)
          if (pos === steps.length - 1) stop()
        },
        250 / Number($('clipSpeed').value),
      )
    }
    click('playClip', () => (this.timer ? stop() : play()))
    click('prevStep', () => seek(pos - 1))
    click('nextStep', () => seek(pos + 1))
    click('atTrigger', () => seek(focus))
    click('backToClips', () => this.list(s.source))
    scrub.oninput = () => seek(Number(scrub.value))
    $('clipSpeed').onchange = () => {
      if (this.timer) {
        stop()
        play()
      }
    }
    root.onkeydown = (e) => {
      if (e.target.closest('input,select,textarea')) return
      if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault()
        seek(pos + (e.key === 'ArrowLeft' ? -1 : 1))
      }
    }
    click('replayChart', (e) => {
      const b = $('replayChart').getBoundingClientRect()
      seek(Math.round((((e.clientX - b.left) / b.width - 0.01) / 0.98) * (steps.length - 1)))
    })
    click('aiPrompt', async () => {
      if (clip.imported || clip.localOnly) return
      const button = $('aiPrompt')
      button.disabled = true
      $('replayCopyHint').textContent = '正在檢查本機 MCP…'
      try {
        const link = await this.studio.agent.ensure()
        if (!active(root)) return
        const field = $('agentPrompt')
        field.value = this.studio.agent.prompt(link, prompt, 'replay')
        if (await this.studio.agent.copy(field, '已複製回放提問，請貼給同機的 AI Agent') && active(root))
          $('replayCopyHint').textContent = '已複製，請貼給同機的 AI Agent。'
      } catch (e) {
        if (active(root)) $('replayCopyHint').textContent = 'MCP 未就緒，請再按一次「複製 AI 提問」。'
      } finally {
        button.disabled = false
      }
    })
    seek(focus + offset)
    $('playClip').focus({ preventScroll: true })
    if (c.status === 'recording') {
      const update = async () => {
        if (!active(root)) return
        try {
          const newer = await this.request({ op: 'read', replayId: key, source: s.source })
          if (!active(root)) return
          if (this.timer || newer.coverage.status === 'recording') throw Error()
          this.pause()
          this.draw(newer, pos - focus, Number($('clipSpeed').value))
        } catch {
          if (!active(root)) return
          html('coverage', '<button id="refreshClip">更新後續行情</button>')
          click('refreshClip', () => this.open(key, pos - focus, Number($('clipSpeed').value), s.source))
        }
      }
      this.reload = setTimeout(update, Math.max(450, clip.created + 8400 - Date.now()))
    }
  }
}
