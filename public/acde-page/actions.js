// The operations the system agent (and other agents) can call, declared in acde.config.jsonc under
// "actions" and answered here. Each one does through Jellyfin's API, with the web client's own session,
// what a person does through the pages, so the window shows the result as well.
//
// This module is loaded early (from notice.js), before the Jellyfin server and the web client are up:
// an action called right after the app opens waits for them instead of failing.
import { actions } from 'acde:actions'
import { AppError, client, jf, own, signedIn, sleep, currentItemId } from './api.js'
import { filmTime, filmDuration, seekFilm } from './film.js'
import { addSampleLibrary, saveSnapshot, exportClip, exportLibraryList } from './features.js'

const ok = (output) => ({ ok: true, output })
const fail = (code, message) => ({ error: { code, message } })

// An action may arrive the moment the app opens (the system starts the app to deliver it), while the web
// client is still restoring the last session: answering then would say "nobody is signed in" to someone
// who is. Wait until the client has either a session or a first page on the screen (the wizard, the
// sign-in page): by then it has decided.
let isSettled = false
async function settled() {
  if (isSettled) return
  await client()
  const t0 = Date.now()
  while (Date.now() - t0 < 30000) {
    if (signedIn() || document.querySelector('.mainAnimatedPage:not(.hide), .page:not(.hide)')) break
    await sleep(200)
  }
  isSettled = true
}

function handle(name, fn) {
  actions.handle(name, async (args, call) => {
    try {
      await settled()
      return ok(await fn(args || {}, call))
    } catch (e) {
      if (e instanceof AppError) return fail(e.code, e.message)
      return fail('failed', String((e && e.message) || e))
    }
  })
}

const str = (v, name, { required = true, max = 200 } = {}) => {
  if (v === undefined || v === null || v === '') {
    if (required) throw new AppError('bad_argument', `${name} is required`)
    return ''
  }
  if (typeof v !== 'string' || v.length > max) throw new AppError('bad_argument', `${name} must be a string of at most ${max} characters`)
  return v
}
const numArg = (v, name, { required = false, min = 0, max = 1e7 } = {}) => {
  if (v === undefined || v === null) {
    if (required) throw new AppError('bad_argument', `${name} is required`)
    return undefined
  }
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new AppError('bad_argument', `${name} must be a number from ${min} to ${max}`)
  return v
}

function needSignIn() {
  if (!signedIn()) throw new AppError('not_signed_in', 'nobody is signed in: call sign_in first (or setup_server when the server is new)')
}

async function publicInfo() {
  return jf('GET', 'System/Info/Public')
}

async function signIn(username, password) {
  const api = await client()
  let r
  try {
    r = await api.authenticateUserByName(username, password)
  } catch (e) {
    throw new AppError('sign_in_failed', 'the user name or the password is wrong')
  }
  // what jellyfin-web's own sign-in page does next: remember the session and open the home page
  try {
    if (window.Dashboard && window.Dashboard.onServerChanged) window.Dashboard.onServerChanged(r.User.Id, r.AccessToken, api)
    if (window.Emby && window.Emby.Page) window.Emby.Page.show('/home')
  } catch {}
  return { user: r.User.Name, isAdministrator: !!(r.User.Policy && r.User.Policy.IsAdministrator) }
}

async function libraries() {
  const folders = (await jf('GET', 'Library/VirtualFolders')) || []
  return folders.map((f) => ({ id: f.ItemId, name: f.Name, kind: f.CollectionType || 'mixed', folders: f.Locations || [] }))
}

async function scan(call) {
  await jf('POST', 'Library/Refresh')
  // the scan is a scheduled task; follow it until it is idle again
  for (let i = 0; i < 600; i++) {
    await sleep(1000)
    if (call && call.signal && call.signal.aborted) throw new AppError('cancelled', 'cancelled')
    const tasks = (await jf('GET', 'ScheduledTasks')) || []
    const t = tasks.find((x) => x.Key === 'RefreshLibrary')
    if (!t || t.State === 'Idle') break
    if (call && call.progress && typeof t.CurrentProgressPercentage === 'number') call.progress(Math.round(t.CurrentProgressPercentage) / 100, 'scanning')
  }
}

