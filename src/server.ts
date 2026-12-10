// Thin backend entry: starts the bundled Jellyfin server (a self-contained .NET program) as a child
// process and forwards every request of the app's pages to it.
//
//   page (http://acde.local)  ->  this backend (listen(PORT), a unix socket made by the runtime)
//                              ->  Jellyfin on a unix socket under ACDE_APP_SOCKETS
//
// Nothing is written into the install directory: config, database, cache, logs and the sample
// library all live in ACDE_APP_DATA.
import { spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, cpSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, statSync, symlinkSync, writeFileSync, rmSync } from 'node:fs'
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import { connect, createServer as createNetServer, type Socket } from 'node:net'
import { basename, extname, join, normalize } from 'node:path'
import { tmpdir } from 'node:os'
import { handleExtra } from './extra'
import { baseCss, familyCss } from './fonts'
import { handleFeature, jellyfin, rewriteBrowse, rewritePlaybackInfo, type FeatureCtx } from './features'

const HERE = import.meta.dir
const ROOT = join(HERE, '..')
const VENDOR = join(ROOT, 'vendor')
const JF_DIR = join(VENDOR, 'jellyfin')
const FFMPEG = join(VENDOR, 'ffmpeg', 'ffmpeg')
const LIB_DIR = join(VENDOR, 'lib')
const SAMPLE = join(ROOT, 'sample-media')

const DATA = process.env.ACDE_APP_DATA || join(process.cwd(), '.devdata')
const SOCKETS = process.env.ACDE_APP_SOCKETS || join(tmpdir(), `jellyfin-acde-${process.pid}`)
const PORT = Number(process.env.PORT || 3000)
const DEBUG = existsSync(join(DATA, 'debug'))

export const paths = {
  data: join(DATA, 'jellyfin', 'data'),
  config: join(DATA, 'jellyfin', 'config'),
  cache: join(DATA, 'jellyfin', 'cache'),
  log: join(DATA, 'jellyfin', 'log'),
  media: join(DATA, 'media'),
  socket: join(SOCKETS, 'jf.sock'),
}

type State = 'starting' | 'ready' | 'stopped'
let state: State = 'starting'
let lastError = ''
let child: ChildProcess | undefined
// what the bundled programs need in their environment (set when Jellyfin starts; ffmpeg runs with it too)
let programEnv: Record<string, string> = { ...(process.env as Record<string, string>) }
const featureCtx = (): FeatureCtx => ({ socket: paths.socket, ffmpeg: FFMPEG, mediaDir: paths.media, env: programEnv, scratch: join(paths.cache, 'sections') })

// the id Jellyfin keeps in its data folder (it writes the file on its first start)
function storedServerId(): string | undefined {
  try {
    const file = join(paths.data, 'data', 'device.txt')
    if (!existsSync(file)) return ''
    const id = readFileSync(file, 'utf8').replace(/[^0-9a-fA-F]/g, '')
    return id.length === 32 ? id : undefined
  } catch {
    return undefined
  }
}

// the id of the running Jellyfin (it changes when the app's data is reset)
async function serverId(): Promise<string> {
  try {
    const r = await jellyfin(featureCtx(), 'GET', '/System/Info/Public')
    return r.status === 200 ? String(JSON.parse(r.text).Id || '') : ''
  } catch {
    return ''
  }
}
let restarts = 0

function log(...a: unknown[]) {
  console.log('[jellyfin-app]', ...a)
}

// A free loopback TCP port for Jellyfin. The runtime's preload turns every listen() of this process
// into a unix socket (port 0 too), so the usual "listen on 0" does not work here: pick a random high
// port and check that nothing answers on it.
function portIsFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const c = connect({ host: '127.0.0.1', port })
    const done = (free: boolean) => {
      c.destroy()
      resolve(free)
    }
    c.setTimeout(500, () => done(false))
    c.once('connect', () => done(false))
    c.once('error', (e: NodeJS.ErrnoException) => done(e.code === 'ECONNREFUSED'))
  })
}

async function freePort(): Promise<number> {
  for (let i = 0; i < 50; i++) {
    const port = 20000 + Math.floor(Math.random() * 40000)
    if ((await portIsFree(port)) && (await portIsFree(port + 1))) return port
  }
  throw new Error('no free loopback port found')
}

