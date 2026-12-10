// The features this Dopame edition adds to Jellyfin, on the backend side. The page side is in
// public/acde-page/features.js; every route here is under /acde/ and is only reachable from the app's pages.
//
//   places     the bundled sample library and the user's Videos / Music / Pictures / Downloads folders,
//              offered as shortcuts wherever Jellyfin asks for a folder
//   snapshot   save the frame at a position of a video as a PNG in Pictures/Jellyfin
//   clip       save a part of a video (start to end, no re-encoding) in Videos/Jellyfin Clips
//   export     save the list of a library's items as CSV or Markdown in Downloads
//   download   what the web client's own "Download" does: a copy of the item's file in Downloads
//
// Routes that touch a library item take the web client's own access token and ask Jellyfin for the item
// with it, so a user only reaches what Jellyfin lets that user see.
import { spawn } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface FeatureCtx {
  socket: string // Jellyfin's unix socket
  ffmpeg: string
  mediaDir: string // the copied sample library
  env: Record<string, string> // the environment the bundled programs need (loader, libraries)
  scratch: string // a folder for short-lived files
}

export interface Place {
  id: string
  label: string
  labelZh: string
  path: string
  exists: boolean
}

function json(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > 1_000_000) throw new Error('request too large')
    chunks.push(c as Buffer)
  }
  if (!chunks.length) return {}
  const v = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  return v && typeof v === 'object' ? v : {}
}

/** The user's folders, from ~/.config/user-dirs.dirs when it names them (it does on Dopame OS). */
function userDir(key: string, fallback: string): string {
  const home = process.env.HOME || homedir()
  try {
    const text = readFileSync(join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'user-dirs.dirs'), 'utf8')
    const m = new RegExp(`^XDG_${key}_DIR="?([^"\\n]+)"?`, 'm').exec(text)
    if (m) return m[1].replace(/^\$HOME/, home)
  } catch {}
  return join(home, fallback)
}

export function places(ctx: FeatureCtx): Place[] {
  const list: Omit<Place, 'exists'>[] = [
    { id: 'sample', label: 'Sample library (bundled)', labelZh: '示例片库（应用自带）', path: ctx.mediaDir },
    { id: 'sample-movies', label: 'Sample movies', labelZh: '示例电影', path: join(ctx.mediaDir, 'Movies') },
    { id: 'videos', label: 'Videos', labelZh: '视频', path: userDir('VIDEOS', 'Videos') },
    { id: 'music', label: 'Music', labelZh: '音乐', path: userDir('MUSIC', 'Music') },
    { id: 'pictures', label: 'Pictures', labelZh: '图片', path: userDir('PICTURES', 'Pictures') },
    { id: 'downloads', label: 'Downloads', labelZh: '下载', path: userDir('DOWNLOAD', 'Downloads') },
  ]
  return list.map((p) => ({ ...p, exists: existsSync(p.path) }))
}

/** One request to Jellyfin, buffered. */
export function jellyfin(ctx: FeatureCtx, method: string, path: string, token?: string, body?: unknown): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
    const headers: Record<string, string> = { host: 'acde.local', accept: 'application/json' }
    // Jellyfin's own scheme; the legacy X-Emby-Token header is no longer accepted
    if (token) headers.authorization = `MediaBrowser Client="Jellyfin for Dopame", Device="Dopame", DeviceId="dopame-app-backend", Version="1", Token="${token.replace(/[^A-Za-z0-9]/g, '')}"`
    if (data) {
      headers['content-type'] = 'application/json'
      headers['content-length'] = String(data.length)
    }
    const r = httpRequest({ socketPath: ctx.socket, path, method, headers, agent: false }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode || 0, text: Buffer.concat(chunks).toString('utf8') }))
    })
    r.on('error', reject)
    r.setTimeout(60_000, () => r.destroy(new Error('Jellyfin did not answer')))
    r.end(data)
  })
}

interface Item {
  Id: string
  Name: string
  Path?: string
  Type?: string
  ProductionYear?: number
  RunTimeTicks?: number
  Overview?: string
  Genres?: string[]
  CommunityRating?: number
  OfficialRating?: string
  Container?: string
  UserData?: { Played?: boolean; PlaybackPositionTicks?: number }
  MediaSources?: { Path?: string; Container?: string; Size?: number; MediaStreams?: { Type: string; Codec?: string; Width?: number; Height?: number }[] }[]
}

