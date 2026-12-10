// The page side of what this Dopame edition adds to Jellyfin (the backend side is src/features.ts):
//
//   1. Sample library and local folders: one button adds the bundled sample film as a library (in the
//      first-run wizard and in the Dopame tools dialog); Jellyfin's folder dialog lists the user's
//      Videos / Music / Pictures / Downloads folders and the sample library first.
//   2. Snapshot: a camera button in the video player and on a film's page saves the current frame as a
//      PNG in Pictures/Jellyfin.
//   3. Clip export: a scissors button on a film's page saves a part of it, without re-encoding, in
//      Videos/Jellyfin Clips.
//   4. Library list export: the Dopame tools dialog saves the list of all items as CSV or Markdown in
//      Downloads.
//
// Everything here is added next to jellyfin-web's own controls, with native buttons and inputs that
// carry text or an aria-label, so it can be operated by keyboard and read by the system agent.
import { filmTime } from './film.js'
import { L, AppError, client, jf, own, toast, currentItemId, signedIn, sleep } from './api.js'

// ---------------------------------------------------------------- what the features do

/** Adds the bundled sample film as a "Movies" library, unless a library already has that folder. */
export async function addSampleLibrary(name) {
  await client()
  const { places } = await own('/acde/places')
  const sample = places.find((p) => p.id === 'sample-movies')
  if (!sample || !sample.exists) throw new AppError('no_sample', 'the sample library is missing from the app data folder')
  const folders = (await jf('GET', 'Library/VirtualFolders')) || []
  const have = folders.find((f) => (f.Locations || []).includes(sample.path))
  if (have) return { added: false, name: have.Name, path: sample.path }
  const used = new Set(folders.map((f) => f.Name))
  let libName = name || L('Sample Movies', '示例电影')
  for (let i = 2; used.has(libName); i++) libName = `${name || L('Sample Movies', '示例电影')} ${i}`
  await jf('POST', 'Library/VirtualFolders', { LibraryOptions: { PathInfos: [{ Path: sample.path }] } }, { name: libName, collectionType: 'movies', refreshLibrary: true })
  return { added: true, name: libName, path: sample.path }
}

export async function saveSnapshot(itemId, positionSeconds) {
  const r = await own('/acde/snapshot', { itemId, positionSeconds })
  return r
}

export async function exportClip(itemId, startSeconds, endSeconds) {
  return own('/acde/clip', { itemId, startSeconds, endSeconds })
}

export async function exportLibraryList(format) {
  return own('/acde/export', { format: format === 'md' ? 'md' : 'csv' })
}

// ---------------------------------------------------------------- small UI kit

const fileName = (p) => String(p).split('/').pop()

function report(promise, done) {
  return promise.then(
    (r) => {
      toast(done(r))
      return r
    },
    (e) => {
      toast(L('Failed: ', '失败：') + (e && e.message ? e.message : e), true)
    },
  )
}

function iconButton(className, icon, label, onClick) {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = className
  b.title = label
  b.setAttribute('aria-label', label)
  b.dataset.acde = '1'
  const i = document.createElement('span')
  i.className = `material-icons ${icon}`
  i.setAttribute('aria-hidden', 'true')
  b.append(i)
  b.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    onClick(b)
  })
  return b
}

function detailButton(cls, icon, label, onClick) {
  // the same structure as jellyfin-web's own buttons on an item's page
  const b = document.createElement('button')
  b.type = 'button'
  b.className = `button-flat detailButton emby-button ${cls}`
  b.title = label
  b.setAttribute('aria-label', label)
  b.dataset.acde = '1'
  const c = document.createElement('div')
  c.className = 'detailButton-content'
  const i = document.createElement('span')
  i.className = `material-icons detailButton-icon ${icon}`
  i.setAttribute('aria-hidden', 'true')
  c.append(i)
  b.append(c)
  b.addEventListener('click', () => onClick(b))
  return b
}

