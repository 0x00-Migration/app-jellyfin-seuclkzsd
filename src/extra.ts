// Routes of the adapter itself, under /acde/ (Jellyfin has nothing there).
import type { IncomingMessage, ServerResponse } from 'node:http'

export interface Ctx {
  state(): string
  lastError(): string
  fontCss(key: string): string | undefined
  paths: { media: string; data: string; config: string; cache: string; log: string; socket: string }
}

function json(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

export async function handleExtra(req: IncomingMessage, res: ServerResponse, ctx: Ctx) {
  const url = new URL(req.url || '/', 'http://acde.local')
  if (url.pathname === '/acde/status') {
    return json(res, 200, { state: ctx.state(), message: ctx.lastError(), mediaDir: ctx.paths.media })
  }
  if (url.pathname === '/acde/wait.js') {
    // answered when Jellyfin is up (or will not come up): index.html loads this as a blocking script
    const t0 = Date.now()
    while (ctx.state() === 'starting' && Date.now() - t0 < 180_000 && !res.destroyed) await new Promise((r) => setTimeout(r, 100))
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' })
    return res.end(`/* jellyfin: ${ctx.state()} */\n`)
  }
  const font = /^\/acde\/fonts\/([A-Za-z]{2})\.css$/.exec(url.pathname)
  if (font) {
    const css = ctx.fontCss(font[1])
    if (css !== undefined) {
      res.writeHead(200, { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-store', 'content-length': String(Buffer.byteLength(css)) })
      return res.end(css)
    }
  }
  return json(res, 404, { error: 'not_found' })
}