class Fail extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message)
  }
}

async function me(ctx: FeatureCtx, token: string): Promise<{ Id: string; Name: string }> {
  if (!token) throw new Fail(401, 'not_signed_in', 'sign in to Jellyfin first')
  const r = await jellyfin(ctx, 'GET', '/Users/Me', token)
  if (r.status !== 200) throw new Fail(401, 'not_signed_in', 'sign in to Jellyfin first')
  return JSON.parse(r.text)
}

async function item(ctx: FeatureCtx, token: string, id: string): Promise<Item> {
  if (!/^[0-9a-fA-F-]{32,36}$/.test(id)) throw new Fail(400, 'bad_item', 'itemId is not an item id')
  const user = await me(ctx, token)
  const r = await jellyfin(ctx, 'GET', `/Items/${id}?userId=${user.Id}&Fields=Path,MediaSources`, token)
  if (r.status !== 200) throw new Fail(404, 'no_item', 'no such item for this user')
  return JSON.parse(r.text)
}

function videoPath(it: Item): string {
  const p = it.MediaSources?.[0]?.Path || it.Path
  if (!p || !existsSync(p) || !statSync(p).isFile()) throw new Fail(409, 'no_file', 'this item has no local video file')
  return p
}

const safeName = (s: string) => s.replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'video'
const two = (n: number) => String(Math.floor(n)).padStart(2, '0')
const clock = (sec: number) => `${two(sec / 3600)}-${two((sec % 3600) / 60)}-${two(sec % 60)}`
const stamp = () => {
  const d = new Date()
  return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`
}

function ffmpeg(ctx: FeatureCtx, args: string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(ctx.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...args], { env: ctx.env, stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    p.stderr?.on('data', (d) => (err = (err + d).slice(-2000)))
    const timer = setTimeout(() => p.kill('SIGKILL'), timeoutMs)
    p.on('error', (e) => {
      clearTimeout(timer)
      reject(new Fail(500, 'ffmpeg_failed', `ffmpeg could not be started: ${e.message}`))
    })
    p.on('exit', (code) => {
      clearTimeout(timer)
      code === 0 ? resolve() : reject(new Fail(500, 'ffmpeg_failed', `ffmpeg failed: ${err.trim().split('\n').pop() || 'exit ' + code}`))
    })
  })
}

function outDir(placeId: string, sub: string, ctx: FeatureCtx): string {
  const place = places(ctx).find((p) => p.id === placeId)
  if (!place || !place.exists) throw new Fail(409, 'no_folder', `the ${placeId} folder is not available to the app`)
  const dir = sub ? join(place.path, sub) : place.path
  mkdirSync(dir, { recursive: true })
  return dir
}

function freeName(dir: string, base: string, ext: string): string {
  let file = join(dir, `${base}.${ext}`)
  for (let i = 2; existsSync(file) && i < 1000; i++) file = join(dir, `${base} (${i}).${ext}`)
  return file
}

function num(v: unknown, name: string, min: number, max: number): number {
  const n = typeof v === 'string' ? Number(v) : v
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) throw new Fail(400, 'bad_argument', `${name} must be a number from ${min} to ${max}`)
  return n
}

async function snapshot(ctx: FeatureCtx, token: string, a: Record<string, unknown>) {
  const it = await item(ctx, token, String(a.itemId || ''))
  const file = videoPath(it)
  const duration = (it.RunTimeTicks || 0) / 1e7
  const at = Math.min(num(a.positionSeconds ?? 0, 'positionSeconds', 0, 1e6), Math.max(0, duration - 0.5))
  const out = freeName(outDir('pictures', 'Jellyfin', ctx), `${safeName(it.Name)} ${clock(at)}`, 'png')
  await ffmpeg(ctx, ['-ss', at.toFixed(3), '-i', file, '-frames:v', '1', '-update', '1', out], 60_000)
  if (!existsSync(out)) throw new Fail(500, 'ffmpeg_failed', 'no frame was written')
  return { file: out, folder: 'Pictures/Jellyfin', positionSeconds: at, bytes: statSync(out).size, title: it.Name }
}

// The web client downloads with <a download>, which does nothing in a Dopame window. The file is already on
// this machine, so the backend copies it; Jellyfin's own rule (the user's "allow media downloads") is kept.
async function download(ctx: FeatureCtx, token: string, a: Record<string, unknown>) {
  const it = await item(ctx, token, String(a.itemId || ''))
  const who = JSON.parse((await jellyfin(ctx, 'GET', '/Users/Me', token)).text) as { Policy?: { EnableContentDownloading?: boolean } }
  if (!who.Policy?.EnableContentDownloading) throw new Fail(403, 'not_allowed', 'this user is not allowed to download media')
  const file = it.MediaSources?.[0]?.Path || it.Path
  if (!file || !existsSync(file) || !statSync(file).isFile()) throw new Fail(409, 'no_file', 'this item has no local file')
  const ext = extname(file).replace(/^\./, '') || 'bin'
  const out = freeName(outDir('downloads', '', ctx), basename(file, extname(file)), ext)
  await copyFile(file, out)
  return { file: out, folder: 'Downloads', bytes: statSync(out).size, title: it.Name }
}

async function clip(ctx: FeatureCtx, token: string, a: Record<string, unknown>) {
  const it = await item(ctx, token, String(a.itemId || ''))
  const file = videoPath(it)
  const duration = (it.RunTimeTicks || 0) / 1e7
  const start = num(a.startSeconds ?? 0, 'startSeconds', 0, 1e6)
  let end = num(a.endSeconds, 'endSeconds', 0, 1e6)
  if (duration) end = Math.min(end, duration)
  if (end - start < 0.5) throw new Fail(400, 'bad_argument', 'endSeconds must be at least half a second after startSeconds')
  if (end - start > 3600) throw new Fail(400, 'bad_argument', 'a clip is at most one hour long')
  const ext = /\.(mkv|webm|mp4|m4v|mov)$/i.exec(file)?.[1].toLowerCase() || 'mp4'
  const out = freeName(outDir('videos', 'Jellyfin Clips', ctx), `${safeName(it.Name)} ${clock(start)} to ${clock(end)}`, ext)
  // stream copy: no re-encoding, so it is fast and loses nothing; the cut starts at the keyframe before startSeconds
  await ffmpeg(ctx, ['-ss', start.toFixed(3), '-i', file, '-t', (end - start).toFixed(3), '-map', '0:v:0?', '-map', '0:a?', '-c', 'copy', '-avoid_negative_ts', 'make_zero', out], 300_000)
  if (!existsSync(out) || statSync(out).size < 1000) throw new Fail(500, 'ffmpeg_failed', 'no clip was written')
  return { file: out, folder: 'Videos/Jellyfin Clips', startSeconds: start, endSeconds: end, bytes: statSync(out).size, title: it.Name }
}

async function exportList(ctx: FeatureCtx, token: string, a: Record<string, unknown>) {
  const format = a.format === 'md' ? 'md' : 'csv'
  const user = await me(ctx, token)
  const parent = typeof a.libraryId === 'string' && /^[0-9a-fA-F-]{32,36}$/.test(a.libraryId) ? `&ParentId=${a.libraryId}` : ''
  const r = await jellyfin(
    ctx,
    'GET',
    `/Items?userId=${user.Id}&Recursive=true&IncludeItemTypes=Movie,Series,Episode,Audio,MusicAlbum,Video&Fields=Path,Genres,Overview,MediaSources&SortBy=SortName&Limit=20000${parent}`,
    token,
  )
  if (r.status !== 200) throw new Fail(502, 'jellyfin_error', `Jellyfin answered ${r.status}`)
  const items: Item[] = JSON.parse(r.text).Items || []
  const rows = items.map((it) => {
    const src = it.MediaSources?.[0]
    const v = src?.MediaStreams?.find((s) => s.Type === 'Video')
    const au = src?.MediaStreams?.find((s) => s.Type === 'Audio')
    return {
      Title: it.Name,
      Type: it.Type || '',
      Year: it.ProductionYear ?? '',
      Minutes: it.RunTimeTicks ? Math.round(it.RunTimeTicks / 6e8) : '',
      Genres: (it.Genres || []).join(' / '),
      Rating: it.OfficialRating || '',
      Played: it.UserData?.Played ? 'yes' : 'no',
      Resolution: v?.Width ? `${v.Width}x${v.Height}` : '',
      Video: v?.Codec || '',
      Audio: au?.Codec || '',
      Container: src?.Container || it.Container || '',
      SizeMB: src?.Size ? (src.Size / 1048576).toFixed(1) : '',
      Path: src?.Path || it.Path || '',
    }
  })
  const cols = ['Title', 'Type', 'Year', 'Minutes', 'Genres', 'Rating', 'Played', 'Resolution', 'Video', 'Audio', 'Container', 'SizeMB', 'Path'] as const
  let text: string
  if (format === 'csv') {
    const cell = (v: unknown) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v))
    // BOM, so spreadsheet programs read the UTF-8 titles correctly
    text = '﻿' + [cols.join(','), ...rows.map((row) => cols.map((c) => cell(row[c])).join(','))].join('\r\n') + '\r\n'
  } else {
    const cell = (v: unknown) => String(v).replace(/\|/g, '\\|').replace(/\n/g, ' ')
    text = [`# Jellyfin library (${rows.length} items, ${new Date().toISOString().slice(0, 10)})`, '', `| ${cols.join(' | ')} |`, `| ${cols.map(() => '---').join(' | ')} |`, ...rows.map((row) => `| ${cols.map((c) => cell(row[c])).join(' | ')} |`)].join('\n') + '\n'
  }
  const out = freeName(outDir('downloads', '', ctx), `jellyfin-library-${stamp()}`, format)
  writeFileSync(out, text)
  return { file: out, folder: 'Downloads', format, items: rows.length, bytes: statSync(out).size }
}

