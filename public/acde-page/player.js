// Keeps the video player usable for someone who cannot hover: a screen reader user, or the system agent.
//
// jellyfin-web hides the player's controls three seconds after the mouse last moved, playing or paused,
// and shows them again on a mouse move. Hidden controls are of no use to a reader of the page: it finds
// no button to press. Two things here:
//   - while the film is paused the controls stay on the screen;
//   - the picture itself is a named button. Pressing it does what a click on the picture already does in
//     jellyfin-web (pause or resume, and show the controls); the name says so.
import { L } from './api.js'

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
  if (v && v.paused && !v.ended) wake()
}

export function startPlayer() {
  setInterval(tick, 1000)
}
