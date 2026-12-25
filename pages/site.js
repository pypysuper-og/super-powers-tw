'use strict'

// This page runs on a static host. It has no terminal, account or order API.
const $ = selector => document.querySelector(selector)
const $$ = selector => [...document.querySelectorAll(selector)]
const root = document.documentElement
const $hero = $('#features')
const $monitor = $('.monitor')
const $viewer = $('#viewer')
const stage = $$('.feature-list a')
const shot = key => 'assets/' + key + '-' + root.dataset.theme + '.png'

const screens = {
  agent: {
    title: '建立並開啟面板',
    alt: '星嶼科的工作區，K 線右邊是盤口強弱與成交面板',
    tip: '同時看成交價、五檔委買占比和前三檔買賣價量。按「建立並開啟」後，工作區就能使用新面板，不必重開程式。'
  },
  bands: {
    title: '兩組布林通道與 RSI',
    alt: $('#chart-frame img').alt,
    tip: $('.chart-info p').textContent,
    guide: ['跟著圖解加一組', 'indicators']
  },
  indicators: {
    title: '指標設定',
    alt: '指標視窗分別列出兩組布林通道的期數、倍數和線色，底下可以加入副圖',
    tip: '在 K 線上按右鍵。每一組都能調整參數、改色、隱藏或移除。成交量下方還能放兩格副圖。',
    guide: ['看指標怎麼調', 'indicators/2']
  },
  library: {
    title: '面板庫',
    alt: '面板庫開啟布林通道與 RSI 的預覽，右下方可加入工作區',
    tip: '從工作區打開「＋ 面板庫」，點名稱預覽。選「加入工作區」後，可以重新排列，或拖曳調整大小。',
    guide: ['跟著圖解開面板', 'panels']
  },
  workspace: {
    title: '自選股產業熱力圖',
    lines: [$('#message h1 span').textContent, $('#message h1 strong').textContent],
    body: $('#message p').innerText,
    alt: $('.display').alt,
    actions: [['體驗 AI 排版', '#agent'], [$('[data-hero-windows] span').textContent, $('[data-hero-windows]').getAttribute('href')]],
    destination: '#charts',
    prompt: $('.request-strip span').textContent,
    tip: '色塊面積代表檔數，顏色代表該產業的平均漲跌幅。點色塊展開成分，統計範圍只限這組自選股。',
    guide: ['看熱力圖怎麼讀', 'sectors']
  },
  steamer: {
    title: '盤中提醒與通知匣',
    lines: ['股價回落，', '記得提醒我。'],
    body: '在 Steamer 設定盤中提醒，免寫程式。\n條件符合就跳通知，讀完還能封存。',
    actions: [['試試盤中提醒', '#steamer'], ['AI 工作區', '#agent']],
    prompt: '找出這次回落觸發前的那一筆。',
    alt: '盤中提醒（Steamer）中的高點回落條件卡、監控清單和通知明細，已勾選錄製行情與五檔',
    tip: '選擇條件卡，填好啟動價和回落金額，再按「儲存並啟用」。本例設定為 1,200 元啟動、回落 5 元，從觸發紀錄點選「回放」可核對成交。'
  },
  proposal: {
    title: '預覽自訂面板',
    alt: 'AI 面板提案左邊列出組成元件，右邊可切換合成報價預覽，底部可捨棄或核准',
    tip: '按工作台右上角的「AI MCP」，核對合成預覽。可按「建立並開啟」立即使用，也可以只存入「我的面板」。'
  },
  layout: {
    title: '檢視 AI 版面提案',
    alt: '比對目前設定與套用後的自選和面板，左側是原本五張面板，右側改為星嶼科和映月電兩張圖',
    tip: '左邊是目前的設定，右邊是預計套用的結果。按「套用提案」才會更新工作區，之後可復原上一次變更。'
  },
  desk: {
    title: '整合看盤',
    alt: '交易台左側是自選股，中間是分 K 和成交明細，右側是五檔與模擬下單',
    tip: '點左側自選股，中央 K 線和右側五檔同步切換。點選報價只會帶入委託價格。'
  },
  linked: {
    title: '三股連動',
    lines: ['三檔同看，', '強弱一眼看懂。'],
    actions: [['體驗 AI 排版', '#agent', 'layout'], ['連動教學', '#groups']],
    body: '移動游標，三張分 K 圖對齊同一分鐘。\n選 B 組再點自選股，另外兩檔維持不變。',
    alt: '工作區分成 A、B、C 三組，分別對照星嶼科、雲瀾和映月電的分 K 與五檔',
    tip: '在「工作區」的範本選「三股連動」。選好群組，再點自選股即可換股。同組面板跨視窗連動，交易台已填的委託不變。'
  },
  flash: {
    title: '閃電下單',
    lines: ['左鍵掛單，', '右鍵減量。'],
    actions: [['體驗點價下單', '#demo'], ['刪減掛單', '#reduce']],
    body: '先設張數，點一下價格梯就能預覽掛單。\n在同一格按右鍵，從最新的掛單開始刪減。',
    alt: '閃電下單小窗，中間為價格梯，最左顯示我的買單，最右顯示我的賣單',
    tip: '預設每筆都會預覽。若在券商實單模式開啟「免確認」，點價、改價與刪單都會直接送往券商。'
  },
  replay: {
    title: '盤中時光機',
    alt: '盤中時光機顯示星嶼科高點回落訊號的觸發時間、逐筆成交與當時五檔',
    tip: '拖曳時間軸，或按左右鍵逐筆查看。按「回觸發點」就能重新核對訊號出現時的成交與五檔。'
  },
  search: {
    title: '搜尋商品',
    alt: '搜尋虛構代號 SP0 的示範結果，第一列為星嶼科，左側星號表示已加入自選',
    tip: '只輸入代號開頭也能搜尋。按上下鍵選擇商品，按 Enter 切換，點星號增減自選。'
  },
  preview: {
    title: '模擬委託預覽',
    alt: '桌面版的確認模擬買進視窗，列出商品、交易類別、方向、價格、張數、效期及預估金額',
    tip: '核對商品、方向、價格、張數與效期。要修改請按「返回」，在離線模擬下確認才會進入本機撮合。'
  },
  start: {
    title: '啟動模式',
    alt: '啟動視窗預選離線模擬，也有正式行情加模擬和券商實單兩種選項',
    tip: '第一次使用可直接選「開啟離線模擬」。要重新選擇模式，先安全退出所有工作台視窗。'
  }
}

