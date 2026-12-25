import { condName, tradeName } from './ui.js'
import { $, click, dialog, empty, escape, fmt, html, money, price, statusName, store, time, toast, txt, ymd } from './ui.js'
import { barScope, direction, flowSummary } from './market-view.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
const maxBytes = 64 * 1024 * 1024
const maxBody = maxBytes - 4096 // Reserve space for local preferences and the preview token.
const wrong = '密碼不符或檔案已損壞，請核對檔案和原密碼。'
const scope = '快照收錄目前工作台的全部商品、已收到的分 K、每檔最近 50 筆成交和最新五檔，另含當下帳本可見的部位、委託及成交。快照只保存即時串流的行情，不含另外查詢的回補資料與無成交的平線。'
const privacy = '不含帳密、憑證、原始帳號、在途指令、執行中的訊號卡、待審提案及閃電免確認授權。'
const dateTime = ms => new Date(ms).toLocaleString('zh-TW', { hour12: false, timeZone: 'Asia/Taipei' })
const sources = { demo: '合成', 'superpy-sim': '模擬行情', 'superpy-readonly': '正式行情' }
const origin = h => sources[h.source] + ' · ' + (h.mode === 'paper' ? '本機模擬' : '券商歷史')
const sizes = h => h.symbols + ' 檔行情 · 部位 ' + h.positions + ' 筆 · 委託 ' + h.orders + ' 筆 · 成交 ' + h.fills + ' 筆'
const options = () => ({ layout: store.get('layout', {}), recent: store.get('panel-recent', []) })

export function applyDisplay(saved, force = false) {
  if (!saved || (!force && saved.stamp === store.get('import-stamp', ''))) return
  store.set('layout', saved.layout)
  store.set('panel-recent', saved.recent)
  store.set('import-stamp', saved.stamp)
}

async function keyFor(password, salt) {
  const base = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' }, base,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  )
}

// SPB1 identifies an entire backup. SPH1 is one independently sealed snapshot.
// Each seal has its own salt and nonce. Neither passwords nor keys go to Python.
async function seal(password, value, tag) {
  const plain = encoder.encode(JSON.stringify(value))
  if (plain.length > maxBody) throw Error('單檔資料超出 64 MiB，請分項匯出。')
  const head = crypto.getRandomValues(new Uint8Array(32))
  head.set(encoder.encode(tag))
  const key = await keyFor(password, head.slice(4, 20))
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: head.slice(20), additionalData: head }, key, plain)
  const output = new Uint8Array(head.length + data.byteLength)
  output.set(head)
  output.set(new Uint8Array(data), head.length)
  return output
}

async function unseal(password, bytes, tag) {
  if (bytes.length < 48 || bytes.length > maxBytes || !encoder.encode(tag).every((b, i) => bytes[i] === b))
    throw Error('檔案類型、大小或版本不符。請選取 Super Powers 換機檔。')
  try {
    const key = await keyFor(password, bytes.slice(4, 20))
    const plain = await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: bytes.slice(20, 32), additionalData: bytes.slice(0, 32),
    }, key, bytes.subarray(32))
    return JSON.parse(decoder.decode(plain))
  } catch {
    throw Error(wrong)
  }
}

function base64(bytes) {
  const parts = []
  for (let i = 0; i < bytes.length; i += 24576)
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))))
  return parts.join('')
}

async function capture(call, password) {
  const shot = await call({ op: 'capture' })
  const sealed = base64(await seal(password, shot, 'SPH1'))
  return { header: shot.header, sealed }
}

function download(bytes) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
  a.download = 'Super-Powers-' + new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z.spbackup'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 60000)
}

async function request(state, data) {
  const body = JSON.stringify(data)
  if (encoder.encode(body).length > maxBytes) throw Error('資料超出單次 64 MiB，請分項匯出。')
  let response, result
  try {
    response = await fetch('/api/transfer', {
      method: 'POST', body, signal: AbortSignal.timeout(90000),
      headers: { 'Content-Type': 'application/json', 'X-Terminal-Token': state.config.token },
    })
    result = await response.json()
  } catch {
    throw Error('無法確認操作結果。請重新檢視本機紀錄與設定，確認後再操作。')
  }
  if (!response.ok) throw Error(result.error || '本機資料操作失敗')
  return result
}

