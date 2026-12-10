// Names for controls that have none.
//
// jellyfin-web draws many of its buttons as an icon only. Most carry a title or an aria-label, some
// carry neither (the buttons on library and folder rows, the sliders of the player), and then a screen
// reader or the system agent sees "button" and nothing else. This script gives each such control a name:
// from its title, from what its class says it does, or from its icon. It only ever adds an aria-label.
import { isZh } from './api.js'

// by class of the control
const BY_CLASS = [
  ['btnRemovePath', 'Remove folder', '移除文件夹'],
  ['btnAddFolder', 'Add folder', '添加文件夹'],
  ['btnCardMenu', 'More options', '更多选项'],
  ['btnMenu', 'More options', '更多选项'],
  ['listItemButton', 'More options', '更多选项'],
  ['btnCloseDialog', 'Close', '关闭'],
  ['btnCancel', 'Cancel', '取消'],
  ['headerBackButton', 'Back', '返回'],
  ['headerHomeButton', 'Home', '主页'],
  ['mainDrawerButton', 'Menu', '菜单'],
  ['headerCastButton', 'Cast to device', '投放到设备'],
  ['headerSyncButton', 'SyncPlay', '同步播放'],
  ['headerUserButton', 'User menu', '用户菜单'],
  ['headerSearchButton', 'Search', '搜索'],
  ['osdPositionSlider', 'Playback position', '播放进度'],
  ['osdVolumeSlider', 'Volume', '音量'],
  ['nowPlayingPositionSlider', 'Playback position', '播放进度'],
  ['nowPlayingVolumeSlider', 'Volume', '音量'],
  ['btnPause', 'Play or pause', '播放或暂停'],
  ['btnRewind', 'Rewind', '快退'],
  ['btnFastForward', 'Fast forward', '快进'],
  ['btnPreviousTrack', 'Previous', '上一个'],
  ['btnNextTrack', 'Next', '下一个'],
  ['btnMute', 'Mute', '静音'],
  ['btnFullscreen', 'Full screen', '全屏'],
  ['btnVideoOsdSettings', 'Playback settings', '播放设置'],
  ['btnSubtitles', 'Subtitles', '字幕'],
  ['btnAudio', 'Audio track', '音轨'],
  ['btnPip', 'Picture in picture', '画中画'],
  ['btnAirPlay', 'AirPlay', '隔空播放'],
  ['btnUserRating', 'Favorite', '收藏'],
  ['btnRecord', 'Record', '录制'],
]

// by Material icon name (the second class of <span class="material-icons NAME">)
const BY_ICON = {
  add: ['Add', '添加'], add_circle: ['Add', '添加'], arrow_back: ['Back', '返回'], arrow_forward: ['Forward', '前进'],
  cancel: ['Cancel', '取消'], cast: ['Cast to device', '投放到设备'], check: ['Mark played', '标记为已播放'], chevron_left: ['Previous', '上一个'],
  chevron_right: ['Next', '下一个'], clear: ['Clear', '清除'], close: ['Close', '关闭'], closed_caption: ['Subtitles', '字幕'],
  content_cut: ['Export clip', '导出片段'], delete: ['Delete', '删除'], download: ['Download', '下载'], edit: ['Edit', '编辑'],
  expand_less: ['Collapse', '收起'], expand_more: ['Expand', '展开'], favorite: ['Favorite', '收藏'], fast_forward: ['Fast forward', '快进'],
  fast_rewind: ['Rewind', '快退'], filter_list: ['Filter', '筛选'], folder: ['Folder', '文件夹'], fullscreen: ['Full screen', '全屏'],
  fullscreen_exit: ['Exit full screen', '退出全屏'], group: ['SyncPlay', '同步播放'], home: ['Home', '主页'], info: ['Info', '信息'],
  keyboard_arrow_down: ['Expand', '展开'], keyboard_arrow_up: ['Collapse', '收起'], menu: ['Menu', '菜单'], more_horiz: ['More options', '更多选项'],
  more_vert: ['More options', '更多选项'], music_note: ['Audio track', '音轨'], pause: ['Pause', '暂停'], person: ['User menu', '用户菜单'],
  photo_camera: ['Save snapshot', '截图'], play_arrow: ['Play', '播放'], playlist_add: ['Add to playlist', '添加到播放列表'], refresh: ['Refresh', '刷新'],
  remove_circle: ['Remove', '移除'], replay: ['Replay', '重播'], replay_10: ['Back 10 seconds', '后退 10 秒'], forward_30: ['Forward 30 seconds', '前进 30 秒'],
  search: ['Search', '搜索'], settings: ['Settings', '设置'], shuffle: ['Shuffle', '随机播放'], skip_next: ['Next', '下一个'],
  skip_previous: ['Previous', '上一个'], sort: ['Sort', '排序'], sort_by_alpha: ['Sort', '排序'], stop: ['Stop', '停止'],
  view_comfy: ['View', '视图'], volume_off: ['Unmute', '取消静音'], volume_up: ['Mute', '静音'], build: ['Tools', '工具'],
}