function prepareDirs() {
  for (const p of [paths.data, paths.config, paths.cache, paths.log, paths.media, SOCKETS]) mkdirSync(p, { recursive: true })
  // The sample library (one short CC-BY film with local metadata) is copied once, so the first-run
  // wizard has a folder to point a library at even when the machine has no media and no network.
  const marker = join(paths.media, '.sample-copied')
  if (!existsSync(marker) && existsSync(SAMPLE)) {
    cpSync(SAMPLE, paths.media, { recursive: true })
    writeFileSync(marker, new Date().toISOString())
  }
  try {
    rmSync(paths.socket, { force: true })
  } catch {}
}

async function writeNetworkConfig() {
  // Jellyfin always opens its HTTP port as well as the unix socket. Keep that port on loopback and
  // pick a free one, so two apps (or a Jellyfin already on the machine) never collide on 8096.
  const file = join(paths.config, 'network.xml')
  const port = await freePort()
  const xml = `<?xml version="1.0" encoding="utf-8"?>
<NetworkConfiguration xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">
  <BaseUrl />
  <EnableHttps>false</EnableHttps>
  <RequireHttps>false</RequireHttps>
  <InternalHttpPort>${port}</InternalHttpPort>
  <InternalHttpsPort>${port + 1}</InternalHttpsPort>
  <PublicHttpPort>${port}</PublicHttpPort>
  <PublicHttpsPort>${port + 1}</PublicHttpsPort>
  <AutoDiscovery>false</AutoDiscovery>
  <EnableUPnP>false</EnableUPnP>
  <EnableIPv4>true</EnableIPv4>
  <EnableIPv6>false</EnableIPv6>
  <EnableRemoteAccess>false</EnableRemoteAccess>
  <LocalNetworkSubnets />
  <LocalNetworkAddresses>
    <string>127.0.0.1</string>
  </LocalNetworkAddresses>
  <KnownProxies />
  <IgnoreVirtualInterfaces>true</IgnoreVirtualInterfaces>
  <VirtualInterfaceNames>
    <string>veth</string>
  </VirtualInterfaceNames>
  <EnablePublishedServerUriByRequest>false</EnablePublishedServerUriByRequest>
  <PublishedServerUriBySubnet />
  <RemoteIPFilter />
  <IsRemoteIPFilterBlacklist>false</IsRemoteIPFilterBlacklist>
</NetworkConfiguration>
`
  writeFileSync(file, xml)
  return port
}

function diagnose(bin: string) {
  const tryRead = (f: string) => {
    try {
      return readFileSync(f, 'utf8')
    } catch (e) {
      return 'ERR ' + (e as Error).message
    }
  }
  const ls = (d: string) => {
    try {
      return readdirSync(d).slice(0, 60)
    } catch (e) {
      return 'ERR ' + (e as Error).message
    }
  }
  const status = tryRead('/proc/self/status')
  return {
    bin: existsSync(bin),
    binMode: (() => { try { return statSync(bin).mode.toString(8) } catch { return 'ERR' } })(),
    ld64: existsSync('/lib64/ld-linux-x86-64.so.2'),
    root: ls('/'),
    lib64: ls('/lib64'),
    nixld: ls('/run/current-system/sw/share/nix-ld/lib').toString().slice(0, 200),
    env: Object.keys(process.env).sort(),
    NIX_LD: process.env.NIX_LD, NIX_LD_LIBRARY_PATH: process.env.NIX_LD_LIBRARY_PATH, PATH: process.env.PATH,
    status: status.split('\n').filter((l) => /^(Uid|Gid|NoNewPrivs|Seccomp|CapEff)/.test(l)),
    mounts: tryRead('/proc/self/mountinfo').split('\n').map((l) => l.split(' ').slice(3, 5).join(' ')).filter((l) => !l.includes('/nix/store/')).slice(0, 60),
    execPath: process.execPath,
  }
}

