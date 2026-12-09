// Fetches the programs and libraries that ship inside the app, at pinned versions and checksums, and
// unpacks them into vendor/ (which acde.config.jsonc lists in backend.files):
//
//   vendor/jellyfin   Jellyfin server, the official self-contained linux-x64 build (includes jellyfin-web)
//   vendor/ffmpeg     jellyfin-ffmpeg, the official portable linux64 build (ffmpeg, ffprobe)
//   vendor/lib        shared libraries Jellyfin loads that Dopame OS does not provide: ICU (.NET
//                     globalization) and fontconfig with freetype, expat, libpng, brotli (Skia, which
//                     Jellyfin uses to resize posters). From Debian 12 packages: the Debian mirror
//                     first, then snapshot.debian.org, where these exact files stay for good.
//
// Runs on `bun install` (postinstall) and by hand with `bun run fetch`. Nothing is downloaded when
// vendor/ already holds these versions. Set APP_FETCH_CACHE to keep the archives between runs.
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const ROOT = join(import.meta.dir, '..')
const VENDOR = join(ROOT, 'vendor')
const CACHE = process.env.APP_FETCH_CACHE || join(ROOT, '.cache')

interface Archive {
  file: string
  urls: string[]
  sha256: string
}

const JELLYFIN: Archive = {
  file: 'jellyfin_12.4-amd64.tar.xz',
  urls: [
    'https://repo.jellyfin.org/files/server/linux/stable/v12.4/amd64/jellyfin_12.4-amd64.tar.xz',
    'https://repo.jellyfin.org/files/server/linux/latest-stable/amd64/jellyfin_12.4-amd64.tar.xz',
  ],
  sha256: '29831bfda5699018d1d3058085c6b837fb31da34b5eab3c98259aa12da80375f',
}

const FFMPEG: Archive = {
  file: 'jellyfin-ffmpeg_8.1.3-2_portable_linux64-gpl.tar.xz',
  urls: ['https://github.com/jellyfin/jellyfin-ffmpeg/releases/download/v8.1.3-2/jellyfin-ffmpeg_8.1.3-2_portable_linux64-gpl.tar.xz'],
  sha256: '1df84d04c4322902dba81c290508cdf3d89524d210b9fe03154bea6c4e3bfbb6',
}

// Debian 12 (bookworm) packages as of the snapshot below; built against glibc 2.36 or older.
const DEBIAN_SNAPSHOT = 'https://snapshot.debian.org/archive/debian/20261201T000000Z/'
const DEBIAN_MIRROR = 'https://deb.debian.org/debian/'
const DEBS: { path: string; sha256: string }[] = [
  { path: 'pool/main/i/icu/libicu72_72.1-3+deb12u1_amd64.deb', sha256: 'f7f6f99c6d7b025914df2447fc93e11d22c44c0c8bdd8b6f36691c9e7ddcef88' },
  { path: 'pool/main/f/fontconfig/libfontconfig1_2.14.1-4_amd64.deb', sha256: '16ee38d374e064f534116dc442b086ef26f9831f1c0af7e5fb4fe4512e700649' },
  { path: 'pool/main/f/freetype/libfreetype6_2.12.1+dfsg-5+deb12u4_amd64.deb', sha256: '8043e479f73f29992d652e3f9dfe8b17f9780c7ea6330afe379ec5f9f188ac44' },
  { path: 'pool/main/e/expat/libexpat1_2.5.0-1+deb12u2_amd64.deb', sha256: '2255e62fc22a86d2c544b8a3f516da9aee19383ad5742722ab4ce7f66a30dbc8' },
  { path: 'pool/main/libp/libpng1.6/libpng16-16_1.6.39-2+deb12u5_amd64.deb', sha256: 'a56d64bfaa9da12aafb83347909e62e6fd5fd251e6b34c194065911a30359978' },
  { path: 'pool/main/b/brotli/libbrotli1_1.0.9-2+b6_amd64.deb', sha256: '563b4caec1aa5e876bd3355b36e7a38e1484baf5a293b48d1e8bd22db786e4d7' },
]
// what Jellyfin (through .NET and Skia) opens by name
const LIBS = ['libicuuc.so.72', 'libicui18n.so.72', 'libicudata.so.72', 'libfontconfig.so.1', 'libfreetype.so.6', 'libexpat.so.1', 'libpng16.so.16', 'libbrotlidec.so.1', 'libbrotlicommon.so.1']

