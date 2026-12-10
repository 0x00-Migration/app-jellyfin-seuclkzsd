// Shared helpers of the adapter's page scripts.

/** True when the page is shown in Chinese (jellyfin-web sets <html lang>; before that, the system language). */
export function isZh() {
  const lang = document.documentElement.lang || navigator.language || 'en'
  return lang.toLowerCase().startsWith('zh')
}

/** Picks the text for the display language. */
export const L = (en, zh) => (isZh() ? zh : en)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export class AppError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

/** Resolves when the bundled Jellyfin server answers; rejects when it did not start. */
export async function serverReady(timeoutMs = 180000) {
  const t0 = Date.now()
  for (;;) {
    let s
    try {
      s = await (await fetch('/acde/status', { cache: 'no-store' })).json()
    } catch {
      s = { state: 'starting' }
    }
    if (s.state === 'ready') return s
    if (s.state === 'stopped') throw new AppError('server_stopped', s.message || 'the Jellyfin server did not start')
    if (Date.now() - t0 > timeoutMs) throw new AppError('server_starting', 'the Jellyfin server is still starting')
    await sleep(500)
  }
}

/** jellyfin-web's API client, once the web client has created it. */
export async function client(timeoutMs = 90000) {
  await serverReady()
  const t0 = Date.now()
  while (!(window.ApiClient && typeof window.ApiClient.getUrl === 'function')) {
    if (Date.now() - t0 > timeoutMs) throw new AppError('client_not_ready', 'the Jellyfin web client did not finish loading')
    await sleep(200)
  }
  return window.ApiClient
}

export function token() {
  try {
    return (window.ApiClient && window.ApiClient.accessToken && window.ApiClient.accessToken()) || ''
  } catch {
    return ''
  }
}

export function signedIn() {
  try {
    return !!(token() && window.ApiClient.getCurrentUserId())
  } catch {
    return false
  }
}

/** A request to Jellyfin's API with the web client's session. Returns parsed JSON, or null for an empty answer. */
export async function jf(method, path, body, query) {
  const api = await client()
  const url = api.getUrl(path, query || {})
  const headers = { accept: 'application/json' }
  const t = token()
  // the same header jellyfin-web sends; it also names this client to the server
  headers.authorization = `MediaBrowser Client="Jellyfin Web", Device="Dopame", DeviceId="${api.deviceId()}", Version="${api.appVersion()}"${t ? `, Token="${t}"` : ''}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const r = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await r.text()
  if (!r.ok) {
    const code = r.status === 401 ? 'not_signed_in' : r.status === 403 ? 'forbidden' : r.status === 404 ? 'not_found' : 'jellyfin_error'
    throw new AppError(code, `Jellyfin answered ${r.status} for ${method} ${path}${text ? ': ' + text.slice(0, 200) : ''}`)
  }
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/** A request to the adapter's own backend routes (/acde/...). */
export async function own(path, body) {
  await serverReady()
  const r = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', 'x-emby-token': token() },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  let data
  try {
    data = await r.json()
  } catch {
    data = {}
  }
  if (!r.ok || data.error) throw new AppError((data.error && data.error.code) || 'failed', (data.error && data.error.message) || `the app's backend answered ${r.status}`)
  return data
}

let toastBox
/** A short message at the bottom of the window, announced to assistive tools. */
export function toast(text, isError) {
  if (!toastBox) {
    toastBox = document.createElement('div')
    toastBox.id = 'acde-toasts'
    toastBox.setAttribute('role', 'status')
    toastBox.setAttribute('aria-live', 'polite')
    toastBox.style.cssText = 'position:fixed;left:0;right:0;bottom:84px;z-index:2147483600;display:flex;flex-direction:column;align-items:center;gap:8px;pointer-events:none'
    document.body.append(toastBox)
  }
  const item = document.createElement('div')
  item.className = 'acde-toast'
  item.textContent = text
  item.style.cssText = `max-width:80%;padding:10px 18px;border-radius:8px;font:14px/1.5 system-ui,sans-serif;color:#fff;background:${isError ? '#b3261e' : '#202020'};box-shadow:0 2px 12px rgba(0,0,0,.5);pointer-events:auto;white-space:pre-wrap;word-break:break-word`
  toastBox.append(item)
  setTimeout(() => item.remove(), isError ? 9000 : 6000)
  return item
}

/** The id of the item the page is about: the playing video, else the details page's item. */
export function currentItemId() {
  const v = document.querySelector('video.htmlvideoplayer, video')
  const src = v && (v.currentSrc || v.src || '')
  // a large file plays from /acde/window.mp4?itemId=… (src/features.ts, sections)
  let m = /\/Videos\/([0-9a-fA-F-]{32,36})\//.exec(src || '') || /\/acde\/window\.mp4\?itemId=([0-9a-fA-F-]{32,36})/.exec(src || '')
  if (m) return m[1]
  m = /[?&]id=([0-9a-fA-F-]{32,36})/.exec(location.hash)
  return m ? m[1] : ''
}

export { sleep }