// The bundled programs name LOADER_LINK as their dynamic loader (scripts/fetch.ts rewrites it; Dopame
// OS runs backends in a sandbox without /lib64/ld-linux-x86-64.so.2). Point that path at the loader this
// system has. On Dopame OS (NixOS based) the loader and the usual shared libraries (libstdc++, libssl,
// zlib, ...) are in the nix-ld directory, which programs do not search by themselves.
const LOADER_LINK = '/tmp/jellyfin-acde/ld.so'
const NIX_LD_DIR = '/run/current-system/sw/share/nix-ld/lib'
const LOADERS = [
  join(NIX_LD_DIR, 'ld.so'),
  '/lib64/ld-linux-x86-64.so.2',
  '/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2',
  '/usr/lib64/ld-linux-x86-64.so.2',
  '/usr/lib/ld-linux-x86-64.so.2',
]

/** Makes LOADER_LINK point at a loader; returns extra library directories, or undefined when there is no loader. */
function prepareLoader(): string[] | undefined {
  const loader = LOADERS.find((p) => existsSync(p))
  if (!loader) return undefined
  const dir = join(LOADER_LINK, '..')
  mkdirSync(dir, { recursive: true })
  let current = ''
  try {
    current = readlinkSync(LOADER_LINK)
  } catch {}
  if (current !== loader) {
    rmSync(LOADER_LINK, { force: true })
    symlinkSync(loader, LOADER_LINK)
  }
  return loader.startsWith(NIX_LD_DIR) ? [NIX_LD_DIR] : []
}

// Media playback. Dopame's renderer plays <video> and <audio> with GStreamer, and Dopame OS has the
// plugins (MP4 and Matroska demuxers, H.264, AAC, MP3, VP9, ... decoders) in its system profile. But an
// app's page runs in a sandbox whose environment does not say where they are, so GStreamer only finds
// its core elements and every file fails with "the GStreamer element qtdemux is missing". GStreamer also
// looks in the user's plugin folder, and in the sandbox the home directory is a private, empty one:
// link the system's plugin directory there. The backend starts with the window, before anything plays.
const SYSTEM_GST_PLUGINS = '/run/current-system/sw/lib/gstreamer-1.0'

function prepareMediaPlugins() {
  if (!existsSync(SYSTEM_GST_PLUGINS)) return
  const bases = new Set([process.env.XDG_DATA_HOME, process.env.HOME && join(process.env.HOME, '.local', 'share')].filter(Boolean) as string[])
  for (const base of bases) {
    try {
      const dir = join(base, 'gstreamer-1.0')
      const link = join(dir, 'plugins')
      if (existsSync(link)) continue
      mkdirSync(dir, { recursive: true })
      symlinkSync(SYSTEM_GST_PLUGINS, link)
      log(`media: linked ${link} to the system's GStreamer plugins`)
    } catch (e) {
      log(`media: could not link the system's GStreamer plugins under ${base}: ${(e as Error).message}`)
    }
  }
}
prepareMediaPlugins()

const PID_FILE = join(DATA, 'jellyfin', 'jellyfin.pid')

function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// A Jellyfin of the previous backend may still be shutting down (the runtime restarts the backend on a
// page reload). Two servers must never share the database: wait for the old one, and end it if it stays.
async function waitForPrevious() {
  let pid = 0
  try {
    pid = Number(readFileSync(PID_FILE, 'utf8').trim())
  } catch {}
  if (!pid || pid === process.pid || pid === process.ppid || pid === 1) return
  const isJellyfin = () => {
    try {
      // Only the Jellyfin program itself. Every process of this app has "jellyfin" somewhere in its command
      // line (the package folder), and each start of the app is a new process-number space, so the number
      // in a file left behind can belong to anything, this backend's own helpers included.
      const argv = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0')
      return argv[0].endsWith('/jellyfin/jellyfin') && argv.includes('--datadir')
    } catch {
      return false
    }
  }
  for (let i = 0; i < 100 && alive(pid) && isJellyfin(); i++) {
    if (i === 0) log(`waiting for the previous Jellyfin (pid ${pid}) to exit`)
    if (i === 60) try { process.kill(pid, 'SIGKILL') } catch {}
    await new Promise((r) => setTimeout(r, 100))
  }
}

