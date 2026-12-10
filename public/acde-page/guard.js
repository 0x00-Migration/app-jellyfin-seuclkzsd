// Keeps jellyfin-web from reloading the document.
//
// In Dopame a full navigation or reload of an app page stops the app's backend and starts it again, and
// the reloaded page asks for its scripts while no backend is listening: it stays blank. jellyfin-web is a
// single-page app that reloads in three places only (the end of the first-run wizard, after a password
// reset, after re-saving the server id); each time the reload only exists to start again from the login
// check. This script turns those reloads into an in-page route change, which does the same check. (That is
// enough for the first two. The third is on the "server mismatch" page, which a route change does not leave:
// the backend keeps that page from coming up at all, see forget() in src/extra.ts.)
;(function () {
  'use strict'
  // the page's first script has run: the watchdog written into index.html (src/server.ts) looks for this
  window.__acdeGuard = true
  var proto = window.Location && window.Location.prototype
  if (!proto) return
  var href = Object.getOwnPropertyDescriptor(proto, 'href')
  var soft = function (why) {
    console.info('[jellyfin-app] reload replaced by a route change (' + why + ')')
    try {
      window.dispatchEvent(new CustomEvent('acde-soft-reload', { detail: why }))
    } catch (e) {}
    // jellyfin-web's own router: asking for the home page runs its connection and sign-in check, which
    // is all the reload was for. (Setting location.hash does not make its router re-render here.)
    try {
      if (window.Emby && window.Emby.Page && typeof window.Emby.Page.show === 'function') {
        window.Emby.Page.show('/home')
        return
      }
    } catch (e) {}
    location.hash = location.hash === '#/home' ? '#/login' : '#/home'
  }
  var sameDocument = function (value) {
    if (value === '' || value == null) return true
    try {
      var to = new URL(String(value), location.href)
      var here = new URL(location.href)
      // a change of the fragment only is an ordinary in-page route change
      if (to.hash && to.hash !== here.hash) return false
      return to.origin === here.origin && to.pathname === here.pathname && to.search === here.search
    } catch (e) {
      return false
    }
  }
  try {
    if (href && href.set && href.configurable) {
      Object.defineProperty(proto, 'href', {
        configurable: true,
        enumerable: href.enumerable,
        get: href.get,
        set: function (value) {
          if (sameDocument(value)) return soft('location.href')
          return href.set.call(this, value)
        },
      })
    }
    var reload = proto.reload
    if (typeof reload === 'function') {
      proto.reload = function () {
        soft('location.reload')
      }
      // the start-up notice's Retry button needs the real thing
      window.__acdeHardReload = function () {
        reload.call(window.location)
      }
    }
  } catch (e) {
    console.warn('[jellyfin-app] reload guard not installed:', e && e.message)
  }
})()