// ---------------------------------------------------------------- large files, played a section at a time
//
// A Dopame page reads the whole answer to a <video> request into memory before it plays, and the page
// dies when that answer is larger than about 80 MB (75 MB plays, 91 MB does not; dopameos-20261205). So a
// larger file that Jellyfin would play directly is given to the page a section at a time: Jellyfin's
// answer to "how do I play this" is changed to point at /acde/window.mp4, which cuts the section that
// starts at the asked position out of the file (stream copy, no re-encoding). The web client treats it
// like any stream that starts at an offset: it adds the offset to the time it shows, and asks for a new
// section when the user seeks. public/acde-page/player.js asks for the next section when one ends.
export const WHOLE_FILE_LIMIT = 70 * 1024 * 1024
const SECTION_BYTES = 48 * 1024 * 1024

interface Source {
  Id?: string
  Path?: string
  Protocol?: string
  Size?: number
  RunTimeTicks?: number
  SupportsDirectPlay?: boolean
  SupportsDirectStream?: boolean
  SupportsTranscoding?: boolean
  TranscodingUrl?: string
  TranscodingSubProtocol?: string
  TranscodingContainer?: string
}

/** Changes a PlaybackInfo answer so that large directly-playable files are played in sections. */
export function rewritePlaybackInfo(itemId: string, text: string, startTicks: number, token: string): string | undefined {
  let info: { MediaSources?: Source[] }
  try {
    info = JSON.parse(text)
  } catch (e) {
    return undefined
  }
  let changed = false
  for (const s of info.MediaSources || []) {
    if (!s.SupportsDirectPlay || s.Protocol !== 'File' || !s.Size || s.Size <= WHOLE_FILE_LIMIT || !s.RunTimeTicks) continue
    const total = s.RunTimeTicks / 1e7
    const start = Math.max(0, Math.min(startTicks / 1e7, total - 1))
    s.SupportsDirectPlay = false
    s.SupportsDirectStream = false
    s.SupportsTranscoding = true
    s.TranscodingSubProtocol = 'http'
    s.TranscodingContainer = 'mp4'
    s.TranscodingUrl = `/acde/window.mp4?itemId=${itemId}&start=${start.toFixed(3)}&total=${total.toFixed(3)}&api_key=${token.replace(/[^A-Za-z0-9]/g, '')}`
    changed = true
  }
  return changed ? JSON.stringify(info) : undefined
}