function renderScreen() {
  const key = $monitor.dataset.shot
  const secondary = key === 'flash'
  const screen = secondary ? 'desk' : key
  $('.display').src = shot(screen)
  $('.display').alt = screens[screen].alt
  $('.floating').hidden = !secondary
  if (secondary) $('.floating').src = shot(key)
  $monitor.href = shot(key)
  $monitor.setAttribute('aria-label', '放大' + screens[key].title + '畫面，商品與行情均為虛構')
}

function selectScene(item) {
  const key = item.dataset.scene
  const content = screens[key]
  stage.forEach(link => {
    link.classList.toggle('selected', link === item)
    link.setAttribute('aria-pressed', String(link === item))
  })
  $monitor.dataset.shot = key
  renderScreen()
  $('#message h1 span').textContent = content.lines[0]
  $('#message h1 strong').textContent = content.lines[1]
  $('#message p').textContent = content.body
  $$('.hero .action').forEach((link, i) => {
    const [label, href, task] = content.actions[i]
    link.querySelector('span').textContent = label
    link.href = href
    link.toggleAttribute('download', key === 'workspace' && link.hasAttribute('data-hero-windows'))
    link.dataset.task = task || ''
  })
  const request = $('.request-strip')
  request.hidden = !content.prompt
  if (content.prompt) {
    request.href = content.destination || content.actions[0][1]
    request.querySelector('span').textContent = content.prompt
  }
  if ($hero.getBoundingClientRect().top < $('.mast').offsetHeight - 8) {
    $hero.scrollIntoView({ block: 'start', behavior: 'instant' })
  }
}

stage.forEach(link => {
  link.setAttribute('role', 'button')
  link.setAttribute('aria-pressed', String(link.classList.contains('selected')))
  link.setAttribute('aria-controls', 'message')
  link.addEventListener('click', event => {
    event.preventDefault()
    selectScene(link)
  })
  link.addEventListener('keydown', event => {
    if (event.key === ' ') {
      event.preventDefault()
      selectScene(link)
    }
  })
})

function showChart(key) {
  const info = screens[key]
  const frame = $('#chart-frame')
  frame.dataset.shot = key
  frame.href = shot(key)
  frame.querySelector('img').src = shot(key)
  frame.querySelector('img').alt = info.alt
  for (const item of $$('[data-chart]')) {
    item.setAttribute('aria-pressed', String(item.dataset.chart === key))
  }
  $('.chart-info p').textContent = info.tip
  const guide = $('.chart-info a')
  guide.firstChild.nodeValue = info.guide[0]
  guide.href = 'guide.html?theme=' + root.dataset.theme + '#' + info.guide[1]
}
for (const item of $$('[data-chart]')) {
  item.onclick = () => showChart(item.dataset.chart)
}