let openDialog
/** A modal dialog made of plain elements (the runtime has no top layer, so it is a fixed, high layer). */
function dialog(title, build) {
  if (openDialog) openDialog.close()
  const back = document.createElement('div')
  back.className = 'acde-dialog-back'
  back.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;z-index:2147483500;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center'
  const box = document.createElement('div')
  box.setAttribute('role', 'dialog')
  box.setAttribute('aria-modal', 'true')
  box.setAttribute('aria-label', title)
  box.style.cssText = 'background:#202020;color:#eee;border-radius:10px;padding:20px 24px;min-width:320px;max-width:min(560px,90vw);max-height:86vh;overflow:auto;font:15px/1.6 system-ui,sans-serif;box-shadow:0 8px 40px rgba(0,0,0,.6)'
  const h = document.createElement('h2')
  h.textContent = title
  h.style.cssText = 'margin:0 0 12px;font-size:20px;font-weight:600'
  box.append(h)
  const previous = document.activeElement
  const api = {
    box,
    close() {
      back.remove()
      document.removeEventListener('keydown', onKey, true)
      openDialog = undefined
      if (previous && previous.focus) previous.focus()
    },
  }
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      api.close()
    }
  }
  document.addEventListener('keydown', onKey, true)
  back.addEventListener('click', (e) => e.target === back && api.close())
  build(box, api)
  back.append(box)
  document.body.append(back)
  openDialog = api
  const first = box.querySelector('input, button')
  if (first) first.focus()
  return api
}

function textButton(label, onClick, primary) {
  const b = document.createElement('button')
  b.type = 'button'
  b.textContent = label
  b.style.cssText = `display:block;width:100%;margin:8px 0 0;padding:10px 14px;border:0;border-radius:6px;font:inherit;text-align:left;cursor:pointer;color:#fff;background:${primary ? '#00a4dc' : '#3a3a3a'}`
  b.addEventListener('click', () => onClick(b))
  return b
}

function note(text) {
  const p = document.createElement('p')
  p.textContent = text
  p.style.cssText = 'margin:6px 0;color:#b8b8b8;font-size:13px'
  return p
}

/** "1:23", "83" or "1:02:03" to seconds; NaN when it is none of these. */
export function parseTime(text) {
  const parts = String(text).trim().split(':').map((x) => x.trim())
  if (!parts.length || parts.length > 3 || parts.some((x) => !/^\d+(\.\d+)?$/.test(x))) return NaN
  return parts.reduce((sum, x) => sum * 60 + Number(x), 0)
}

const fmtTime = (s) => {
  s = Math.max(0, Math.floor(s))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60
  return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(sec).padStart(2, '0')
}

// ---------------------------------------------------------------- dialogs

function snapshotNow(itemId) {
  const v = document.querySelector('video')
  const playing = v && currentItemId() === itemId && Number.isFinite(v.currentTime)
  const at = playing ? filmTime(v) : 0
  return report(saveSnapshot(itemId, at), (r) => L(`Snapshot saved: Pictures/Jellyfin/${fileName(r.file)}`, `截图已保存：图片/Jellyfin/${fileName(r.file)}`))
}

async function clipDialog(itemId) {
  let duration = 0
  try {
    const api = await client()
    const it = await jf('GET', `Items/${itemId}`, undefined, { userId: api.getCurrentUserId() })
    duration = (it.RunTimeTicks || 0) / 1e7
  } catch {}
  const v = document.querySelector('video')
  const from = v && currentItemId() === itemId ? Math.floor(filmTime(v)) : 0
  const to = duration ? Math.min(duration, from + 30) : from + 30
  dialog(L('Export clip', '导出片段'), (box, dlg) => {
    box.append(note(L('Saves a part of this video to Videos/Jellyfin Clips without re-encoding. Times are seconds or m:ss.', '把视频的一段原样（不重新编码）保存到 视频/Jellyfin Clips。时间可写秒数或 分:秒。')))
    const field = (labelText, value, id) => {
      const wrap = document.createElement('label')
      wrap.style.cssText = 'display:block;margin:10px 0 0'
      wrap.textContent = labelText
      const input = document.createElement('input')
      input.type = 'text'
      input.id = id
      input.value = value
      input.setAttribute('inputmode', 'numeric')
      input.style.cssText = 'display:block;width:100%;box-sizing:border-box;margin-top:4px;padding:8px 10px;border-radius:6px;border:1px solid #555;background:#111;color:#fff;font:inherit'
      wrap.append(input)
      box.append(wrap)
      return input
    }
    const start = field(L('Start', '开始时间'), fmtTime(from), 'acde-clip-start')
    const end = field(L('End', '结束时间') + (duration ? L(` (the video is ${fmtTime(duration)} long)`, `（全片 ${fmtTime(duration)}）`) : ''), fmtTime(to), 'acde-clip-end')
    const msg = document.createElement('p')
    msg.setAttribute('role', 'alert')
    msg.style.cssText = 'margin:8px 0 0;color:#ff8a80;min-height:1.4em'
    box.append(msg)
    box.append(
      textButton(L('Export', '导出'), (b) => {
        const s = parseTime(start.value), e = parseTime(end.value)
        if (!Number.isFinite(s) || !Number.isFinite(e)) return (msg.textContent = L('Write a time as seconds or m:ss.', '时间请写秒数或 分:秒。'))
        if (e - s < 0.5) return (msg.textContent = L('The end must be after the start.', '结束时间要晚于开始时间。'))
        b.disabled = true
        msg.style.color = '#b8b8b8'
        msg.textContent = L('Exporting…', '正在导出…')
        exportClip(itemId, s, e).then(
          (r) => {
            dlg.close()
            toast(L(`Clip saved: Videos/Jellyfin Clips/${fileName(r.file)}`, `片段已保存：视频/Jellyfin Clips/${fileName(r.file)}`))
          },
          (err) => {
            b.disabled = false
            msg.style.color = '#ff8a80'
            msg.textContent = L('Failed: ', '失败：') + err.message
          },
        )
      }, true),
    )
    box.append(textButton(L('Cancel', '取消'), () => dlg.close()))
  })
}