const movieOut = (it) => ({
  id: it.Id,
  title: it.Name,
  year: it.ProductionYear ?? null,
  durationSeconds: it.RunTimeTicks ? Math.round(it.RunTimeTicks / 1e7) : null,
  overview: it.Overview || '',
  genres: it.Genres || [],
  rating: it.OfficialRating || '',
  played: !!(it.UserData && it.UserData.Played),
  resumeSeconds: it.UserData && it.UserData.PlaybackPositionTicks ? Math.round(it.UserData.PlaybackPositionTicks / 1e7) : 0,
})

async function movies(query, limit) {
  const api = await client()
  const q = { userId: api.getCurrentUserId(), Recursive: true, IncludeItemTypes: 'Movie,Video,Episode', Fields: 'Overview,Genres', SortBy: 'SortName', Limit: limit || 50 }
  if (query) q.searchTerm = query
  const r = await jf('GET', 'Items', undefined, q)
  return (r.Items || []).map(movieOut)
}

/** The one video an id or a title names. */
async function findMovie(a) {
  const api = await client()
  if (a.id) {
    const id = str(a.id, 'id', { max: 40 })
    if (!/^[0-9a-fA-F-]{32,36}$/.test(id)) throw new AppError('bad_argument', 'id is not an item id')
    return jf('GET', `Items/${id}`, undefined, { userId: api.getCurrentUserId() })
  }
  const title = str(a.title, 'title (or id)')
  const r = await jf('GET', 'Items', undefined, { userId: api.getCurrentUserId(), Recursive: true, IncludeItemTypes: 'Movie,Video,Episode', searchTerm: title, Fields: 'Overview,Genres', Limit: 20 })
  const list = r.Items || []
  const exact = list.filter((it) => it.Name.toLowerCase() === title.toLowerCase())
  const hit = exact[0] || list[0]
  if (!hit) throw new AppError('not_found', `no video titled "${title}" in the library (list_movies shows what there is)`)
  return hit
}

function video() {
  return document.querySelector('video')
}

async function waitFor(test, ms, what) {
  const t0 = Date.now()
  for (;;) {
    const v = test()
    if (v) return v
    if (Date.now() - t0 > ms) throw new AppError('timeout', what)
    await sleep(200)
  }
}

// Seek, once the player can: a film that plays in sections is moved with the player's own progress slider,
// which appears a moment after the picture does. Already there (within two seconds) counts as done.
async function seekTo(at) {
  for (let i = 0; ; i++) {
    const v = video()
    try {
      if (v && Math.abs(filmTime(v) - at) < 2) return
      if (v) return void seekFilm(v, at)
    } catch (e) {
      if (i >= 20) throw new AppError('failed', String(e.message || e))
    }
    if (i >= 20) throw new AppError('not_playing', 'nothing is playing: call play_movie first')
    await sleep(300)
  }
}

// after a seek: wait until the player is at the place (a large file loads a new section, which takes a moment)
async function settledAt(at) {
  for (let i = 0; i < 100; i++) {
    await sleep(200)
    const v = video()
    if (v && v.readyState >= 2 && !v.seeking && Math.abs(filmTime(v) - at) < 15) return
  }
}

function playbackOut() {
  const v = video()
  if (!v || !currentItemId()) return { playing: false }
  return {
    playing: !v.paused && !v.ended,
    paused: v.paused,
    itemId: currentItemId(),
    positionSeconds: Math.round(filmTime(v) * 10) / 10,
    durationSeconds: filmDuration(v) === null ? null : Math.round(filmDuration(v) * 10) / 10,
    width: v.videoWidth,
    height: v.videoHeight,
  }
}

// ------------------------------------------------------------------ the actions