function setTheme(theme) {
  root.dataset.theme = theme
  $('input[value="' + theme + '"]').checked = true
  $('meta[name="theme-color"]').content = theme === 'dark' ? '#070a0f' : '#f6f8fb'
  for (const link of $$('[data-shot], [data-scene]')) {
    link.href = shot(link.dataset.shot || link.dataset.scene)
  }
  renderScreen()
  $('.startup img').src = shot('start')
  $('#panel-result img').src = shot('agent')
  showChart($('#chart-frame').dataset.shot)
  for (const link of $$('a[href^="guide.html"]')) {
    link.href = 'guide.html?theme=' + theme + link.hash
  }
}
setTheme(root.dataset.theme)
$('.theme').addEventListener('change', event => {
  setTheme(event.target.value)
  try { localStorage.setItem('super-powers-site-theme', root.dataset.theme) } catch {}
})

// Photos open at their natural aspect ratio. A plain image link is also
// usable when dialog support or scripting is unavailable.
for (const link of $$('[data-shot]')) {
  link.addEventListener('click', event => {
    if (!$viewer.showModal || event.ctrlKey || event.metaKey || event.shiftKey) return
    event.preventDefault()
    const key = link.dataset.shot
    const info = screens[key]
    $('#viewer-title').textContent = info.title + (key === 'start' ? '' : ' · 虛構商品')
    $('#original').href = shot(key)
    $('.enlarged img').src = shot(key)
    $('.enlarged img').alt = info.alt
    $('#viewer p').textContent = info.tip
    $('#magnify').setAttribute('aria-pressed', 'false')
    $viewer.showModal()
  })
}
$('#magnify').addEventListener('click', event => {
  const pane = $('.enlarged')
  const photo = $('.enlarged img')
  const rect = photo.getBoundingClientRect()
  const fractionX = event.detail ? (event.clientX - rect.x) / rect.width : .5
  const fractionY = event.detail ? (event.clientY - rect.y) / rect.height : .5
  const zoom = $('#magnify').getAttribute('aria-pressed') !== 'true'
  $('#magnify').setAttribute('aria-pressed', String(zoom))
  if (zoom) {
    pane.scrollLeft = photo.offsetWidth * fractionX - pane.clientWidth / 2
    pane.scrollTop = photo.offsetHeight * fractionY - pane.clientHeight / 2
  }
})
$('.viewer-bar button').addEventListener('click', () => $viewer.close())
$viewer.addEventListener('click', e => { if (e.target === $viewer) $viewer.close() })

const menuKey = $('.hamburger')
menuKey.hidden = false
function menu(open) {
  $('.mast-inner').classList.toggle('menu-open', open)
  menuKey.setAttribute('aria-expanded', String(open))
  menuKey.setAttribute('aria-label', open ? '收合導覽' : '展開導覽')
}
menuKey.addEventListener('click', () => {
  const open = menuKey.getAttribute('aria-expanded') !== 'true'
  menu(open)
  if (open) navLinks[0].focus({ preventScroll: true })
})
document.addEventListener('click', e => { if (!menuKey.contains(e.target)) menu(false) })
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && menuKey.getAttribute('aria-expanded') === 'true') {
    menu(false)
    menuKey.focus()
  }
})
$('.mast-inner').addEventListener('focusout', e => {
  if (e.relatedTarget && !$('.mast-inner').contains(e.relatedTarget)) menu(false)
})

const navLinks = $$('#links a[href^="#"]')
const sections = navLinks.map(link => $(link.hash))
let lastSection = -1
function markCurrentSection() {
  let current = -1
  sections.forEach((section, i) => {
    if (section.getBoundingClientRect().top <= innerHeight * .35) current = i
  })
  if (window.scrollY + innerHeight >= root.scrollHeight - 3) current = sections.length - 1
  if (lastSection === current) return
  lastSection = current
  navLinks.forEach((link, i) => {
    if (i === current) link.setAttribute('aria-current', 'location')
    else link.removeAttribute('aria-current')
  })
}
markCurrentSection()
window.addEventListener('scroll', markCurrentSection, { passive: true })
window.addEventListener('resize', markCurrentSection)