function toolsDialog() {
  dialog(L('Dopame tools', 'Dopame 工具'), (box, dlg) => {
    box.append(note(L('Functions this Dopame edition adds to Jellyfin.', '这是 Dopame 版 Jellyfin 新增的功能。')))
    box.append(
      textButton(L('Export the library list as CSV (to Downloads)', '导出片库清单为 CSV（保存到“下载”）'), () => {
        dlg.close()
        report(exportLibraryList('csv'), (r) => L(`Library list saved: Downloads/${fileName(r.file)} (${r.items} item${r.items === 1 ? "" : "s"})`, `片库清单已保存：下载/${fileName(r.file)}（${r.items} 项）`))
      }),
    )
    box.append(
      textButton(L('Export the library list as Markdown (to Downloads)', '导出片库清单为 Markdown（保存到“下载”）'), () => {
        dlg.close()
        report(exportLibraryList('md'), (r) => L(`Library list saved: Downloads/${fileName(r.file)} (${r.items} item${r.items === 1 ? "" : "s"})`, `片库清单已保存：下载/${fileName(r.file)}（${r.items} 项）`))
      }),
    )
    box.append(
      textButton(L('Add the bundled sample film as a library', '把自带的示例电影添加为媒体库'), () => {
        dlg.close()
        report(addSampleLibrary(), (r) => (r.added ? L(`Library “${r.name}” added; it is being scanned.`, `已添加媒体库“${r.name}”，正在扫描。`) : L(`The sample film is already in the library “${r.name}”.`, `示例电影已在媒体库“${r.name}”中。`)))
      }),
    )
    box.append(note(L('On a film’s page: the camera button saves a snapshot, the scissors button exports a clip. While a film plays, the camera button is in the player bar.', '在影片页面：相机按钮保存截图，剪刀按钮导出片段。播放时，相机按钮在播放控制条上。')))
    box.append(textButton(L('Close', '关闭'), () => dlg.close()))
  })
}

// ---------------------------------------------------------------- putting the controls on the page