async function startJellyfin() {
  if (stopping) return
  await waitForPrevious()
  prepareDirs()
  const tcpPort = await writeNetworkConfig()
  const bin = join(JF_DIR, 'jellyfin')
  if (!existsSync(bin)) {
    state = 'stopped'
    lastError = `the bundled Jellyfin server is missing (${bin}); run "bun run fetch" before building`
    log(lastError)
    return
  }
  // A package that travelled as a zip (the build artifact of the repository's Actions run) has lost
  // the executable bits of its programs: set them again when the package folder allows it.
  for (const program of [bin, FFMPEG, join(VENDOR, 'ffmpeg', 'ffprobe')]) {
    try {
      if (!(statSync(program).mode & 0o100)) chmodSync(program, 0o755)
    } catch (e) {
      state = 'stopped'
      lastError = `${program} is not executable and could not be made so (${(e as Error).message}); run: chmod +x "${program}"`
      log(lastError)
      return
    }
  }
  const systemLibs = prepareLoader()
  if (!systemLibs) {
    state = 'stopped'
    lastError = `no dynamic loader found on this system (looked for ${LOADERS.join(', ')})`
    log(lastError)
    return
  }
  const args = [
    '--datadir', paths.data,
    '--configdir', paths.config,
    '--cachedir', paths.cache,
    '--logdir', paths.log,
    '--webdir', join(JF_DIR, 'jellyfin-web'),
    '--ffmpeg', FFMPEG,
  ]
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    JELLYFIN_kestrel__socket: 'true',
    JELLYFIN_kestrel__socketPath: paths.socket,
    JELLYFIN_kestrel__socketPermissions: '0600',
    DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: process.env.DOTNET_SYSTEM_GLOBALIZATION_INVARIANT || '',
    // .NET extracts nothing for a self-contained folder build, but keep its scratch files in the data dir.
    DOTNET_BUNDLE_EXTRACT_BASE_DIR: join(paths.cache, 'dotnet'),
    TMPDIR: process.env.TMPDIR || tmpdir(),
    // .NET looks for OpenSSL 3 and older by name. Where the system only has OpenSSL 4 it finds none; with
    // this it tries libssl.so.4 first and then goes on to the versions it already knew.
    DOTNET_OPENSSL_VERSION_OVERRIDE: process.env.DOTNET_OPENSSL_VERSION_OVERRIDE || '4',
    // ICU and fontconfig (with what it needs) are not part of Dopame OS; they ship in vendor/lib.
    LD_LIBRARY_PATH: [LIB_DIR, ...systemLibs, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':'),
    // .NET tries ICU versions from the newest down; say which one is here.
    CLR_ICU_VERSION_OVERRIDE: '72',
  }
  if (!env.DOTNET_SYSTEM_GLOBALIZATION_INVARIANT) delete env.DOTNET_SYSTEM_GLOBALIZATION_INVARIANT
  programEnv = env
  state = 'starting'
  log(`starting Jellyfin (socket ${paths.socket}, loopback port ${tcpPort})`)
  // Foreground child in the backend's own process group: the runtime ends the whole group with the backend.
  child = spawn(bin, args, { cwd: DATA, env, stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    writeFileSync(PID_FILE, String(child.pid))
  } catch {}
  const mine = child
  const tail = (b: Buffer) => {
    const s = b.toString()
    for (const line of s.split('\n')) {
      if (/\[(ERR|FTL)\]|Startup complete/.test(line)) log(line.trim())
      // Jellyfin first runs a small setup server on the same socket, closes it, then starts the real one:
      // only "Startup complete" means the real server is up.
      if (line.includes('Startup complete')) void waitReady(mine)
    }
  }
  child.stdout?.on('data', tail)
  child.stderr?.on('data', tail)
  child.on('error', (e) => {
    // the program could not be started at all (for example: no dynamic loader for it on this system)
    log(`Jellyfin could not be started: ${e.message}`)
    if (DEBUG) log('DEBUG spawn diagnosis ' + JSON.stringify(diagnose(bin)))
    child = undefined
    state = 'stopped'
    lastError = `Jellyfin could not be started: ${e.message}`
  })
  child.on('exit', (code, signal) => {
    log(`Jellyfin exited (code ${code}, signal ${signal})`)
    child = undefined
    if (stopping) return
    // Jellyfin exits on purpose when it restarts itself (after the wizard changes server settings, or
    // from Dashboard > Restart): start it again. Give up after repeated quick failures.
    if (code === 0 || restarts < 3) {
      if (code !== 0) restarts++
      state = 'starting'
      setTimeout(() => void startJellyfin(), 500)
    } else {
      state = 'stopped'
      lastError = `Jellyfin stopped (code ${code}); see ${paths.log}`
    }
  })
  // Fallback when the line is missed (log format change): probe after a generous delay.
  setTimeout(() => state === 'starting' && child === mine && void waitReady(mine), 90_000)
}