const passwordField = (label, confirm = false) => `<label class="movePassword">${label}
  <input type="password" id="${confirm ? 'confirmPass' : 'movePass'}" autocomplete="new-password" required></label>`
const passNote = '請使用獨立密碼並妥善保管。密碼不會傳到伺服器，遺失無法復原。'
const drafts = '個人限制只帶入未勾選的數值。既有的限制維持原狀，新增限制須自行勾選儲存。'
const check = (id, title, sub, on = true) => `<label class="moveCheck">
  <input type="checkbox" id="${id}" ${on ? 'checked' : ''}>
  <span><b>${title}</b>${sub ? '<small>' + sub + '</small>' : ''}</span></label>`
const btn = (id, title, info) => `<button id="${id}" class="moveItem"><b>${title}</b><span>${info}</span></button>`

function partPicker(key, title, parts) {
  if (parts.length < 2) return ''
  const entries = parts.map((part, i) =>
    `<option value="${part.key}">第 ${i + 1}／${parts.length} 批　${part.count} 筆　${dateTime(part.first)} – ${dateTime(part.last)}</option>`)
  return `<label class="movePassword">${title}<select id="${key}Part">${entries.join('')}</select></label>`
}

function chosen(key, toggle) {
  return $(toggle).checked && ($(key + 'Part')?.value || true)
}