// An anchor to a specific answer should also open it on a fresh page load.
function showAnswer(hash) {
  const answer = document.getElementById(hash.slice(1))
  if (answer?.matches('.answers details')) {
    answer.open = true
    answer.scrollIntoView({ block: 'start' })
  }
}
window.addEventListener('hashchange', () => showAnswer(location.hash))
document.addEventListener('click', event => {
  const link = event.target.closest('a[href^="#"]')
  if (link && link.hash === location.hash) showAnswer(link.hash)
})
showAnswer(location.hash)

// Five-level examples only. Changing the highlighted quote never changes the
// separately selected direction. Integer cents keep totals exact.
const samples = {
  SP01: [[36,1275,1280,245], [351,1270,1285,100], [68,1265,1290,311], [29,1260,1295,158], [413,1255,1300,183]],
  SP02: [[384,209.5,210,461], [61,209,210.5,339], [220,208.5,211,51], [172,208,211.5,139], [427,207.5,212,289]],
  SP03: [[196,1475,1480,58], [208,1470,1485,346], [50,1465,1490,238], [316,1460,1495,141], [339,1455,1500,130]]
}
const stock = $('#stock')
const sides = $$('.sides button')
const book = $('#depth')
const format = new Intl.NumberFormat('zh-TW')
let price = 0
let size = 1
let side = 'buy'

function renderTicket() {
  $('#price').textContent = format.format(price) + ' 元'
  $('#quantity').textContent = size
  $('#amount').textContent = 'NT$ ' + format.format(Math.round(price * 100) * 10 * size)
  $('#decrease').disabled = size <= 1
  $('#increase').disabled = size >= 99
  $('#increase').title = size >= 99 ? '網頁示範最多 99 張' : '增加一張'
  sides.forEach(button => button.setAttribute('aria-pressed', String(button.value === side)))
  $$('#depth button').forEach(button => {
    button.setAttribute('aria-pressed', String(Number(button.value) === price))
  })
  $('#preview').firstChild.nodeValue = side === 'buy' ? '預覽買進' : '預覽賣出'
}

function renderBook() {
  const rows = samples[stock.value]
  const largest = Math.max(...rows.flatMap(row => [row[0], row[3]]))
  // Price colour follows the captured move. Bar colour follows bid/ask.
  book.classList.toggle('below-reference', stock.value === 'SP02')
  price = rows[0][1]
  size = 1
  book.replaceChildren()
  for (const row of rows) {
    const tr = book.insertRow()
    row.forEach((value, i) => {
      const cell = tr.insertCell()
      if (i === 0 || i === 3) {
        cell.textContent = format.format(value)
        return
      }
      const button = document.createElement('button')
      button.type = 'button'
      button.value = String(value)
      button.textContent = format.format(value)
      button.setAttribute('aria-label', (i === 1 ? '買價 ' : '賣價 ') + value + ' 元')
      button.style.setProperty('--volume', (row[i === 1 ? 0 : 3] / largest * 100) + '%')
      button.addEventListener('click', () => { price = value; renderTicket() })
      cell.append(button)
    })
  }
  renderTicket()
}

function review(show) {
  stock.disabled = show
  $('#practice').hidden = show
  $('#receipt').hidden = !show
  if (show) {
    $('#check-stock').textContent = stock.selectedOptions[0].text
    $('#check-side').textContent = side === 'buy' ? '買進' : '賣出'
    $('#check-side').className = side
    $('#check-price').textContent = $('#price').textContent
    $('#check-size').textContent = size + ' 張'
    $('#check-amount').textContent = $('#amount').textContent
    $('#receipt-title').focus({ preventScroll: true })
  } else {
    $('#depth [aria-pressed="true"]').focus({ preventScroll: true })
  }
  const trial = $('#trial')
  const bounds = trial.getBoundingClientRect()
  if (bounds.top < $('.mast').offsetHeight || bounds.bottom > innerHeight) {
    trial.scrollIntoView({ block: 'start', behavior: 'instant' })
  }
}

stock.addEventListener('change', renderBook)
sides.forEach(button => button.addEventListener('click', () => {
  side = button.value
  renderTicket()
}))
$('#decrease').addEventListener('click', () => { size--; renderTicket() })
$('#increase').addEventListener('click', () => { size++; renderTicket() })
$('#preview').addEventListener('click', () => review(true))
$('#edit').addEventListener('click', () => review(false))
$('#again').addEventListener('click', () => {
  stock.selectedIndex = 0
  side = 'buy'
  renderBook()
  review(false)
})
renderBook()
$('#trial').hidden = false
root.classList.add('enhanced')