function probe(): Promise<boolean> {
  return new Promise((resolve) => {
    const req = httpRequest({ socketPath: paths.socket, path: '/System/Info/Public', method: 'GET', timeout: 2000, agent: false }, (res) => {
      res.resume()
      resolve(res.statusCode === 200)
    })
    req.on('error', () => resolve(false))
    req.on('timeout', () => {
      req.destroy()
      resolve(false)
    })
    req.end()
  })
}

async function waitReady(mine: ChildProcess | undefined) {
  for (let i = 0; i < 600 && child === mine && mine && state !== 'ready'; i++) {
    if ((await probe()) && child === mine) {
      state = 'ready'
      restarts = 0
      log('Jellyfin is ready')
      return
    }
    await new Promise((r) => setTimeout(r, 500))
  }
}

let stopping = false
// The runtime stops the backend when the last window closes, and also when the page does a full
// navigation or reload (jellyfin-web reloads once, at the end of the first-run wizard). It signals the
// whole process group, so Jellyfin gets SIGTERM too and shuts down cleanly on its own (it flushes its
// SQLite database; the next backend waits for it, see waitForPrevious). After a reload the new page is
// already loading while this process is still here, so leave at once: the sooner the socket is gone,
// the sooner the runtime starts the next backend and the fewer requests land on a server that is going.
function shutdown() {
  if (stopping) return
  stopping = true
  try {
    child?.kill('SIGTERM')
  } catch {}
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
process.on('exit', () => {
  try {
    child?.kill('SIGTERM')
  } catch {}
})


function hopHeaders(h: IncomingMessage['headers']) {
  const out: Record<string, string | string[]> = {}
  for (const [k, v] of Object.entries(h)) {
    if (v === undefined || k === 'connection' || k === 'keep-alive') continue
    // no conditional requests to Jellyfin either: a 304 from it would reach the page (see serveStatic)
    if (k === 'if-none-match' || k === 'if-modified-since') continue
    out[k] = v
  }
  // Jellyfin builds absolute links from Host; keep the page's own origin.
  out['x-forwarded-proto'] = 'http'
  return out
}

// While Jellyfin starts (a few seconds; longer the very first time, when it creates its database) the
// web client's requests wait here instead of failing, so the client never concludes "no server".
function whenReady(req: IncomingMessage, res: ServerResponse) {
  const t0 = Date.now()
  let gone = false
  res.on('close', () => (gone = true))
  const again = () => {
    if (gone || stopping) return
    if (state === 'ready') return forward(req, res)
    if (state === 'stopped' || Date.now() - t0 > 120_000) {
      res.writeHead(503, { 'content-type': 'application/json', 'retry-after': '2' })
      return res.end(JSON.stringify({ error: state === 'stopped' ? 'jellyfin_stopped' : 'jellyfin_starting', message: lastError }))
    }
    setTimeout(again, 150)
  }
  again()
}

function forward(req: IncomingMessage, res: ServerResponse) {
  // "how do I play this item": the answer is changed for large files (src/features.ts, sections)
  const info = req.method === 'POST' ? /^\/Items\/([0-9a-fA-F-]{32,36})\/PlaybackInfo\/?$/.exec((req.url || '').split('?')[0]) : null
  let startTicks = Number(new URL(req.url || '/', 'http://acde.local').searchParams.get('StartTimeTicks')) || 0
  const up = httpRequest(
    { socketPath: paths.socket, path: req.url, method: req.method, headers: info ? { ...hopHeaders(req.headers), 'accept-encoding': 'identity' } : hopHeaders(req.headers), agent: false },
    (ur) => {
      const headers: Record<string, string | string[]> = {}
      for (const [k, v] of Object.entries(ur.headers)) {
        // hop-by-hop headers describe Jellyfin's connection to this backend, not ours to the page
        if (v === undefined || k === 'connection' || k === 'keep-alive' || k === 'transfer-encoding') continue
        headers[k] = v
      }
      const pathname = (req.url || '').split('?')[0]
      if (req.method === 'GET' && (pathname === '/Environment/Drives' || pathname === '/Environment/DefaultDirectoryBrowser')) {
        // Jellyfin's folder dialog: put the user's media folders and the sample library first (src/features.ts)
        const chunks: Buffer[] = []
        ur.on('data', (c) => chunks.push(c))
        ur.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          const body = rewriteBrowse(pathname, ur.statusCode || 0, text, featureCtx()) ?? text
          delete headers['content-length']
          res.writeHead(ur.statusCode || 502, { ...headers, 'content-length': String(Buffer.byteLength(body)) })
          res.end(body)
        })
        return
      }
      if (info && ur.statusCode === 200) {
        const chunks: Buffer[] = []
        ur.on('data', (c) => chunks.push(c))
        ur.on('end', () => {
          const raw = Buffer.concat(chunks)
          const auth = String(req.headers.authorization || req.headers['x-emby-authorization'] || '')
          const token = /Token="([^"]+)"/.exec(auth)?.[1] || String(req.headers['x-emby-token'] || '') || new URL(req.url || '/', 'http://acde.local').searchParams.get('api_key') || ''
          let body: Buffer = raw
          try {
            const changed = token ? rewritePlaybackInfo(info[1], raw.toString('utf8'), startTicks, token) : undefined
            if (changed !== undefined) body = Buffer.from(changed)
          } catch (e) {
            log(`playback info left as it was: ${(e as Error).message}`)
          }
          delete headers['content-length']
          res.writeHead(200, { ...headers, 'content-length': String(body.length) })
          res.end(body)
        })
        return
      }
      res.writeHead(ur.statusCode || 502, ur.statusMessage, headers)
      ur.pipe(res)
      res.on('close', () => ur.destroy())
    },
  )
  up.on('error', (e) => {
    log(`forward ${req.method} ${req.url}: ${e.message}`)
    if (res.headersSent) return res.destroy()
    res.writeHead(502, { 'content-type': 'application/json', 'retry-after': '1' })
    res.end(JSON.stringify({ error: 'jellyfin_unreachable', message: String(e.message || e) }))
  })
  if (info) {
    // the position to start at is in the request's body
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const body = Buffer.concat(chunks)
      try {
        const asked = JSON.parse(body.toString('utf8') || '{}')
        if (Number(asked.StartTimeTicks) > 0) startTicks = Number(asked.StartTimeTicks)
      } catch (e) {}
      up.end(body)
    })
  } else req.pipe(up)
  req.on('aborted', () => up.destroy())
}

