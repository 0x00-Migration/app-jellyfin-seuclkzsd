// Routes of the adapter itself, under /acde/ (Jellyfin has nothing there).
import type { IncomingMessage, ServerResponse } from 'node:http'

export interface Ctx {
  state(): string
  lastError(): string
  fontCss(key: string): string | undefined
  serverId(): Promise<string> // '' when it cannot be read
  storedServerId(): string | undefined // from Jellyfin's data on disk: '' when there is none yet, undefined when unreadable
  paths: { media: string; data: string; config: string; cache: string; log: string; socket: string }
}

function json(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

// The web client remembers the server it signed in to by id, in the page's storage. When the app's data
// was reset (or the app reinstalled) while that storage stayed, it finds another id here and stops on a
// "server mismatch" page whose way out is a reload. This app only ever talks to its own server, so a
// remembered server with another id is one that no longer exists: this script forgets it before the client
// starts, and the client goes to the wizard or the sign-in page as on a first start.
// id: the server's id; '' when there is no server data yet (nothing remembered can be right);
// undefined when it is not known (do nothing).
function forget(id: string | undefined): string {
  if (id === undefined) return ''
  return (
    `;(function(id){try{var k='jellyfin_credentials',c=JSON.parse(localStorage.getItem(k)||'null');` +
    `if(c&&Array.isArray(c.Servers)){var keep=c.Servers.filter(function(s){return id&&(!s.Id||String(s.Id).toLowerCase()===id)});` +
    `if(keep.length!==c.Servers.length){c.Servers=keep;localStorage.setItem(k,JSON.stringify(c));` +
    `console.info('[jellyfin-app] forgot the sign-in of a server that is no longer here')}}}catch(e){}})(${JSON.stringify(id.toLowerCase())})\n`
  )
}

export async function handleExtra(req: IncomingMessage, res: ServerResponse, ctx: Ctx) {
  const url = new URL(req.url || '/', 'http://acde.local')
  if (url.pathname === '/acde/status') {
    return json(res, 200, { state: ctx.state(), message: ctx.lastError(), mediaDir: ctx.paths.media })
  }
  if (url.pathname === '/acde/known.js') {
    // first script of the page, answered at once: see forget()
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' })
    return res.end(forget(ctx.storedServerId()))
  }
  if (url.pathname === '/acde/wait.js') {
    // answered when Jellyfin is up (or will not come up): index.html loads this as a blocking script
    const t0 = Date.now()
    while (ctx.state() === 'starting' && Date.now() - t0 < 180_000 && !res.destroyed) await new Promise((r) => setTimeout(r, 100))
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' })
    let body = `/* jellyfin: ${ctx.state()} */\n`
    // again once the server answers, for an id that was not on disk when the page started
    if (ctx.state() === 'ready') body += forget((await ctx.serverId()) || undefined)
    return res.end(body)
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