handle('get_status', async () => {
  const info = await publicInfo()
  const out = { serverName: info.ServerName, version: info.Version, setupCompleted: !!info.StartupWizardCompleted, signedIn: false }
  if (!out.setupCompleted) return { ...out, next: 'call setup_server to create the administrator and a library' }
  if (!signedIn()) return { ...out, next: 'call sign_in' }
  const api = await client()
  const me = await jf('GET', 'Users/Me')
  out.signedIn = true
  out.user = me.Name
  out.isAdministrator = !!(me.Policy && me.Policy.IsAdministrator)
  out.playback = playbackOut()
  try {
    out.libraries = await libraries()
  } catch {
    // not an administrator: only the views this user sees
    const views = await jf('GET', `Users/${api.getCurrentUserId()}/Views`)
    out.libraries = (views.Items || []).map((v) => ({ id: v.Id, name: v.Name, kind: v.CollectionType || 'mixed' }))
  }
  return out
})

handle('setup_server', async (a) => {
  const username = str(a.username, 'username', { max: 60 })
  const password = str(a.password, 'password', { max: 200 })
  const info = await publicInfo()
  if (info.StartupWizardCompleted) throw new AppError('already_set_up', 'this server is already set up: use sign_in')
  const zh = (navigator.language || '').toLowerCase().startsWith('zh')
  await jf('POST', 'Startup/Configuration', {
    ServerName: str(a.serverName, 'serverName', { required: false, max: 60 }) || info.ServerName,
    UICulture: zh ? 'zh-CN' : 'en-US',
    MetadataCountryCode: zh ? 'CN' : 'US',
    PreferredMetadataLanguage: zh ? 'zh' : 'en',
  })
  await jf('GET', 'Startup/User') // Jellyfin creates the first user when this is read
  await jf('POST', 'Startup/User', { Name: username, Password: password })
  let library = null
  if (a.addSampleLibrary !== false) library = await addSampleLibrary()
  await jf('POST', 'Startup/RemoteAccess', { EnableRemoteAccess: false, EnableAutomaticPortMapping: false })
  await jf('POST', 'Startup/Complete')
  const who = await signIn(username, password)
  return { administrator: who.user, library: library && { name: library.name, folder: library.path }, next: 'list_movies shows what the scan found (a new library needs a few seconds)' }
})

handle('sign_in', async (a) => signIn(str(a.username, 'username', { max: 60 }), str(a.password ?? '', 'password', { required: false, max: 200 })))

handle('list_libraries', async () => {
  needSignIn()
  const { places } = await own('/acde/places')
  return { libraries: await libraries(), folders: places.filter((p) => p.exists).map((p) => ({ place: p.id, path: p.path })) }
})

handle('add_library', async (a) => {
  needSignIn()
  const name = str(a.name, 'name', { max: 80 })
  const kind = a.kind === undefined ? 'movies' : str(a.kind, 'kind', { max: 20 })
  if (!['movies', 'tvshows', 'music', 'musicvideos', 'homevideos', 'books', 'mixed'].includes(kind)) throw new AppError('bad_argument', 'kind is one of movies, tvshows, music, musicvideos, homevideos, books, mixed')
  const { places } = await own('/acde/places')
  let path = str(a.path, 'path', { required: false, max: 1000 })
  if (!path) {
    const place = places.find((p) => p.id === (a.place || 'sample-movies'))
    if (!place || !place.exists) throw new AppError('bad_argument', `place is one of ${places.filter((p) => p.exists).map((p) => p.id).join(', ')}; or give path`)
    path = place.path
  }
  const have = await libraries()
  if (have.some((l) => l.name === name)) throw new AppError('exists', `a library named "${name}" already exists`)
  const query = { name, refreshLibrary: true }
  if (kind !== 'mixed') query.collectionType = kind
  await jf('POST', 'Library/VirtualFolders', { LibraryOptions: { PathInfos: [{ Path: path }] } }, query)
  return { name, kind, folder: path, scanning: true }
})