// The web client (jellyfin-web, shipped inside the Jellyfin build) is served by this backend at the
// app's root. The window opens "/" and the runtime keeps that URL across a redirect, so a redirect to
// Jellyfin's own /web/ would leave every relative asset URL pointing at the wrong place.
const WEB = join(JF_DIR, 'jellyfin-web')
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.map': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.otf': 'font/otf', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml',
  '.webmanifest': 'application/manifest+json', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav',
  '.data': 'application/octet-stream', '.bin': 'application/octet-stream',
}

function staticFile(pathname: string): string | undefined {
  let p: string
  try {
    p = decodeURIComponent(pathname)
  } catch {
    return undefined
  }
  if (p === '/web' || p.startsWith('/web/')) p = p.slice(4) || '/'
  if (p === '/' || p === '') p = '/index.html'
  const file = normalize(join(WEB, p))
  if (!file.startsWith(WEB + '/')) return undefined
  try {
    return statSync(file).isFile() ? file : undefined
  } catch {
    return undefined
  }
}

function serveStatic(req: IncomingMessage, res: ServerResponse, file: string) {
  const st = statSync(file)
  const isIndex = file === join(WEB, 'index.html')
  // Always a full 200, with no validators: the runtime's HTTP client reports a 304 (which has no body
  // and no Content-Length) as a broken response, and the resource is then missing from the page.
  const head: Record<string, string> = {
    'content-type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream',
    'cache-control': 'no-store',
  }
  if (isIndex) {
    const html = indexHtml(file)
    head['content-length'] = String(Buffer.byteLength(html))
    res.writeHead(200, head)
    return res.end(req.method === 'HEAD' ? undefined : html)
  }
  const css = file.endsWith('.css') ? baseCss(WEB, basename(file)) : undefined
  if (css !== undefined) {
    head['content-length'] = String(Buffer.byteLength(css))
    res.writeHead(200, head)
    return res.end(req.method === 'HEAD' ? undefined : css)
  }
  head['content-length'] = String(st.size)
  res.writeHead(200, head)
  if (req.method === 'HEAD') return res.end()
  createReadStream(file).on('error', () => res.destroy()).pipe(res)
}