function sha256(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256')
    createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject)
  })
}

function run(cmd: string, args: string[]) {
  const r = spawnSync(cmd, args, { stdio: 'inherit' })
  if (r.status !== 0) throw new Error(`fetch: ${cmd} ${args.slice(0, 2).join(' ')} … failed`)
}

/** The archive in the cache, downloaded and verified if it is not there yet. */
async function get(a: Archive): Promise<string> {
  const to = join(CACHE, a.file)
  if (existsSync(to) && (await sha256(to)) === a.sha256) return to
  let last = ''
  for (const url of a.urls) {
    console.log(`fetch: downloading ${a.file}`)
    // -C -: go on from what an interrupted run left; give up on a source only when it has stalled
    // (under 2 kB/s for a minute), not when it is merely slow
    const r = spawnSync('curl', ['-fL', '-C', '-', '--retry', '3', '--retry-delay', '2', '--connect-timeout', '30', '--speed-limit', '2000', '--speed-time', '60', '-sS', '-o', to + '.part', url], { stdio: 'inherit' })
    if (r.status !== 0) {
      last = `download failed: ${url}`
      continue
    }
    const got = await sha256(to + '.part')
    if (got !== a.sha256) {
      rmSync(to + '.part', { force: true })
      last = `${a.file}: SHA-256 is ${got}, expected ${a.sha256} (${url})`
      continue
    }
    renameSync(to + '.part', to)
    return to
  }
  throw new Error('fetch: ' + last)
}

/** A .deb is an ar archive; its files are in the member data.tar.* */
function debData(deb: string, outDir: string): string {
  const b = readFileSync(deb)
  if (b.subarray(0, 8).toString('latin1') !== '!<arch>\n') throw new Error(`fetch: ${deb} is not a .deb`)
  for (let off = 8; off + 60 <= b.length; ) {
    const name = b.subarray(off, off + 16).toString('latin1').trim().replace(/\/$/, '')
    const size = Number(b.subarray(off + 48, off + 58).toString('latin1').trim())
    const start = off + 60
    if (name.startsWith('data.tar')) {
      const out = join(outDir, name)
      writeFileSync(out, b.subarray(start, start + size))
      return out
    }
    off = start + size + (size % 2)
  }
  throw new Error(`fetch: no data.tar in ${deb}`)
}

// Dopame OS runs an app's backend in a sandbox that has no /lib64/ld-linux-x86-64.so.2, the dynamic
// loader every ordinary Linux program names in its ELF header: starting such a program fails with
// "No such file or directory". The system's loader is still reachable there, under another path. So the
// loader path inside the bundled programs is rewritten to LOADER_LINK (not longer than the original, so
// the bytes are replaced in place), and the backend makes that path a link to the loader it finds at
// start (see prepareLoader in src/server.ts).
const LOADER_ORIGINAL = '/lib64/ld-linux-x86-64.so.2'
const LOADER_LINK = '/tmp/jellyfin-acde/ld.so'
const INTERP_REV = 'interp1'

function patchLoader(file: string) {
  const b = readFileSync(file)
  const from = Buffer.from(LOADER_ORIGINAL + '\0', 'latin1')
  const at = b.subarray(0, 8192).indexOf(from)
  if (at < 0) {
    if (b.subarray(0, 8192).includes(Buffer.from(LOADER_LINK + '\0', 'latin1'))) return
    throw new Error(`fetch: ${file}: no ${LOADER_ORIGINAL} in its ELF header`)
  }
  const to = Buffer.alloc(from.length) // NUL padded
  to.write(LOADER_LINK, 'latin1')
  to.copy(b, at)
  writeFileSync(file, b)
  chmodSync(file, 0o755)
}

function stamped(name: string, want: string, check: string) {
  const stamp = join(VENDOR, `.${name}.version`)
  return existsSync(check) && existsSync(stamp) && readFileSync(stamp, 'utf8').trim() === want
}
const stamp = (name: string, want: string) => writeFileSync(join(VENDOR, `.${name}.version`), want + '\n')

