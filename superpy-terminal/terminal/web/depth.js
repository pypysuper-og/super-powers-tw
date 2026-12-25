import { fmt } from './ui.js'

// Only the two public depth columns are painted. Prices, order balances and
// hit targets stay in the same DOM rows, even during a resize or context loss.
export function depthPainter(grid, rows) {
  const columns = rows.flatMap(({ bid, ask }) => [bid, ask])
  for (const el of columns) {
    el.bid = el.classList.contains('bid')
    el.label = el.bid ? '委買量' : '委賣量'
    el.setAttribute('role', 'img')
    el.setAttribute('aria-label', el.label + ' 無')
    const span = document.createElement('span')
    el.number = document.createTextNode('')
    span.append(el.number)
    el.append(span)
    el.bar = 0
  }

  const canvas = document.createElement('canvas')
  canvas.setAttribute('aria-hidden', 'true')
  const contrast = matchMedia('(forced-colors: active)')
  let ctx, scale = 0, observer, resolution

  function dom(el) {
    el.style.backgroundSize = el.bar / 10 + '% 100%'
  }
  function fallback() {
    scale = 0
    observer?.disconnect()
    resolution?.removeEventListener('change', layout)
    window.removeEventListener('palettechange', layout)
    contrast.removeEventListener('change', layout)
    canvas.remove()
    grid.classList.remove('painted')
    columns.forEach(dom)
  }

  function paint(el) {
    const { x, y, w, h, ink, shade, padding } = el.box
    ctx.clearRect(x, y, w, h)
    if (!el.size) return
    const width = Math.round(w * el.bar / 1000)
    ctx.fillStyle = shade
    ctx.fillRect(el.bid ? x + w - width : x, y, width, h)
    ctx.textAlign = el.bid ? 'right' : 'left'
    ctx.fillStyle = ink
    ctx.fillText(el.number.data, el.bid ? x + w - padding : x + padding, y + h / 2, w - padding)
  }

  // Only measure on invalidation. Snap edges in viewport coordinates before
  // subtracting the origin, also when the grid starts on a half device pixel.
  function layout() {
    if (!canvas.isConnected) return
    try {
      if (contrast.matches) return fallback()
      const bounds = canvas.getBoundingClientRect()
      if (!bounds.width || !bounds.height) return
      scale = window.devicePixelRatio
      const left = Math.round(bounds.left * scale), top = Math.round(bounds.top * scale)
      canvas.width = Math.round(bounds.right * scale) - left
      canvas.height = Math.round(bounds.bottom * scale) - top
      const font = getComputedStyle(columns[0])
      ctx.font = font.fontWeight + ' ' + parseFloat(font.fontSize) * scale + 'px ' + font.fontFamily
      ctx.textBaseline = 'middle'
      for (const el of columns) {
        const rect = el.getBoundingClientRect()
        const css = getComputedStyle(el)
        const x = Math.round(rect.left * scale) - left
        const y = Math.round(rect.top * scale) - top
        el.box = {
          x, y,
          w: Math.round(rect.right * scale) - left - x,
          h: Math.round(rect.bottom * scale) - top - y,
          padding: Math.round(parseFloat(el.bid ? css.paddingRight : css.paddingLeft) * scale),
          ink: css.color, shade: css.getPropertyValue('--shade').trim(),
        }
        paint(el)
      }
      grid.classList.add('painted')
      resolution?.removeEventListener('change', layout)
      resolution = matchMedia('(resolution: ' + scale + 'dppx)')
      resolution.addEventListener('change', layout)
    } catch {
      fallback()
    }
  }

  try {
    ctx = !contrast.matches && canvas.getContext('2d')
    if (ctx) {
      grid.append(canvas)
      canvas.addEventListener('contextlost', fallback, { once: true })
      observer = new ResizeObserver(layout)
      observer.observe(canvas)
      window.addEventListener('palettechange', layout)
      contrast.addEventListener('change', layout)
      document.fonts.ready.then(layout)
    }
  } catch {
    fallback()
  }

  function volume(el, n, max) {
    if (el.size === n && (!n || el.maximum === max)) return
    const width = n ? Math.round(1000 * n / max) : 0
    el.maximum = max
    if (el.size !== n) {
      el.size = n
      el.number.data = n ? fmt(n) : ''
      el.setAttribute('aria-label', el.label + (n ? ' ' + el.number.data + ' 張' : ' 無'))
    } else if (width === el.bar) return
    el.bar = width
    if (!scale) return dom(el)
    try {
      paint(el)
    } catch {
      fallback()
    }
  }

  return (bids, asks, max) => {
    // A DPI change can leave the CSS viewport unchanged and emit no resize.
    if (scale && scale !== window.devicePixelRatio) layout()
    for (const { bid, ask, px } of rows) {
      volume(bid, bids.get(px), max)
      volume(ask, asks.get(px), max)
    }
  }
}
