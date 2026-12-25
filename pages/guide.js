'use strict'
;(() => {
  const byId = key => document.getElementById(key)
  const node = (type, text) => {
    const el = document.createElement(type)
    el.textContent = text
    return el
  }
  const root = document.documentElement
  const assets = window.guideImages
  const count = window.lessons.length
  const number = i => String(i + 1).padStart(2, '0')
  let topic = 0, step = 0
  const current = () => window.lessons[topic]
  const buttons = []
  const rule = window.lessons.find(lesson => lesson.key === 'rule')
  byId('card-intro').textContent = rule.cardIntro
  byId('card-note').textContent = rule.replayNote
  // Clicking a link to the current fragment does not fire hashchange.
  for (const link of document.querySelectorAll('.slide figcaption a[href^="#"]')) {
    link.addEventListener('click', () => { byId(link.hash.slice(1)).open = true })
  }
  for (const [id, name, example] of rule.cards) {
    const item = node('div', '')
    item.append(node('dt', id + '　' + name), node('dd', example))
    byId('card-list').append(item)
  }
  const topics = window.lessons.map((lesson, index) => {
    const link = node('a', lesson.name)
    link.href = '#' + lesson.key
    link.prepend(node('small', number(index)))
    byId('topics').append(link)
    const entry = node('option', number(index) + '　' + lesson.name)
    entry.value = lesson.key
    byId('topicChoice').append(entry)
    return link
  })
  function go(part, stage = 0) {
    const hash = '#' + window.lessons[part].key + (stage ? '/' + (stage + 1) : '')
    if (hash === location.hash) read()
    else location.hash = hash
  }
  const windows = document.querySelector('.get-app')
  const download = node('a', '下載 Windows 版（ZIP）')
  if (windows) {
    download.className = 'first-download'
    download.href = windows.href
    download.download = ''
    byId('steps').append(download)
  }
  for (let index = 0; index < 3; index++) {
    const button = node('button', '')
    const text = node('span', '')
    text.append(node('strong',''), node('span',''))
    button.append(node('i', index + 1), text)
    button.addEventListener('click', () => go(topic, index))
    byId('steps').append(button)
    buttons.push(button)
  }
  function setPhoto() {
    const [, , shot, [x, y, w, h], desc] = current().steps[step]
    const path = shot + '-' + root.dataset.theme
    const target = byId('screen')
    const width = shot === 'start' ? 785 : 1504
    const height = shot === 'start' ? 725 : 856
    byId('photoName').textContent = desc
    root.style.setProperty('--shot-ratio', width + ' / ' + height)
    root.style.setProperty('--height-factor', String(width / height))
    root.style.setProperty('--px', x / width * 100 + '%')
    root.style.setProperty('--py', y / height * 100 + '%')
    root.style.setProperty('--pw', w / width * 100 + '%')
    root.style.setProperty('--ph', h / height * 100 + '%')
    document.querySelectorAll('.pointer').forEach(mark => {
      mark.dataset.part = step + 1
      mark.classList.toggle('edge', x + w > width * .83)
      mark.classList.toggle('above', y > height * .10)
    })
    target.width = width
    target.height = height
    target.alt = desc + '。' + current().steps[step][0]
    if (target.dataset.picture !== path) {
      target.src = assets ? assets[path] : 'assets/' + path + '.png'
      target.dataset.picture = path
    }
  }
  function read(scroll = true) {
    const [key, index] = location.hash.slice(1).split('/')
    if (['help','modes','cards'].includes(key)) {
      byId(key).open = true
      if (!byId('screen').getAttribute('src')) {
        if (key === 'cards') topic = window.lessons.indexOf(rule)
        render()
      }
      byId(key).scrollIntoView({block:'start'})
      return
    }
    topic = Math.max(0, window.lessons.findIndex(item => item.key === key))
    step = ['2','3'].includes(index) ? Number(index) - 1 : 0
    render()
    if (scroll && key && window.scrollY > 0) {
      // Keep the image and current step together on short phone screens.
      const top = matchMedia('(max-width:760px)').matches && (topic || step)
        ? byId('lesson').getBoundingClientRect().top + scrollY - document.querySelector('.mast').offsetHeight - 10
        : 0
      window.scrollTo({top, behavior:'instant'})
    }
  }
  function render() {
    const lesson = current()
    document.title = lesson.title + '｜圖文快速上手 · Super Powers'
    byId('topicChoice').value = lesson.key
    topics.forEach((tab, i) => i === topic ? tab.setAttribute('aria-current','page') : tab.removeAttribute('aria-current'))
    byId('position').textContent = '主題 ' + number(topic) + ' / ' + number(count - 1)
    byId('lessonTitle').textContent = lesson.title
    byId('lead').textContent = lesson.lead
    download.hidden = lesson.key !== 'open' || step !== 0
    byId('tip').textContent = lesson.tip
    const modeHelp = byId('modeHelp')
    if (modeHelp) modeHelp.hidden = lesson.key !== 'open'
    byId('cardHelp').hidden = !['rule','inbox','replay'].includes(lesson.key)
    buttons.forEach((btn, i) => {
      const [name, copy] = lesson.steps[i]
      btn.querySelector('strong').textContent = name
      const body = btn.querySelector('span span')
      body.textContent = copy
      body.hidden = i !== step
      btn.setAttribute('aria-pressed', String(i === step))
    })
    setPhoto()
    byId('previous').disabled = !topic && !step
    byId('chapter').textContent = (step + 1) + ' / 3'
    byId('next').firstElementChild.textContent = step !== 2 ? '下一步'
      : topic < count - 1 ? '下一節 · ' + window.lessons[topic+1].name : '回到第一步'
    byId('announce').textContent = lesson.title + '，步驟 ' + (step + 1) + '，' + lesson.steps[step][0] + '。' + lesson.steps[step][1]
  }
  function turn(forward) {
    const offset = topic * 3 + step + (forward ? 1 : -1)
    if (offset >= 0) go(Math.floor(offset / 3) % count, offset % 3)
  }
  byId('next').onclick = () => turn(true)
  byId('previous').onclick = () => turn(false)
  byId('restart').onclick = () => window.scrollTo({top:0, behavior:'instant'})
  byId('topicChoice').onchange = e => { location.hash = e.target.value }
  const zoom = byId('zoom')
  const centerZoom = () => {
    if (!zoom.open) return
    const region = zoom.querySelector('.zoomScroll')
    const marker = zoom.querySelector('.pointer').getBoundingClientRect()
    const area = region.getBoundingClientRect()
    region.scrollLeft += marker.x + marker.width / 2 - area.x - area.width / 2
    region.scrollTop += marker.y + marker.height / 2 - area.y - area.height / 2
  }
  function resizeZoom(large) {
    zoom.classList.toggle('large', large)
    byId('zoomScale').textContent = large ? '顯示全圖' : '放大重點'
    requestAnimationFrame(centerZoom)
  }
  const enlarge = () => {
    const img = byId('zoomImage')
    img.onload = centerZoom
    img.alt = byId('screen').alt
    img.src = byId('screen').src
    byId('zoomText').textContent = current().steps[step][0]
    zoom.showModal()
    resizeZoom(true)
  }
  byId('openPhoto').onclick = byId('enlarge').onclick = enlarge
  byId('zoomClose').onclick = () => zoom.close()
  byId('zoomScale').onclick = () => resizeZoom(!zoom.classList.contains('large'))
  zoom.addEventListener('click', e => { if (e.target === zoom) zoom.close() })
  window.addEventListener('resize', centerZoom)
  document.addEventListener('keydown', e => {
    if (zoom.open || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey ||
        e.target.closest('input,select,textarea,details')) return
    if (['ArrowLeft','ArrowRight'].includes(e.key)) {
      e.preventDefault()
      turn(e.key === 'ArrowRight')
    }
  })
  function applyTheme(mode) {
    root.dataset.theme = mode
    document.querySelector('.theme input[value="' + mode + '"]').checked = true
    document.querySelector('meta[name="theme-color"]').content = mode === 'light' ? '#f6f8fb' : '#070a0f'
    document.querySelectorAll('a[href^="index.html"]').forEach(link => {
      link.href = 'index.html?theme=' + mode + link.hash
    })
  }
  document.querySelector('.theme').addEventListener('change', e => {
    const mode = e.target.value
    applyTheme(mode)
    setPhoto()
    try { localStorage.setItem('super-powers-site-theme', mode) } catch {}
  })
  applyTheme(root.dataset.theme)
  window.addEventListener('hashchange', () => {
    if (zoom.open) zoom.close()
    if (location.hash !== '#lesson') read()
  })
  read(false)
})()
