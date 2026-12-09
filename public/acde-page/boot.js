// The adapter's page script, loaded first by index.html (see indexHtml in src/server.ts).
// It runs inside jellyfin-web's page and never navigates: in Dopame a full navigation restarts the backend.
import { startFonts } from './fonts.js'

startFonts()
for (const part of ['./names.js', './features.js']) {
  import(part).catch((e) => console.warn('[jellyfin-app] ' + part + ' not loaded:', e && e.message))
}
import('./player.js').then((m) => m.startPlayer()).catch((e) => console.warn('[jellyfin-app] ./player.js not loaded:', e && e.message))