let sectionSeq = 0
async function section(req: IncomingMessage, res: ServerResponse, url: URL, ctx: FeatureCtx) {
  const it = await item(ctx, url.searchParams.get('api_key') || '', url.searchParams.get('itemId') || '')
  const file = videoPath(it)
  const total = (it.RunTimeTicks || 0) / 1e7
  if (!(total > 0)) throw new Fail(409, 'no_duration', 'the length of this video is not known')
  const start = Math.max(0, Math.min(Number(url.searchParams.get('start')) || 0, total - 1))
  // as long as fits in the size the page can take, at this file's average bit rate
  const seconds = Math.max(10, Math.floor((SECTION_BYTES / statSync(file).size) * total))
  mkdirSync(ctx.scratch, { recursive: true })
  const out = join(ctx.scratch, `section-${process.pid}-${++sectionSeq}.mp4`)
  try {
    await ffmpeg(ctx, ['-ss', start.toFixed(3), '-i', file, '-t', String(seconds), '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', '-avoid_negative_ts', 'make_zero', '-movflags', '+faststart', '-f', 'mp4', out], 120_000)
    const size = statSync(out).size
    if (!size) throw new Fail(500, 'ffmpeg_failed', 'no section was written')
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': String(size), 'cache-control': 'no-store' })
    await new Promise<void>((done) => {
      const stream = createReadStream(out)
      stream.on('error', () => res.destroy())
      res.on('close', () => {
        stream.destroy()
        done()
      })
      stream.pipe(res)
    })
  } finally {
    rmSync(out, { force: true })
  }
}