const SELECTOR = 'button, [role="button"], a.headerButton, a.paper-icon-button-light, input[type="range"], [is="emby-slider"]'

function hasName(el) {
  if (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby')) return true
  if (el.tagName === 'INPUT') return !!(el.labels && el.labels.length)
  return !!(el.textContent || '').trim()
}

function nameFor(el) {
  const zh = isZh() ? 1 : 0
  const title = el.getAttribute('title')
  if (title) return title
  for (const [cls, en, cn] of BY_CLASS) if (el.classList.contains(cls)) return zh ? cn : en
  const icon = el.querySelector('.material-icons')
  if (icon) {
    const name = [...icon.classList].find((c) => c !== 'material-icons' && BY_ICON[c])
    if (name) return BY_ICON[name][zh]
    const any = [...icon.classList].find((c) => c !== 'material-icons' && /^[a-z0-9_]+$/.test(c))
    if (any) return any.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())
  }
  return ''
}

// A pattern on a number field means nothing in HTML and browsers skip it; Dopame's renderer checks it, so a
// field with pattern="[0-9]*" refuses a value such as 1.5 and its form cannot be saved.
function plainNumbers(root) {
  for (const el of root.querySelectorAll('input[type="number"][pattern]')) el.removeAttribute('pattern')
}

function label(root) {
  const list = root.matches && root.matches(SELECTOR) ? [root] : []
  if (root.querySelectorAll) list.push(...root.querySelectorAll(SELECTOR))
  for (const el of list) {
    // a name this script took from the title follows the title (jellyfin-web changes some: Play / Resume)
    if (el.dataset.acdeNamed === 'title') {
      const title = el.getAttribute('title')
      if (title && el.getAttribute('aria-label') !== title) el.setAttribute('aria-label', title)
      continue
    }
    if (hasName(el)) continue
    const name = nameFor(el)
    if (!name) continue
    el.setAttribute('aria-label', name)
    if (name === el.getAttribute('title')) el.dataset.acdeNamed = 'title'
  }
}

// jellyfin-web hides the real <input type="checkbox"> and draws its own box inside the <label>, so what
// is on the screen is a label with no role and no state. Say on the label that it is a checkbox, and
// whether it is checked; the same for its radio buttons and its switches.
function markToggles(root) {
  const inputs = root.querySelectorAll ? root.querySelectorAll('label input[type="checkbox"], label input[type="radio"]') : []
  for (const input of inputs) {
    const lab = input.closest('label')
    if (!lab) continue
    const role = input.type === 'radio' ? 'radio' : 'checkbox'
    if (lab.getAttribute('role') !== role) lab.setAttribute('role', role)
    const checked = input.checked ? 'true' : 'false'
    if (lab.getAttribute('aria-checked') !== checked) lab.setAttribute('aria-checked', checked)
    if (input.disabled) lab.setAttribute('aria-disabled', 'true')
    else lab.removeAttribute('aria-disabled')
  }
}

let pending = false
function schedule() {
  if (pending) return
  pending = true
  setTimeout(() => {
    pending = false
    label(document.body)
    markToggles(document.body)
    plainNumbers(document.body)
  }, 150)
}

if (document.body) {
  label(document.body)
  markToggles(document.body)
  // a click or a script changed a box: its state is a property, which the observer below does not see
  document.addEventListener('change', schedule, true)
  document.addEventListener('click', schedule, true)
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'title'] })
}