handle('scan_libraries', async (a, call) => {
  needSignIn()
  await scan(call)
  const list = await movies('', 200)
  return { videos: list.length, titles: list.slice(0, 50).map((m) => m.title) }
})

handle('list_movies', async (a) => {
  needSignIn()
  const list = await movies(str(a.query, 'query', { required: false }), numArg(a.limit, 'limit', { min: 1, max: 500 }))
  return { count: list.length, movies: list }
})

handle('get_movie', async (a) => {
  needSignIn()
  const api = await client()
  const hit = await findMovie(a)
  const it = await jf('GET', `Items/${hit.Id}`, undefined, { userId: api.getCurrentUserId(), Fields: 'Overview,Genres,MediaSources,People,Studios,Path' })
  const src = (it.MediaSources || [])[0] || {}
  const streams = (src.MediaStreams || []).map((s) => ({ type: s.Type, codec: s.Codec, language: s.Language || '', width: s.Width, height: s.Height, channels: s.Channels })).filter((s) => s.type !== 'EmbeddedImage')
  return {
    ...movieOut(it),
    tagline: (it.Taglines || [])[0] || '',
    studios: (it.Studios || []).map((s) => s.Name),
    people: (it.People || []).slice(0, 20).map((p) => ({ name: p.Name, role: p.Type })),
    container: src.Container || '',
    sizeBytes: src.Size || null,
    file: src.Path || it.Path || '',
    streams,
  }
})

handle('play_movie', async (a) => {
  needSignIn()
  const at = numArg(a.positionSeconds, 'positionSeconds')
  const it = await findMovie(a)
  const api = await client()
  // open the item's page and press its Play button, as a person would
  window.Emby.Page.show(`/details?id=${it.Id}&serverId=${api.serverId()}`)
  const button = await waitFor(() => {
    if (!location.hash.includes(it.Id)) return null
    // the page of the item shown before stays on the screen for a moment: take the button of this item's page
    return [...document.querySelectorAll('.mainDetailButtons .btnPlay, .mainDetailButtons .btnReplay')].find((b) => {
      if (b.classList.contains('hide') || b.offsetParent === null) return false
      // the heading nearest above the button is the title of the page the button belongs to
      for (let box = b.parentElement; box; box = box.parentElement) {
        const heads = [...box.querySelectorAll('h1, .itemName')].filter((h) => h.offsetParent !== null && h.textContent.trim())
        if (heads.length) return heads.length === 1 && heads[0].textContent.trim().toLowerCase().includes(String(it.Name).toLowerCase())
      }
      return false
    })
  }, 20000, 'the item page did not show a Play button')
  await sleep(300)
  // "Play" resumes where the user stopped; the hidden-or-shown "Play from beginning" button restarts
  const restart = at === 0 && (button.closest('.mainDetailButtons') || document).querySelector('.btnReplay:not(.hide)')
  ;(restart || button).click()
  const v = await waitFor(() => {
    const el = video()
    return el && currentItemId() === it.Id && el.readyState >= 2 ? el : null
  }, 30000, 'playback did not start (the player reported no video)')
  if (at !== undefined) {
    // right after it starts the web client may still put the player back to where it began: seek, and
    // seek again if the position did not hold
    for (let i = 0; i < 3; i++) {
      await seekTo(at)
      await settledAt(at)
      await sleep(900)
      const w = video()
      if (w && Math.abs(filmTime(w) - at) < 15) break
    }
  }
  const now = video() || v
  if (now.paused) await now.play().catch(() => {})
  return { title: it.Name, ...playbackOut() }
})