// Now and then (a few starts in a hundred on dopameos-20261205) the page receives index.html and then
// stops part of the way through the files it names: a script is never delivered, the ones after it never
// run, and the window stays blank for good. This small script is written into the document itself, so it
// runs even then. It notes every script as it arrives. When none has arrived for ten seconds and some are
// still missing, it asks for the missing ones again, in order (up to three times); if that does not help
// either, it says what to do instead of leaving a blank window. Only the scripts index.html itself names
// are watched (they are marked data-acde below), and one that fails outright is left alone. The last script, /acde/wait.js, is held
// by this backend until Jellyfin is up, so on its own it only counts as missing once the backend says
// Jellyfin is ready.
const WATCHDOG = `(function(){
var d = document, last = Date.now(), tries = 0, log = window.__acdeWatch = []
function mark(name){ return function(e){ var t = e.target; if (t && t.tagName === 'SCRIPT' && t.src) { t[name] = 1; last = Date.now() } } }
d.addEventListener('load', mark('__acdeDone'), true)
d.addEventListener('error', mark('__acdeFailed'), true)
function missing(){ return [].slice.call(d.querySelectorAll('script[data-acde][src]')).filter(function(s){ return !s.__acdeDone && !s.__acdeFailed }) }
function say(){
  var zh = (navigator.language || '').toLowerCase().indexOf('zh') === 0, b = d.createElement('div')
  b.setAttribute('role', 'alert')
  b.style.cssText = 'position:fixed;left:0;right:0;top:40%;text-align:center;font:16px/1.6 system-ui,sans-serif;color:#ddd;padding:0 2em;z-index:99999'
  b.textContent = zh ? 'Jellyfin 的页面没有加载完成。请关闭这个窗口，再从“应用”里重新打开 Jellyfin。' : 'The page did not finish loading. Close this window and open Jellyfin again.'
  ;(d.body || d.documentElement).appendChild(b)
}
function again(list){
  tries++
  log.push('again ' + tries + ': ' + list.length + ' from ' + list[0].src)
  var i = 0
  function next(){
    last = Date.now()
    if (i >= list.length) return
    var o = list[i++], n = d.createElement('script')
    if (o.type) n.type = o.type
    n.setAttribute('data-acde', '')
    n.src = o.src.replace(/[?&]again=[0-9]+/, '') + (o.src.indexOf('?') < 0 ? '?' : '&') + 'again=' + tries
    n.onload = next
    n.onerror = next
    o.__acdeDone = 1
    if (o.parentNode) o.parentNode.removeChild(o)
    d.head.appendChild(n)
  }
  next()
}
function check(){
  var m = missing()
  if (!m.length) return
  if (Date.now() - last < 10000) return setTimeout(check, 2000)
  if (m.length === 1 && m[0].src.indexOf('/acde/wait.js') >= 0) {
    var x = new XMLHttpRequest()
    x.open('GET', '/acde/status')
    x.onload = function(){
      var ready = false
      try { ready = JSON.parse(x.responseText).state === 'ready' } catch (e) {}
      if (!ready) last = Date.now()
      else if (m[0].__acdeAsked) { if (tries < 3) again(m); else return say() }
      else { m[0].__acdeAsked = 1; last = Date.now() - 5000 }
      setTimeout(check, 2000)
    }
    x.onerror = function(){ last = Date.now(); setTimeout(check, 2000) }
    x.send()
    return
  }
  if (tries >= 3) return say()
  again(m)
  setTimeout(check, 2000)
}
setTimeout(check, 4000)
})()`