mkdirSync(VENDOR, { recursive: true })
mkdirSync(CACHE, { recursive: true })

if (stamped('jellyfin', `${JELLYFIN.sha256} ${INTERP_REV}`, join(VENDOR, 'jellyfin', 'jellyfin'))) console.log('fetch: jellyfin is in vendor/')
else {
  rmSync(join(VENDOR, 'jellyfin'), { recursive: true, force: true })
  const archive = await get(JELLYFIN)
  run('tar', ['-xJf', archive, '-C', VENDOR]) // the archive holds one directory, jellyfin/
  patchLoader(join(VENDOR, 'jellyfin', 'jellyfin'))
  stamp('jellyfin', `${JELLYFIN.sha256} ${INTERP_REV}`)
  console.log('fetch: unpacked jellyfin')
}

if (stamped('ffmpeg', `${FFMPEG.sha256} ${INTERP_REV}`, join(VENDOR, 'ffmpeg', 'ffmpeg'))) console.log('fetch: ffmpeg is in vendor/')
else {
  rmSync(join(VENDOR, 'ffmpeg'), { recursive: true, force: true })
  const archive = await get(FFMPEG)
  mkdirSync(join(VENDOR, 'ffmpeg'), { recursive: true })
  run('tar', ['-xJf', archive, '-C', join(VENDOR, 'ffmpeg')]) // ffmpeg and ffprobe at its top
  patchLoader(join(VENDOR, 'ffmpeg', 'ffmpeg'))
  patchLoader(join(VENDOR, 'ffmpeg', 'ffprobe'))
  stamp('ffmpeg', `${FFMPEG.sha256} ${INTERP_REV}`)
  console.log('fetch: unpacked ffmpeg')
}

const libsWant = DEBS.map((d) => d.sha256).join(' ')
if (stamped('lib', libsWant, join(VENDOR, 'lib', LIBS[0]))) console.log('fetch: libraries are in vendor/')
else {
  // filled in a staging folder and renamed at the end: after a failed download there is no vendor/lib,
  // and acdev check / build stop instead of packing an app without its libraries
  const final = join(VENDOR, 'lib')
  const lib = join(VENDOR, '.lib-staging')
  const tmp = join(CACHE, 'deb-unpack')
  rmSync(final, { recursive: true, force: true })
  rmSync(lib, { recursive: true, force: true })
  rmSync(tmp, { recursive: true, force: true })
  mkdirSync(lib, { recursive: true })
  mkdirSync(tmp, { recursive: true })
  for (const d of DEBS) {
    const file = d.path.split('/').pop()!
    const deb = await get({ file, urls: [DEBIAN_MIRROR + d.path, DEBIAN_SNAPSHOT + d.path], sha256: d.sha256 })
    const data = debData(deb, tmp)
    run('tar', ['-xf', data, '-C', tmp])
    rmSync(data, { force: true })
  }
  // each library as one real file under the name it is opened by (no symlink chains in the package)
  // (Debian puts some under /usr/lib and some under /lib)
  const dirs = [join(tmp, 'usr', 'lib', 'x86_64-linux-gnu'), join(tmp, 'lib', 'x86_64-linux-gnu')].filter((d) => existsSync(d))
  for (const name of LIBS) {
    const dir = dirs.find((d) => existsSync(join(d, name)))
    if (!dir) throw new Error(`fetch: ${name} is not in the Debian packages`)
    copyFileSync(realpathSync(join(dir, name)), join(lib, name))
  }
  // their licences travel with them
  const docs = join(tmp, 'usr', 'share', 'doc')
  mkdirSync(join(lib, 'licenses'), { recursive: true })
  for (const pkg of readdirSync(docs)) {
    const c = join(docs, pkg, 'copyright')
    if (existsSync(c) && statSync(c).isFile()) copyFileSync(c, join(lib, 'licenses', `${pkg}.copyright`))
  }
  rmSync(tmp, { recursive: true, force: true })
  renameSync(lib, final)
  stamp('lib', libsWant)
  console.log('fetch: unpacked libraries')
}