handle('control_playback', async (a) => {
  const command = str(a.command ?? a.action, 'command', { max: 20 })
  const v = video()
  if (command === 'status') return playbackOut()
  if (!v || !currentItemId()) throw new AppError('not_playing', 'nothing is playing: call play_movie first')
  if (command === 'pause') v.pause()
  else if (command === 'resume') await v.play().catch(() => {})
  else if (command === 'seek') {
    const at = numArg(a.positionSeconds, 'positionSeconds', { required: true })
    await seekTo(at)
    await settledAt(at)
  } else if (command === 'stop') {
    const stop = document.querySelector('.videoOsdBottom .btnStop, .btnStop')
    if (stop) stop.click()
    else history.back()
    await sleep(800)
    return { playing: false }
  } else throw new AppError('bad_argument', 'command is one of status, pause, resume, seek, stop')
  await sleep(700)
  return playbackOut()
})

handle('list_users', async () => {
  needSignIn()
  const [users, libs] = [await jf('GET', 'Users'), await libraries()]
  const names = new Map(libs.map((l) => [l.id, l.name]))
  return {
    users: users.map((u) => ({
      id: u.Id,
      name: u.Name,
      isAdministrator: !!(u.Policy && u.Policy.IsAdministrator),
      hasPassword: !!u.HasPassword,
      libraries: u.Policy && u.Policy.EnableAllFolders ? 'all' : ((u.Policy && u.Policy.EnabledFolders) || []).map((id) => names.get(id) || id),
    })),
  }
})

handle('create_user', async (a) => {
  needSignIn()
  const name = str(a.username ?? a.name, 'username', { max: 60 })
  const password = str(a.password ?? '', 'password', { required: false, max: 200 })
  const libs = await libraries()
  let allowed
  if (a.libraries !== undefined) {
    if (!Array.isArray(a.libraries) || a.libraries.some((x) => typeof x !== 'string')) throw new AppError('bad_argument', 'libraries is a list of library names')
    allowed = a.libraries.map((n) => {
      const l = libs.find((x) => x.name === n || x.id === n)
      if (!l) throw new AppError('bad_argument', `no library named "${n}" (there are: ${libs.map((x) => x.name).join(', ') || 'none'})`)
      return l
    })
  }
  const existing = await jf('GET', 'Users')
  if (existing.some((u) => u.Name.toLowerCase() === name.toLowerCase())) throw new AppError('exists', `a user named "${name}" already exists`)
  const user = await jf('POST', 'Users/New', { Name: name, Password: password })
  if (allowed) {
    // the whole policy is sent back, with only the library access changed
    const policy = { ...user.Policy, EnableAllFolders: false, EnabledFolders: allowed.map((l) => l.id) }
    await jf('POST', `Users/${user.Id}/Policy`, policy)
  }
  return { id: user.Id, name: user.Name, libraries: allowed ? allowed.map((l) => l.name) : 'all' }
})

handle('save_snapshot', async (a) => {
  needSignIn()
  let id = '', at = numArg(a.positionSeconds, 'positionSeconds')
  if (a.id || a.title) id = (await findMovie(a)).Id
  else id = currentItemId()
  if (!id) throw new AppError('bad_argument', 'give id or title, or call it while a video plays')
  const v = video()
  if (at === undefined) at = v && currentItemId() === id ? filmTime(v) : 0
  const r = await saveSnapshot(id, at)
  return { file: r.file, positionSeconds: r.positionSeconds, bytes: r.bytes, title: r.title }
})

handle('export_clip', async (a) => {
  needSignIn()
  const it = await findMovie(a)
  const r = await exportClip(it.Id, numArg(a.startSeconds, 'startSeconds', { required: true }), numArg(a.endSeconds, 'endSeconds', { required: true }))
  return { file: r.file, startSeconds: r.startSeconds, endSeconds: r.endSeconds, bytes: r.bytes, title: r.title }
})

handle('export_library_list', async (a) => {
  needSignIn()
  if (a.format !== undefined && a.format !== 'csv' && a.format !== 'md') throw new AppError('bad_argument', 'format is csv or md')
  const r = await exportLibraryList(a.format)
  return { file: r.file, format: r.format, items: r.items, bytes: r.bytes }
})
