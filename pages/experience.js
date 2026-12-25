'use strict'

// The entire demonstration stays in this tab. No SDK, model, or MCP client.
;(() => {
  const $ = selector => document.querySelector(selector)
  const $$ = selector => [...document.querySelectorAll(selector)]
  const select = (group, chosen) => {
    $$(group).forEach(item => item.setAttribute('aria-pressed', String(item === chosen)))
  }
  const number = new Intl.NumberFormat('zh-TW')

  // The two synthetic snapshots in the desktop app's panel review.
  const quotes = {
    SP01: {
      last: '1,010', change: '+1.00%', total: 28406, bid: 1144, ask: 673,
      book: [[143, '1,010', '1,015', 86], [286, '1,005', '1,020', 119], [315, '1,000', '1,025', 202]]
    },
    SP02: {
      last: '195', change: '-1.02%', total: 51637, bid: 673, ask: 1144,
      book: [[86, '195', '195.50', 143], [119, '194.50', '196', 286], [202, '194', '196.50', 315]]
    }
  }
  const requests = {
    panel: '請用 Super Powers 的面板工具做一張「盤口強弱與成交」。顯示成交價、漲跌幅、累計量、五檔委買占比，下面列出前三檔買賣價量。先確認 SuperPy 是否有資料，缺少時請先說明。驗證規格後，預覽如何把面板加到本窗。保留現有自選和面板，若我已授權這次直接開啟，就直接建立並打開。',
    layout: '請先讀取這個視窗的自選股。如果不足三檔，先問我要選哪三檔。把原本第三檔移到第一位，保留其他自選股的順序。左邊放原本第一檔的分 K 圖，右邊放原本第三檔的分時走勢，各寬 6、高 3。先預覽並告訴我會被取代的項目，等我確認後再送版面提案。'
  }
  let task = 'panel', saved = false, applied = false
  function showStock(button) {
    select('[data-symbol]', button)
    const quote = quotes[button.dataset.symbol]
    const bidShare = 100 * quote.bid / (quote.bid + quote.ask)
    $('.metrics').classList.toggle('declining', quote.change.startsWith('-'))
    $('#last').textContent = quote.last
    $('#delta').textContent = quote.change
    $('#volume').textContent = number.format(quote.total)
    $('#bid').textContent = '委買 ' + number.format(quote.bid)
    $('#ask-lots').textContent = '委賣 ' + number.format(quote.ask)
    $('#bid-share').textContent = bidShare.toFixed(1) + '%'
    $('#ask-share').textContent = (100 - bidShare).toFixed(1) + '%'
    $('.pressure .bar i').style.width = bidShare + '%'
    const body = $('.levels tbody')
    body.replaceChildren()
    for (const values of quote.book) {
      const row = body.insertRow()
      values.forEach(item => { row.insertCell().textContent = item })
    }
  }
  $$('[data-symbol]').forEach(button => button.onclick = () => showStock(button))
  showStock($('[data-symbol]'))
  $('#approve-panel').onclick = () => {
    saved = !saved
    $('#panel-sample').hidden = saved
    $('#panel-result').hidden = !saved
    $('#panel-note').textContent = saved ? '已開啟 · 星嶼科示例' : '預覽合成資料'
    chooseTask('panel')
    $('#approve-panel').textContent = saved ? '重新體驗' : '建立並開啟'
    $('#panel-note').classList.toggle('done', saved)
  }

  function drawLayout() {
    // Diagram of the two proposed panels. A candlestick spans open to close.
    const prices = [97, 89, 93, 105, 93, 80, 83, 72, 64, 75, 87, 83, 87, 72, 60, 68, 56, 38, 28, 34, 42, 50, 39, 26, 35, 23]
    const trend = [89, 96, 80, 87, 90, 66, 75, 83, 60, 70, 55, 55, 73, 65, 75, 52, 46, 53, 39, 27, 43, 47, 37, 40, 54, 49, 63, 52, 74, 68, 62, 64, 51, 53, 41, 46, 26, 37, 22, 31, 18]
    const grid = '<path d="M0 33H300M0 66H300M0 99H300" fill="none" stroke="var(--line)"/>'
    const bars = prices.slice(1).map((close, i) => {
      const open = prices[i], top = Math.min(open, close), height = Math.abs(open - close)
      const color = open > close ? 'var(--red)' : 'var(--green)'
      return '<g transform="translate(' + (6 + i * 12) + ' ' + top + ')" fill="' + color + '">' +
        '<path stroke="' + color + '" stroke-width="1.4" d="M0 -' + (4 + i % 6) + 'V' + (height + 4 + i % 8) + '"/>' +
        '<rect x="-3.6" width="7.2" height="' + height + '"/></g>'
    })
    $$('.bars-chart').forEach(svg => { svg.innerHTML = grid + bars.join('') })
    const line = trend.map((y, i) => [300 * i / (trend.length - 1), y].join(',')).join(' ')
    $$('.trend-chart').forEach(svg => {
      svg.innerHTML = grid + '<polygon points="0,132 ' + line + ' 300,132" fill="var(--brand)" opacity=".10"/>' +
        '<polyline points="' + line + '" fill="none" stroke="var(--brand)" stroke-width="2.6"/>'
    })
  }
  drawLayout()
  function showPlan(after) {
    select('[data-plan]', $(after ? '[data-plan="after"]' : '[data-plan="before"]'))
    $('.original-plan').hidden = after
    $('.new-plan').hidden = !after
    $('.sequence strong').textContent = after ? '映月電 → 星嶼科 → 雲瀾' : '星嶼科 → 雲瀾 → 映月電'
    $('[data-plan="after"]').textContent = applied ? '目前版面' : '提案預覽'
    $('#approve-layout').textContent = applied ? '復原版面' : after ? '套用提案' : '看提案'
    $('#layout-note').classList.toggle('done', applied)
    $('#layout-note').textContent = applied ? '已套用，自選與版面已更新' :
      after ? '五張面板換成兩張圖' : '原自選順序與五張面板'
  }
  $$('[data-plan]').forEach(button => button.onclick = () => showPlan(button.dataset.plan === 'after'))
  $('#approve-layout').onclick = () => {
    if (!applied && $('.new-plan').hidden) return showPlan(true)
    applied = !applied
    showPlan(applied)
    if (!applied) $('#layout-note').textContent = '已復原自選與版面'
  }
  showPlan(true)

  function copyAction(button, field, status, getText) {
    const caption = button.querySelector('span')
    const original = caption.textContent
    const fallback = field.closest('.copy-fallback')
    let feedback
    function reset() {
      clearTimeout(feedback)
      fallback.hidden = true
      caption.textContent = original
      status.textContent = ''
    }
    button.onclick = async () => {
      reset()
      const text = getText()
      try {
        await navigator.clipboard.writeText(text)
        if (getText() !== text) return
        caption.textContent = '已複製'
        status.textContent = '可貼到工作台的「AI」提問欄'
        feedback = setTimeout(reset, 3500)
      } catch {
        if (getText() !== text) return
        fallback.hidden = false
        field.value = text
        field.focus()
        field.select()
      }
    }
    return reset
  }
  const resetRequest = copyAction($('#copy-request'), $('#copy-text'), $('#copy-status'), () => requests[task])
  copyAction($('#copy-question'), $('#question-text'), $('#question-status'), () =>
    '請用 Super Powers 的盤中提醒回放工具，列出已允許讀取的高點回落金額訊號（TW-C06），先讓我選一筆。' +
    '核對啟動價、最高成交價、回落門檻、前一筆和觸發價。為什麼是這一筆才觸發？若資料不足或重算不符，請說明。' +
    '把回放位置送到這個視窗，從觸發前一筆成交開始，讓我自行開啟。')

  function chooseTask(kind) {
    task = kind
    const building = kind === 'panel'
    select('[data-request]', $('[data-request="' + task + '"]'))
    $('#panel-proposal').hidden = !building
    $('#layout-proposal').hidden = building
    $('#proposal-title').textContent = building ? (saved ? '已加入工作區' : '預覽自訂面板') : '檢視 AI 版面提案'
    const photo = $('#inspect-proposal')
    photo.dataset.shot = building ? (saved ? 'agent' : 'proposal') : 'layout'
    photo.href = shot(photo.dataset.shot)
    resetRequest()
  }
  $$('[data-request]').forEach(button => button.onclick = () => {
    chooseTask(button.dataset.request)
    const proposal = $('.proposal')
    if (matchMedia('(max-width: 860px)').matches && proposal.getBoundingClientRect().bottom > innerHeight) {
      proposal.scrollIntoView({ block: 'center' })
    }
  })
  $$('.hero .action, .request-strip').forEach(link => {
    link.addEventListener('click', () => {
      if (link.hash === '#agent') chooseTask(link.dataset.task || 'panel')
      if (link.hash === '#steamer' && link.classList.contains('request-strip')) {
        explain(true)
        seek(fired - 1)
      }
    })
  })

  // The six TW-C06 trades from the offline replay fixture. No intratick
  // interpolation: only an actual trade at or below the threshold can fire.
  const prices = [99, 100, 105, 104, 102, 99]
  const time = i => '10:00:0' + (i + 1)
  const y = p => 30 + (105 - p) * 20
  const x = i => i * 500 / (prices.length - 1)
  const graph = prices.map((price, i) => x(i) + ',' + y(price)).join(' L')
  $('.trace').setAttribute('d', 'M' + graph)
  $('.area').setAttribute('d', 'M0,180 L' + graph + ' L500,180Z')
  const ticks = prices.map((price, i) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.style.left = x(i) / 5 + '%'
    button.style.setProperty('--y', (y(price) / 180 * 100) + '%')
    button.innerHTML = '<b>' + price + '</b><span>' + time(i).slice(-2) + ' 秒</span>'
    button.addEventListener('click', () => seek(i))
    $('#ticks').append(button)
    return button
  })

  let index = 0, fired = 0, timer = null, rewind = true
  function showTrade(i) {
    index = i
    select('#ticks button', ticks[i])
    $('#previous').disabled = i === 0
    $('#following').disabled = i === prices.length - 1
    $('#moment').textContent = time(i)
    $('#tick-price').textContent = prices[i] + ' 元'
    $('#reason').classList.toggle('triggered', i === fired)
    if (i === fired) $('#reason').textContent = '訊號觸發'
    else if (i > fired) $('#reason').textContent = '觸發後的成交'
    else if (i === 0) $('#reason').textContent = '等待啟動'
    else if (i === 1) $('#reason').textContent = '開始追蹤'
    else if (i === 2) $('#reason').textContent = '更新高點'
    else $('#reason').textContent = '尚未觸發'
  }
  function stop() {
    clearInterval(timer)
    timer = null
    $('#play span').textContent = '播放'
    $('#play use').setAttribute('href', '#play-icon')
  }
  function seek(i) {
    stop()
    showTrade(i)
    rewind = false
  }
  function showSignal(button) {
    const drop = Number(button.dataset.drop)
    let peak = null
    for (const [i, price] of prices.entries()) {
      if (peak === null && price < 100) continue
      peak = Math.max(peak, price)
      if (price <= peak - drop) {
        fired = i
        break
      }
    }
    const price = prices[fired], prior = prices[fired - 1], limit = peak - drop
    select('[data-drop]', button)
    $('#drop-example').textContent = drop
    $('.threshold').setAttribute('d', 'M0 ' + y(limit) + ' H500')
    $('#threshold-label').textContent = '門檻 ' + limit + ' 元'
    ticks.forEach((tick, i) => {
      tick.classList.toggle('trigger', fired === i)
      tick.setAttribute('aria-label', time(i) + '，成交 ' + prices[i] + ' 元' + (fired === i ? '，觸發' : ''))
    })
    $('#ask span').textContent = '為什麼在 ' + price + ' 元觸發？'
    $('#analysis').textContent = '最高成交價 ' + peak + ' 元，回落 ' + drop + ' 元的門檻是 ' + limit +
      ' 元。前一筆 ' + prior + ' 元還在門檻上方，' + time(fired) + ' ' +
      (price === limit ? '正好成交在 ' + price + ' 元，符合條件。' : '直接成交在 ' + price + ' 元，這時才首次跌破門檻。')
    seek(fired)
    rewind = true
  }
  $$('[data-drop]').forEach(button => button.onclick = () => showSignal(button))
  $('#previous').onclick = () => seek(index - 1)
  $('#following').onclick = () => seek(index + 1)
  $('#jump').onclick = () => seek(fired)
  $('#play').onclick = () => {
    if (timer !== null) return stop()
    if (rewind || index === prices.length - 1) showTrade(0)
    rewind = false
    $('#play span').textContent = '暫停'
    $('#play use').setAttribute('href', '#pause-icon')
    timer = setInterval(() => {
      showTrade(index + 1)
      if (index === prices.length - 1) stop()
    }, 1250)
  }
  function explain(open) {
    $('#reply').hidden = !open
    $('#ask').setAttribute('aria-expanded', String(open))
    if (open) seek(fired)
  }
  $('#ask').onclick = () => explain($('#reply').hidden)
  $('#cue').onclick = () => {
    seek(fired - 1)
    ticks[index].focus({ preventScroll: true })
    $('.recording').scrollIntoView({ block: 'center' })
  }
  $('#price-path').addEventListener('keydown', event => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
    event.preventDefault()
    const next = ticks.indexOf(event.target) + (event.key === 'ArrowRight' ? 1 : -1)
    if (ticks[next]) {
      seek(next)
      ticks[next].focus()
    }
  })
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop() })
  window.addEventListener('pagehide', stop)
  showSignal($('[data-drop="2"]'))
  document.documentElement.classList.add('has-demos')
})()