function place() {
  // the tools button: a round button at the bottom right of every signed-in page. (jellyfin-web's
  // header is drawn by React, which owns its children, so the button is kept outside of it.)
  let fab = document.getElementById('acde-tools-button')
  const wanted = signedIn() && !location.hash.startsWith('#/video') && !location.hash.startsWith('#/wizard')
  if (wanted && !fab) {
    fab = iconButton('acdeToolsButton', 'build', L('Dopame tools', 'Dopame 工具'), toolsDialog)
    fab.id = 'acde-tools-button'
    fab.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:1200;width:48px;height:48px;border-radius:50%;border:0;background:#00a4dc;color:#fff;display:flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.5);font-size:24px'
    document.body.append(fab)
  } else if (!wanted && fab) {
    fab.remove()
  }

  // an item's page: snapshot and clip, before "More"
  for (const bar of document.querySelectorAll('.mainDetailButtons')) {
    const page = bar.closest('.page, .mainAnimatedPage')
    if (page && page.classList.contains('hide')) continue
    if (bar.querySelector('.acdeClipButton')) continue
    const id = currentItemIdFromHash()
    if (!id || !bar.querySelector('.btnPlay:not(.hide)')) continue
    const more = bar.querySelector('.btnMoreCommands')
    bar.insertBefore(detailButton('acdeSnapshotButton', 'photo_camera', L('Save snapshot', '保存截图'), () => snapshotNow(currentItemIdFromHash())), more || null)
    bar.insertBefore(detailButton('acdeClipButton', 'content_cut', L('Export clip', '导出片段'), () => clipDialog(currentItemIdFromHash())), more || null)
  }

  // the video player's bar: snapshot
  const osd = document.querySelector('.videoOsdBottom .buttons')
  if (osd && !osd.querySelector('.acdeOsdSnapshot')) {
    const b = iconButton('paper-icon-button-light acdeOsdSnapshot', 'photo_camera', L('Save snapshot', '保存截图'), () => {
      const id = currentItemId()
      if (id) snapshotNow(id)
    })
    const settings = osd.querySelector('.btnVideoOsdSettings')
    osd.insertBefore(b, settings || null)
  }

  // the first-run wizard's library step: one button for the sample library
  const onWizardLibrary = location.hash.startsWith('#/wizard/library')
  let w = document.getElementById('acde-wizard-sample')
  if (onWizardLibrary && !w) {
    w = document.createElement('div')
    w.id = 'acde-wizard-sample'
    w.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:1000;padding:12px 16px;background:#1c1c1c;border-top:1px solid #333;display:flex;gap:12px;align-items:center;justify-content:center;flex-wrap:wrap;font:14px/1.5 system-ui,sans-serif;color:#ddd'
    const text = document.createElement('span')
    text.textContent = L('No media on this machine yet? The app comes with a short sample film.', '这台机器上还没有影片？应用自带一部示例短片。')
    const b = document.createElement('button')
    b.type = 'button'
    b.id = 'acde-add-sample'
    b.textContent = L('Add the sample library', '添加示例片库')
    b.style.cssText = 'padding:8px 16px;border:0;border-radius:6px;background:#00a4dc;color:#fff;font:inherit;cursor:pointer'
    b.addEventListener('click', () => {
      b.disabled = true
      report(addSampleLibrary(), (r) => (r.added ? L(`Library “${r.name}” added.`, `已添加媒体库“${r.name}”。`) : L(`Already added as “${r.name}”.`, `已添加过，媒体库名为“${r.name}”。`))).then(() => {
        b.disabled = false
        text.textContent = L('The sample library is added. Choose Next to go on.', '示例片库已添加，点“下一个”继续。')
        // jellyfin-web fills its own list on this page when the page is shown: tell it to do so again
        for (const page of document.querySelectorAll('.mediaLibraryPage, #wizardLibraryPage, #mediaLibraryPage')) {
          if (!page.classList.contains('hide')) page.dispatchEvent(new CustomEvent('pageshow', { bubbles: true, detail: {} }))
        }
      })
    })
    w.append(text, b)
    document.body.append(w)
  } else if (!onWizardLibrary && w) {
    w.remove()
  }
}

function currentItemIdFromHash() {
  const m = /[?&]id=([0-9a-fA-F-]{32,36})/.exec(location.hash)
  return m && location.hash.startsWith('#/details') ? m[1] : ''
}

// jellyfin-web downloads by pressing an <a download> it has just made; a Dopame window has no download
// manager, so that does nothing. Here the backend puts a copy of the file in Downloads instead.
const pressLink = HTMLAnchorElement.prototype.click
HTMLAnchorElement.prototype.click = function () {
  const m = this.hasAttribute('download') && /\/Items\/([0-9a-f-]{32,36})\/Download/i.exec(this.getAttribute('href') || '')
  if (!m) return pressLink.call(this)
  toast(L('Saving to Downloads…', '正在保存到“下载”…'))
  report(own('/acde/download', { itemId: m[1] }), (r) => L('Saved to Downloads: ', '已保存到“下载”：') + fileName(r.file))
}

let pending = false
function schedule() {
  if (pending) return
  pending = true
  setTimeout(() => {
    pending = false
    try {
      place()
    } catch (e) {
      console.warn('[jellyfin-app] features:', e)
    }
  }, 200)
}

new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true })
window.addEventListener('hashchange', schedule)
schedule()

export { signedIn }
