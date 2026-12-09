// A notice over the page while the bundled Jellyfin server starts, and a readable error if it does not.
//
// A classic script at the top of <body>, so it runs at once. The tag after it in index.html,
// <script src="/acde/wait.js">, is answered by the backend only when Jellyfin is up; until then the
// parser waits there, so jellyfin-web's own (deferred) scripts do not start and cannot decide, after
// their connection timeout, that the server is unavailable. Start-up takes a few seconds, and longer
// the first time, when Jellyfin creates its database.
;(function () {
  'use strict'
  var zh = (navigator.language || 'en').toLowerCase().indexOf('zh') === 0
  var t = zh
    ? { starting: '正在启动 Jellyfin 媒体服务器…', first: '首次启动需要初始化数据库，请稍候。', seconds: ' 秒', failed: 'Jellyfin 媒体服务器没有启动成功', retry: '重试' }
    : { starting: 'Starting the Jellyfin media server…', first: 'The first start sets up its database; this takes a little longer.', seconds: ' s', failed: 'The Jellyfin media server did not start', retry: 'Retry' }

  var box = document.createElement('div')
  box.id = 'acde-start-notice'
  box.setAttribute('role', 'status')
  box.setAttribute('aria-live', 'polite')
  box.style.cssText =
    'position:fixed;top:0;left:0;right:0;bottom:0;z-index:2147483000;display:none;align-items:center;justify-content:center;background:#101010;color:#e8e8e8;font:16px/1.6 system-ui,sans-serif;text-align:center'
  var inner = document.createElement('div')
  inner.style.cssText = 'max-width:520px;padding:32px'
  var title = document.createElement('p')
  title.style.cssText = 'font-size:20px;margin:0 0 8px'
  var detail = document.createElement('p')
  detail.style.cssText = 'margin:0;color:#b0b0b0;white-space:pre-wrap'
  var retry = document.createElement('button')
  retry.type = 'button'
  retry.textContent = t.retry
  retry.style.cssText = 'display:none;margin:16px auto 0;padding:8px 20px;font:inherit;border-radius:6px;border:0;background:#00a4dc;color:#fff'
  // a real reload restarts the backend, which starts Jellyfin again
  retry.onclick = function () {
    if (window.__acdeHardReload) window.__acdeHardReload()
    else location.reload()
  }
  inner.appendChild(title)
  inner.appendChild(detail)
  inner.appendChild(retry)
  box.appendChild(inner)
  document.body.appendChild(box)

  var n = 0
  function tick() {
    fetch('/acde/status', { cache: 'no-store' })
      .then(function (r) { return r.json() })
      .catch(function () { return { state: 'starting' } })
      .then(function (s) {
        if (s.state === 'ready') {
          box.remove()
          return
        }
        box.style.display = 'flex'
        if (s.state === 'stopped') {
          title.textContent = t.failed
          detail.textContent = s.message || ''
          retry.style.display = 'block'
        } else {
          title.textContent = t.starting
          detail.textContent = (n >= 6 ? t.first + '\n' : '') + (n ? n + t.seconds : '')
          retry.style.display = 'none'
          n++
        }
        setTimeout(tick, 1000)
      })
  }
  tick()

  // The actions agents can call are answered by a module; it is loaded from here, at the top of <body>,
  // so that it registers them while the server is still starting (the module scripts in <head> only run
  // after the tag that waits for the server).
  import('/acde-page/actions.js').catch(function (e) {
    console.warn('[jellyfin-app] actions not loaded:', e && e.message)
  })
})()