export function openTransfer(state, back) {
  const call = data => request(state, data)
  const offline = state.config.source === 'demo'
  const modal = $('modal')
  const active = root => root.isConnected && modal.open
  const screen = (title, body, label, onSubmit, previous = home) => {
    dialog(title, `<section class="move" id="move"><form id="moveForm" autocomplete="off">
      ${body}
      <div id="moveError" role="alert"></div>
      <div class="moveActions">
        <button id="moveBack" class="secondary" type="button">返回</button>
        <span role="status" id="moveStatus"></span>
        ${label ? '<button class="primary" type="submit" id="moveNext">' + label + '</button>' : ''}
      </div>
    </form></section>`, true)
    const root = $('move')
    const form = $('moveForm')
    form.onsubmit = async e => {
      e.preventDefault()
      if (!onSubmit || form.inert) return
      form.inert = true
      txt('moveStatus', '處理中…')
      txt('moveError', '')
      try {
        await onSubmit(root)
      } catch (error) {
        if (active(root)) {
          txt('moveError', error.message)
          $('moveError').scrollIntoView({ block: 'nearest' })
        } else toast(error.message, true)
      } finally {
        if (active(root)) {
          form.inert = false
          txt('moveStatus', '')
        }
      }
    }
    click('moveBack', previous)
    return root
  }
  function readPass(confirm = false) {
    const value = $('movePass').value
    if (!value.trim()) throw Error('請輸入密碼。')
    if (confirm && value !== $('confirmPass').value) throw Error('兩次密碼不一致，請重新核對。')
    $('movePass').value = ''
    if (confirm) $('confirmPass').value = ''
    return value
  }
  function home() {
    screen('本機資料與換機', `
      <h3>換到新電腦</h3>
      <div class="moveGrid">
        ${btn('moveExport', '匯出換機檔', '在這台電腦建立加密檔')}
        ${btn('moveImport', '匯入換機檔', offline ? '先預覽，再確認寫入' : '請在離線模擬匯入')}
      </div>
      <p>將 .spbackup 檔自行帶到新電腦，在離線模擬匯入。兩台電腦不會自動同步。</p>
      <h3>行情與部位紀錄</h3>
      <div class="moveGrid">
        ${btn('moveSave', '儲存目前快照', '手動保留本次收到的資料')}
        ${btn('moveBrowse', '查看歷史快照', '用儲存時的密碼開啟')}
      </div>
      <p>${scope}</p><p class="moveNotice">歷史只供查閱，不會改動即時行情、庫存、可賣張數，也不會執行任何委託。</p>`,
      '', null, back)
    $('moveImport').disabled = !offline
    click('moveImport', choose)
    click('moveExport', () => write(false))
    click('moveSave', () => write(true))
    click('moveBrowse', browse)
  }
  function write(local) {
    const title = local ? '儲存目前快照' : '匯出換機檔'
    let prepared
    const owner = screen(title, `
      ${local ? '<p>' + scope + '</p><p>這筆快照將加密保存在本機。需要換機時可再整批匯出。</p>' :
        check('takeSettings', '工作台設定', '各來源的自選股、版面、版本、情境、主題、個人限制數值與本窗的分隔線、常用面板。') +
        check('takeClips', '已錄製的訊號片段', '含各來源可讀的 Steamer 片段，以及先前匯入的片段。') +
        check('takeHistory', '已保存的歷史快照', '舊快照會保留各自的原密碼。') +
        check('takeCurrent', '加入現在的行情與部位', scope) +
        '<div id="moveParts"></div>' +
        '<p>' + privacy + ' 單檔上限 64 MiB，可分項匯出。</p>'}
      <div class="moveGrid">${passwordField(local ? '快照密碼' : '換機檔密碼')}${passwordField('再輸入一次', true)}</div>
      <p>${passNote}</p>`, local ? '加密並儲存' : '建立加密檔', async root => {
      const password = readPass(true)
      if (local) {
        const snapshot = await capture(call, password)
        if (!active(root)) return
        await call({ op: 'save', snapshot })
        if (active(root)) home()
        toast('已儲存本機快照。' + sizes(snapshot.header))
        return
      }
      if (!await prepared || !active(root)) throw Error('請重新開啟匯出畫面，確認歷史資料批次。')
      const tasks = { op: 'export', client: options(), settings: $('takeSettings').checked,
        clips: chosen('clips', 'takeClips'), history: chosen('history', 'takeHistory') }
      const current = $('takeCurrent').checked ? await capture(call, password) : null
      if (!active(root)) return
      const backup = await call(tasks)
      if (current) backup.snapshots.push(current)
      if (!backup.settings && !backup.clips.length && !backup.snapshots.length)
        throw Error('所選項目沒有資料。可加入現在的行情與部位，或選擇其他項目。')
      const bytes = await seal(password, backup, 'SPB1')
      if (!active(root)) return
      download(bytes)
      const batchLabel = [[$('historyPart'), tasks.history, '快照'], [$('clipsPart'), tasks.clips, '回放']]
        .filter(([picker, checked]) => picker && checked)
        .map(([picker, , name]) => name + '第 ' + (picker.selectedIndex + 1) + '／' + picker.length + ' 批')
      screen('換機檔已建立', `<p>已要求另存 ${fmt(bytes.length)} 位元組的加密檔。請確認 .spbackup 檔已存到指定位置。</p>
        ${batchLabel.length ? '<p class="moveNotice">' + batchLabel.join('、') + '。請記得分別匯出其餘批次。</p>' : ''}
        <p id="exportCounts">${backup.settings?.profiles.length || 0} 個工作區 · ${backup.clips.length} 段回放 · ${backup.snapshots.length} 筆快照</p>
        ${current ? '<p>這次快照含 ' + sizes(current.header) + '，僅加入這份換機檔。</p>' : ''}
        <p>把檔案帶到新電腦，進入離線模擬，在「工作台設定」選「本機資料與換機」匯入。請保留原機資料，等核對完成再自行處理。</p>`, '')
    })
    if (!local) {
      prepared = call({op: 'parts'}).then(({clips, history}) => {
        if (!active(owner)) return
        const pickers = partPicker('history', '已保存的快照', history) + partPicker('clips', '回放片段', clips)
        if (pickers) {
          html('moveParts', '<p class="moveNotice">已存資料較多。請逐批選取、匯出，再分別匯入。設定與目前的行情只需加入一次。</p>' + pickers)
          for (const [key, toggle] of [['history','takeHistory'], ['clips','takeClips']]) {
            const picker = $(key + 'Part')
            if (picker) $(toggle).onchange = () => { picker.disabled = !$(toggle).checked }
          }
        }
        return true
      }).catch(error => {
        if (active(owner)) txt('moveError', error.message)
      })
    }
  }
  function choose() {
    screen('匯入換機檔', `
      <p>先檢查來源與內容，下一步預覽不會儲存任何變更。</p>
      <label class="movePassword">換機檔<input id="moveFile" type="file" accept=".spbackup" required></label>
      ${passwordField('換機檔密碼')}
      ${check('onlyHistory', '只匯入歷史快照與回放片段', '跳過所有工作台設定。', false)}
      ${check('replaceLocal', '同範圍的設定以檔案為準', '未勾選會保留本機已修改的工作區、情境與顯示偏好。替換前可先匯出本機備份。', false)}
      <p class="moveNotice">${drafts}</p>
      <p>請只匯入自己信任的檔案。匯入片段只供工作台回放，未授權本機 MCP 讀取。</p>`,
      '解密並預覽', async root => {
        const file = $('moveFile').files[0]
        if (!file || file.size > maxBytes) throw Error('請選取 64 MiB 以內的換機檔。')
        const history = $('onlyHistory').checked
        const replace = !history && $('replaceLocal').checked
        const password = readPass()
        const decoded = await unseal(password, new Uint8Array(await file.arrayBuffer()), 'SPB1')
        if (history && decoded) decoded.settings = null
        if (!active(root)) return
        const data = { op: 'preview', file: decoded, client: options(), replace }
        const preview = await call(data)
        if (active(root)) review(data, preview)
      })
    $('onlyHistory').onchange = () => {
      $('replaceLocal').disabled = $('onlyHistory').checked
      if ($('onlyHistory').checked) $('replaceLocal').checked = false
    }
  }
  function review(data, info) {
    const prefs = data.file.settings
    const changed = info.changedProfiles + info.changedPanels + info.changedScenes
    const facts = [
      ['歷史快照', info.snapshots + ' 筆', '新增 ' + info.newSnapshots + ' 筆'],
      ['回放片段', info.clips + ' 段', '新增或補齊 ' + info.newClips + ' 段'],
      ...(prefs ? [
        ['工作區', info.profiles + ' 個', '含具名版面 ' + info.layouts + ' 組'],
        ['自訂面板', info.panels + ' 個', '含各版本與封存狀態'],
        ['看盤情境', info.scenes + ' 組', '須在相同來源及商品順序開啟'],
        ['限制數值', info.drafts + ' 組', '只填數值，預設不勾選'],
        ['顯示偏好', info.theme === 'dark' ? '暗色' : '亮色', info.applyDisplay ? '帶入檔案偏好' : '保留本機'],
      ] : []),
    ]
    const conflicts = info.conflicts + Number(info.displayConflict)
    const summary = conflicts ? conflicts + ' 組設定衝突，' +
      (data.replace ? '將採用檔案設定。' : '保留本機設定。') : '設定沒有衝突。'
    const heads = data.file.snapshots.slice(-5).reverse().map(({ header: h }) =>
      '<p>' + escape(dateTime(h.created) + '　' + origin(h)) + '<br>' + escape(sizes(h)) + '</p>').join('')
    const lists = prefs ? prefs.profiles.map(p => '<p>' + escape(sources[p.source] + '　' +
      (p.state.watchlist.join('、') || '尚無自選股')) + '</p>').join('') : ''
    screen('確認匯入內容', `<p>匯出時間　${escape(dateTime(info.created))}（台灣）</p>
      <div class="moveCounts">${facts.map(([label, n, note]) =>
        '<div><span>' + label + '</span><b>' + n + '</b><small>' + note + '</small></div>').join('')}</div>
      ${heads ? '<details><summary>快照摘要（最多 5 筆）</summary>' + heads + '</details>' : ''}
      ${prefs ? `<details><summary>工作區的行情來源與自選股順序</summary>${lists}</details>
        <p class="moveNotice">${summary} 工作區、面板或情境共 ${changed} 組會新增或更新。</p>
        <p>${drafts} 其他範圍的設定不變。</p>` : ''}
      <p>歷史快照不會加入即時帳本。匯入後仍須手動登入與核對帳號。</p>`,
      '確認匯入', async root => {
        const result = await call({ ...data, client: options(), op: 'import', stamp: info.stamp })
        if (result.applyDisplay) {
          store.set('layout', prefs.client.layout)
          store.set('panel-recent', prefs.client.recent)
        }
        if (!active(root)) return toast('資料已匯入，重新開啟工作台可載入偏好。')
        screen('匯入完成', `<p id="importDone">已新增 ${result.newSnapshots} 筆快照，新增或補齊 ${result.newClips} 段回放。相同紀錄會略過。</p>
          ${result.warning ? '<p class="gold">' + escape(result.warning) + '</p>' : ''}
          <p>可從「本機資料與換機」查看快照，從「盤中時光機」查看訊號片段。各快照沿用儲存當時的密碼。</p>
          ${prefs ? '<p>重新載入此頁套用顯示偏好。其他視窗需重新開啟。' + drafts + '</p>' : ''}`,
          prefs ? '重新載入工作台' : '查看歷史快照', () => prefs ? location.reload() : browse())
      }, choose)
  }
  async function browse() {
    const root = screen('歷史快照', '<div id="savedList">正在讀取…</div>', '')
    try {
      const { items } = await call({ op: 'list' })
      if (!active(root)) return
      html('savedList', items.length ? '<p>依儲存時間排序，使用各筆原密碼開啟。時間以台灣時間顯示。</p>' +
        items.map(({header: h}, i) => btn('saved' + i, escape(dateTime(h.created) + '　' + origin(h)),
          escape(sizes(h)))).join('') : empty('還沒有快照，可先儲存目前行情與部位，或匯入換機檔。'))
      items.forEach((item, i) => click('saved' + i, () => unlock(item)))
    } catch (e) {
      if (active(root)) txt('savedList', e.message)
    }
  }
  function unlock({id, header}) {
    screen('開啟歷史快照', `<p>${escape(dateTime(header.created) + '　' + origin(header))}</p>
      ${passwordField('儲存這筆快照時使用的密碼')}
      <p>若快照是在匯出當下建立，請輸入該次換機檔的密碼。重新匯出不會變更舊快照的密碼。</p>`,
      '開啟快照', async root => {
        const password = readPass()
        const {sealed} = await call({op: 'read', id})
        const shot = await unseal(password, Uint8Array.from(atob(sealed), c => c.charCodeAt(0)), 'SPH1')
        if (!active(root)) return
        if (!shot?.header || Object.keys(header).some(k => shot.header[k] !== header[k]) ||
          ![shot.quotes, shot.orders, shot.fills, shot.positions].every(Array.isArray) ||
          !shot.quotes.length || shot.quotes.length !== header.symbols ||
          shot.orders.length !== header.orders || shot.positions.length !== header.positions ||
          shot.fills.length !== header.fills) throw Error('快照內容與摘要不符。')
        inspect(shot, browse)
      }, browse)
  }
  // Clear password fields, historical tables and their closures after closing.
  modal.addEventListener('close', () => {
    if (!modal.open && $('move')) $('body').replaceChildren()
  }, { once: true })
  if (!globalThis.crypto?.subtle) {
    screen('本機資料與換機', '<p>目前環境無法加解密換機檔。請用桌面版或在本機網址開啟。</p>', '', null, back)
    return
  }
  home()
}

