// A native window has its own loopback origin. The engine broadcasts a
// revision to every window, including newly opened tickets and restored scenes.
import { icon } from './ui.js'

let revision = -1
let palette
export function colors() {
  if (!palette) {
    const style = getComputedStyle(document.documentElement)
    palette = Object.fromEntries(
      ['red', 'green', 'muted', 'line', 'hair', 'axis', 'gold', 'ma', 'ink', 'panel',
        'graph', 'graph-top', 'graph-bottom', 'a', 'b', 'c', 'study-teal', 'on-accent', 'accent']
        .map(key => [key, style.getPropertyValue('--' + key).trim()]),
    )
  }
  return palette
}
export function markTheme() {
  for (const b of document.querySelectorAll('[data-theme-name]'))
    b.setAttribute('aria-pressed', String(b.dataset.themeName === document.documentElement.dataset.theme))
}
export function applyTheme(theme) {
  if (!theme || theme.revision <= revision) return
  revision = theme.revision
  const light = theme.name === 'light'
  document.documentElement.dataset.theme = theme.name
  palette = null
  const button = document.getElementById('themeToggle')
  button.innerHTML = icon(light ? 'moon' : 'sun')
  button.title = light ? '切換至暗色 · 電光藍' : '切換至亮色 · 競速紅'
  button.setAttribute('aria-label', button.title)
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', colors().panel)
  markTheme()
  window.dispatchEvent(new Event('palettechange'))
}
export function bindTheme(cfg, error) {
  applyTheme(cfg.theme)
  let saving = false
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('#themeToggle,[data-theme-name]')
    if (!b || saving) return
    const name = b.dataset.themeName || (document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark')
    saving = true
    try {
      const result = await fetch('/api/theme', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Terminal-Token': cfg.token },
        body: JSON.stringify({ name }),
        signal: AbortSignal.timeout(3500),
      })
      if (!result.ok) throw Error()
      applyTheme(await result.json())
    } catch {
      error('主題未儲存，請確認本機連線', true)
    } finally {
      saving = false
    }
  })
}