/** Handles the feature routes; resolves false when the URL is not one of them. */
export async function handleFeature(req: IncomingMessage, res: ServerResponse, ctx: FeatureCtx): Promise<boolean> {
  const url = new URL(req.url || '/', 'http://acde.local')
  const path = url.pathname
  if (path === '/acde/places' && req.method === 'GET') {
    json(res, 200, { places: places(ctx) })
    return true
  }
  if (path === '/acde/window.mp4' && req.method === 'GET') {
    try {
      await section(req, res, url, ctx)
    } catch (e) {
      if (res.headersSent) res.destroy()
      else if (e instanceof Fail) json(res, e.status, { error: { code: e.code, message: e.message } })
      else json(res, 500, { error: { code: 'failed', message: String((e as Error).message || e) } })
    }
    return true
  }
  const run = path === '/acde/snapshot' ? snapshot : path === '/acde/clip' ? clip : path === '/acde/export' ? exportList : path === '/acde/download' ? download : undefined
  if (!run) return false
  if (req.method !== 'POST') {
    json(res, 405, { error: { code: 'method', message: 'POST only' } })
    return true
  }
  try {
    const token = String(req.headers['x-emby-token'] || '')
    json(res, 200, { ok: true, ...(await run(ctx, token, await readBody(req))) })
  } catch (e) {
    if (e instanceof Fail) json(res, e.status, { error: { code: e.code, message: e.message } })
    else json(res, 500, { error: { code: 'failed', message: String((e as Error).message || e) } })
  }
  return true
}

/** Rewrites two of Jellyfin's own answers so its folder dialog starts at, and lists, the places above. */
export function rewriteBrowse(pathname: string, status: number, text: string, ctx: FeatureCtx): string | undefined {
  if (status !== 200) return undefined
  try {
    if (pathname === '/Environment/DefaultDirectoryBrowser') return JSON.stringify({ ...JSON.parse(text), Path: null })
    if (pathname === '/Environment/Drives') {
      const drives: { Name: string; Path: string; Type: string }[] = JSON.parse(text)
      const first = places(ctx).filter((p) => p.exists && p.id !== 'sample').map((p) => ({ Name: p.path, Path: p.path, Type: 'Directory' }))
      const seen = new Set(first.map((p) => p.Path))
      return JSON.stringify([...first, ...drives.filter((d) => !seen.has(d.Path))])
    }
  } catch {}
  return undefined
}