let indexCache: { key: string; html: string } | undefined
function indexHtml(file: string): string {
  const st = statSync(file)
  const key = `${st.size}-${st.mtimeMs}`
  if (indexCache?.key !== key) {
    // The adapter's page script (start-up notice, names for unlabeled controls, the added features, the
    // actions the system agent can call) is loaded by one tag added to jellyfin-web's index.html.
    const html = readFileSync(file, 'utf8')
      .replace('<head>', '<head><script>' + WATCHDOG + '</script><script src="/acde-page/guard.js"></script><script src="/acde/known.js"></script><script type="module" src="/acde-page/boot.js"></script>')
      .replace('</head>', '<link rel="stylesheet" href="/acde-page/compat.css"></head>')
      // start-up notice, then a script the backend answers only when Jellyfin is up (see notice.js)
      .replace(/(<body[^>]*>)/, '$1<script src="/acde-page/notice.js"></script>')
      .replace('</body>', '<script src="/acde/wait.js"></script></body>')
      // the scripts the watchdog watches
      .replace(/<script(?=[^>]*\ssrc=)/g, '<script data-acde')
    indexCache = { key, html }
  }
  return indexCache.html
}

const server = createServer((req, res) => {
  const url = req.url || '/'
  const pathname = url.split('?')[0]
  if (DEBUG) {
    const t0 = Date.now()
    if (/^\/(Videos|Audio)\//i.test(pathname)) log(`DEBUG media ${req.method} ${pathname.slice(0, 60)} range=${req.headers.range || '-'}`)
    res.on('close', () => {
      if (!res.writableFinished) log(`DEBUG closed before finish: ${req.method} ${url.slice(0, 80)} after ${Date.now() - t0} ms (headersSent ${res.headersSent})`)
      else if (!pathname.includes('.') || /^\/(Videos|Audio)\//i.test(pathname)) log(`DEBUG done ${res.statusCode} ${req.method} ${url.slice(0, 80)} ${Date.now() - t0} ms`)
    })
  }
  if (url.startsWith('/acde/')) {
    void handleFeature(req, res, featureCtx()).then((done) => done ||
    handleExtra(req, res, { state: () => state, lastError: () => lastError, paths, fontCss: (key) => familyCss(WEB, key), serverId, storedServerId }))
    return
  }
  if (req.method === 'GET' || req.method === 'HEAD') {
    const file = staticFile(pathname)
    if (file) return serveStatic(req, res, file)
  }
  if (state !== 'ready') return whenReady(req, res)
  forward(req, res)
})

// WebSocket (Jellyfin's /socket): hand the raw connection to Jellyfin's socket.
server.on('upgrade', (req, socket, head) => {
  if (state !== 'ready') return socket.destroy()
  const up = connect(paths.socket, () => {
    let raw = `${req.method} ${req.url} HTTP/1.1\r\n`
    for (let i = 0; i < req.rawHeaders.length; i += 2) raw += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`
    up.write(raw + '\r\n')
    if (head?.length) up.write(head)
    up.pipe(socket)
    socket.pipe(up)
  })
  const end = () => {
    up.destroy()
    socket.destroy()
  }
  up.on('error', end)
  socket.on('error', end)
  up.on('close', end)
  socket.on('close', end)
})

// The runtime's HTTP client keeps connections and reuses them; a connection this server closed as idle
// makes the next request on it fail in the page. Never close an idle connection.
server.keepAliveTimeout = 0
server.headersTimeout = 0
server.requestTimeout = 0
server.timeout = 0
// The HTTP server does not listen on PORT itself. The runtime's client sends one request per connection
// ("Connection: close") and often reads slowly, because the page is busy; when Bun's HTTP server closes
// such a connection the client now and then sees it end before the whole body arrived ("payload reached
// EOF") and the stylesheet, script or API answer is lost. So the HTTP server listens on a socket of its
// own, and what listens on PORT is a plain byte relay to it: the relay hands every byte to the client
// and only then closes its side. It carries WebSocket upgrades as well.
const INNER = join(SOCKETS, 'http.sock')
mkdirSync(SOCKETS, { recursive: true })
rmSync(INNER, { force: true })
server.listen(INNER)
createNetServer({ allowHalfOpen: true }, (client) => {
  const up = connect(INNER)
  const pump = (from: Socket, to: Socket) => {
    from.on('data', (d: Buffer) => {
      if (!to.write(d)) {
        from.pause()
        to.once('drain', () => from.resume())
      }
    })
    from.on('end', () => to.end())
    from.on('error', () => to.destroy())
    from.on('close', () => !to.writableEnded && to.destroy())
  }
  pump(client, up)
  pump(up, client)
}).listen(PORT, () => log(`backend listening (PORT ${PORT})`))
void startJellyfin()
