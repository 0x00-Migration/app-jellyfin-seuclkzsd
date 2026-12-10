// Keeps the video player usable for someone who cannot hover: a screen reader user, or the system agent.
//
// jellyfin-web hides the player's controls three seconds after the mouse last moved, playing or paused,
// and shows them again on a mouse move. Hidden controls are of no use to a reader of the page: it finds
// no button to press. Two things here:
//   - while the film is paused the controls stay on the screen;
//   - the picture itself is a named button. Pressing it does what a click on the picture already does in
//     jellyfin-web (pause or resume, and show the controls); the name says so;
//   - while paused, a small "jump to time" box (on the left, under the title: a window wider than the
//     screen is cut off on the right): the progress slider can only be dragged or clicked at a
//     point, which someone who works by named elements (not by pixel) cannot do.
import { L } from './api.js'
import { section, filmTime, seekFilm } from './film.js'

const page = () => {
  const el = document.getElementById('videoOsdPage')
  return el && !el.classList.contains('hide') && el.offsetParent !== null ? el : null
}
const video = () => document.querySelector('video.htmlvideoplayer, .videoPlayerContainer video')

// jellyfin-web shows its controls on a mouse move of ten pixels or more
let flip = false
function wake() {
  flip = !flip
  const init = { bubbles: true, pointerType: 'mouse', screenX: flip ? 40 : 80, screenY: flip ? 40 : 80, clientX: flip ? 40 : 80, clientY: flip ? 40 : 80 }
  try {
    document.dispatchEvent(window.PointerEvent ? new PointerEvent('pointermove', init) : new MouseEvent('mousemove', init))
  } catch (e) {}
}

// "70", "1:10" or "0:01:10" -> seconds
function seconds(text) {
  const parts = String(text).trim().split(':').map((x) => x.trim())
  if (!parts.length || parts.length > 3 || parts.some((x) => !/^\d+(\.\d+)?$/.test(x))) return NaN
  return parts.reduce((sum, x) => sum * 60 + Number(x), 0)
}
const clock = (t) => Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0')

function seekBox(view) {
  let box = view.querySelector('.acdeSeek')
  if (box) return box
  box = document.createElement('form')
  box.className = 'acdeSeek'
  box.style.cssText = 'position:fixed;z-index:1;top:4.5em;left:1em;display:none;gap:.5em;align-items:center;padding:.5em .7em;border-radius:.4em;background:rgba(0,0,0,.7);color:#fff;font-size:90%'
  const label = L('Jump to time (seconds, or min:sec)', '跳到时间（秒，或 分:秒）')
  const input = document.createElement('input')
  input.type = 'text'
  input.setAttribute('aria-label', label)
  input.placeholder = label
  input.autocomplete = 'off'
  input.style.cssText = 'width:13em;padding:.3em .5em;border-radius:.3em;border:1px solid #888;background:#111;color:#fff'
  const go = document.createElement('button')
  go.type = 'button'
  go.textContent = L('Jump', '跳转')
  go.style.cssText = 'padding:.3em .9em;border-radius:.3em;border:0;background:#00a4dc;color:#fff;cursor:pointer'
  const said = document.createElement('span')
  said.setAttribute('role', 'status')
  box.append(input, go, said)
  const jump = (e) => {
    if (e) e.preventDefault()
    const v = video()
    const at = seconds(input.value)
    if (!v || !Number.isFinite(at)) {
      said.textContent = L('Write seconds, or min:sec', '请写秒数，或 分:秒')
      return
    }
    let to
    try {
      to = seekFilm(v, at)
    } catch (e) {
      said.textContent = String(e.message || e)
      return
    }
    said.textContent = L('Now at ', '已跳到 ') + clock(to)
  }
  // the button and Enter each jump by themselves: Dopame's renderer does not submit a form on a button press
  box.addEventListener('submit', jump)
  go.addEventListener('click', jump)
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') jump(e)
  })
  // what is typed or pressed here is not a player shortcut or a press on the picture
  for (const type of ['keydown', 'keyup', 'keypress', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click'])
    box.addEventListener(type, (e) => e.stopPropagation())
  view.insertBefore(box, view.firstChild)
  return box
}

function tick() {
  const view = page()
  if (!view) return
  const v = video()
  let hot = view.querySelector('.acdePicture')
  if (!hot) {
    hot = document.createElement('div')
    hot.className = 'acdePicture'
    hot.setAttribute('role', 'button')
    hot.tabIndex = -1
    // the middle of the picture, clear of the title bar above and the controls below
    // above the video: Dopame's renderer paints the fixed video layer over this page's ordinary content
    hot.style.cssText = 'position:fixed;z-index:1;left:20%;right:20%;top:25%;bottom:35%;background:transparent'
    view.insertBefore(hot, view.firstChild)
  }
  const paused = !v || v.paused
  const name = paused
    ? L('Picture (paused): press to resume', '画面（已暂停）：点击继续播放')
    : L('Picture (playing): press to pause and show the controls', '画面（播放中）：点击暂停并显示播放控件')
  if (hot.getAttribute('aria-label') !== name) hot.setAttribute('aria-label', name)
  const box = seekBox(view)
  const show = v && v.paused && !v.ended ? 'flex' : 'none'
  if (box.style.display !== show) box.style.display = show
  if (v && v.paused && !v.ended) wake()
}

// The page has no Fullscreen API, so the player's fullscreen button did nothing. The window itself can go
// full screen: the button (and Escape, to leave) ask the window for that.
async function fullscreen() {
  let win
  try {
    win = (await import('acde:window')).window
  } catch (e) {
    return
  }
  if (!win || typeof win.requestState !== 'function') return
  // the window's own state property is not kept up to date in the page, so remember what was asked
  let full = false
  const toggle = () => {
    full = !full
    win.requestState(full ? 'fullscreen' : 'normal')
  }
  document.addEventListener(
    'click',
    (e) => {
      if (!e.target || !e.target.closest || !e.target.closest('.btnFullscreen')) return
      e.preventDefault()
      e.stopImmediatePropagation()
      toggle()
    },
    true,
  )
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Escape' || !full) return
      e.preventDefault()
      e.stopImmediatePropagation()
      toggle()
    },
    true,
  )
  // leaving the player leaves full screen
  setInterval(() => {
    if (full && !page()) toggle()
  }, 1000)
}

// A large file plays a section at a time. Just before the section in hand runs out, ask for the one after
// it, so the film goes on (with a short pause) instead of stopping as if it had ended.
let asked = ''
function nextSection() {
  const v = video()
  const s = v && section(v)
  if (!s || v.paused || !Number.isFinite(v.duration) || v.duration < 2) return
  const end = s.start + v.duration
  if (v.currentTime < v.duration - 0.6 || end >= s.total - 1.5) return
  if (asked === v.currentSrc) return
  asked = v.currentSrc
  try {
    seekFilm(v, Math.min(filmTime(v) + 0.6, s.total - 1))
  } catch (e) {
    console.warn('[jellyfin-app] next section:', e)
  }
}

export function startPlayer() {
  setInterval(tick, 1000)
  setInterval(nextSection, 200)
  fullscreen()
}