// Treat even an authenticated file as untrusted input. All data cells are text.
// There are no links to ticket creation, engine state, inventory or quote subscriptions.
function grid(columns, rows, unavailable = '沒有這類紀錄') {
  if (!rows.length) return empty(unavailable)
  return '<div class="moveTable"><table><thead><tr>' + columns.map(c => '<th>' + c + '</th>').join('') +
    '</tr></thead><tbody>' + rows.map(row => '<tr>' +
      row.map(v => '<td>' + escape(v ?? '—') + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>'
}

function inspect(shot, back) {
  const h = shot.header
  const banner = '唯讀歷史 · ' + origin(h) + ' · ' + dateTime(h.created)
  const note = h.mode === 'broker'
    ? '只含當時可辨識的整張委託與庫存。庫存時間 ' + (shot.inventoryTime || '—') +
      (shot.inventoryReady && shot.synced ? '' : '，當時帳務尚待核對，部位可能是上次回報。')
    : '本機模擬。含當時未結委託、最近 500 筆已結委託和最近 500 筆成交。已實現損益未計費稅。'
  const symbols = shot.quotes.map((q, i) => '<option value="' + i + '">' + escape(q.symbol) + '</option>').join('')
  dialog('歷史快照', `<section id="move" class="move historyView">
    <p class="moveNotice">${escape(banner)}<br>快照中的委託與持倉不代表目前狀態，無法從此送單。</p>
    <p>${escape(note)}</p>
    <div class="moveTabs">
      <button id="pastHold">部位 ${h.positions}</button><button id="pastQuotes">行情 ${h.symbols}</button>
      <button id="pastOrders">委託 ${h.orders}</button><button id="pastFills">成交 ${h.fills}</button>
    </div>
    <div id="pastData"></div>
    <div id="pastMarket" hidden><label>商品 <select id="pastCode">${symbols}</select></label>
      <div id="pastQuote"></div></div>
    <div class="moveActions"><button id="moveBack" class="secondary">快照清單</button></div></section>`, true)
  click('moveBack', back)
  const views = {
    pastHold: () => grid(['商品', '持有張數', '當時可平倉', '平均成本', ...(h.mode === 'paper' ? ['已實現損益'] : [])],
      shot.positions.map(p => [p.symbol + ' · ' + condName(p.condition), fmt(p.qty), fmt(p.sellable),
        p.qty && p.cost != null ? (p.cost / (p.qty * 1000 * 100)).toFixed(2) : '—',
        ...(h.mode === 'paper' ? [money(p.realized)] : [])]),
      shot.inventoryReady ? '當時可見範圍無持倉紀錄' : '當時庫存尚待核對'),
    pastOrders: () => grid(['日期', '時間', '商品', '方向', '價格', '效期', '成交 / 委託（張）', '當時狀態', '觸價條件'],
      shot.orders.map(o => [ymd(o.day), time(o.second), o.symbol, tradeName(o), o.price ? price(o.price) : '市價',
        o.tif, fmt(o.filled) + ' / ' + fmt(o.qty), statusName(o.status) || '—',
        o.trigger ? (o.direction === 'lte' ? '≤ ' : '≥ ') + price(o.trigger) : '—'])),
    pastFills: () => grid(['日期', '時間', '商品', '方向', '成交價', '張數'],
      shot.fills.map(f => [ymd(f.day), time(f.second), f.symbol, tradeName(f), price(f.price), fmt(f.qty)])),
    pastQuotes: () => {
      const q = shot.quotes[Number($('pastCode').value)]
      const warning = [!q.tickValid && '成交當時無效或過期', !q.bookValid && '五檔當時無效或過期'].filter(Boolean).join(' · ')
      const depth = Array.from({ length: Math.max(q.bids.length, q.asks.length) }, (_, i) =>
        [fmt(q.bids[i]?.[1]), price(q.bids[i]?.[0]), price(q.asks[i]?.[0]), fmt(q.asks[i]?.[1])])
      const ticks = q.tape.map(([t, p, n, s], i) => [time(t), price(p), fmt(n), direction(s, q.tapeReasons[i])])
      const bars = q.bars.map(([t, o, hi, lo, c, n]) => [time(t * 60), price(o), price(hi), price(lo), price(c), fmt(n)]).reverse()
      html('pastQuote', `<p>${escape(ymd(q.day))}　最後成交 ${time(q.second)} · 五檔 ${time(q.bookSecond)}</p>
        ${warning ? '<p class="gold">' + warning + '，僅列最後收到的值。</p>' : ''}
        ${grid(['成交', '單量', '累計量', '參考價', '開', '高', '低'],
          [[price(q.price), q.second == null ? '—' : fmt(q.volume), q.second == null ? '—' : fmt(q.total),
            price(q.ref), price(q.open), price(q.high), price(q.low)]])}
        ${grid(['委買量', '買價', '賣價', '委賣量'], depth, '無五檔紀錄')}
        <details open><summary>成交明細 · ${ticks.length} 筆</summary>
          ${flowSummary(q, !q.tickValid)}${grid(['成交時間', '價格', '張數', '本機估算'], ticks)}</details>
        <details><summary>本機 1 分 K · ${bars.length} 根</summary>
          <p>${escape(barScope(q))}</p>${grid(['分鐘', '開', '高', '低', '收', '量'], bars)}</details>`)
      return ''
    },
  }
  for (const key of Object.keys(views)) click(key, () => {
    const market = key === 'pastQuotes'
    for (const id of Object.keys(views)) $(id).setAttribute('aria-pressed', String(id === key))
    $('pastMarket').hidden = !market
    $('pastData').hidden = market
    try { html('pastData', views[key]()) } catch {
      txt(market ? 'pastQuote' : 'pastData', '快照明細格式不符，無法顯示此項。')
    }
  })
  $('pastCode').onchange = () => $('pastQuotes').click()
  $(h.positions ? 'pastHold' : 'pastQuotes').click()
}
