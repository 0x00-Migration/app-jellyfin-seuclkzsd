// Font faces on demand.
//
// jellyfin-web's stylesheet declares about 1100 font files: Noto Sans for Latin, Greek, Cyrillic, ...
// (16 files) and Noto Sans JP / KR / HK / TC / SC cut into some 200 unicode-range subsets each. A browser
// downloads a subset only when a character on the page needs it. Dopame's renderer downloads every
// declared face as soon as the stylesheet loads: 1100 requests at once (26 MB), more than the backend's
// accept queue holds, so some fail and the page starts slowly.
//
// So the big stylesheet is served without the CJK faces, and each CJK family is its own stylesheet under
// /acde/fonts/, which the page script adds for the language in use (public/acde-page/fonts.js). Text in
// other scripts falls back to the system's fonts, as the font stack in jellyfin-web's CSS already allows.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const FACE = /@font-face\{[^}]*\}/g
const FAMILY = /font-family:\s*["']?([^;"'}]+)["']?/
export const CJK: Record<string, string> = { SC: 'Noto Sans SC', TC: 'Noto Sans TC', HK: 'Noto Sans HK', JP: 'Noto Sans JP', KR: 'Noto Sans KR' }

interface Split {
  base: Map<string, string> // css file name -> css without the CJK faces
  families: Map<string, string> // SC, TC, ... -> css with only that family's faces
}
let split: Split | undefined

function build(webDir: string): Split {
  const base = new Map<string, string>()
  const parts = new Map<string, string[]>()
  const cjkNames = new Map(Object.entries(CJK).map(([k, v]) => [v, k]))
  for (const name of readdirSync(webDir)) {
    if (!name.endsWith('.css')) continue
    const file = join(webDir, name)
    if (statSync(file).size < 50_000) continue
    const css = readFileSync(file, 'utf8')
    if ((css.match(FACE) || []).length < 50) continue
    const kept = css.replace(FACE, (face) => {
      const key = cjkNames.get((FAMILY.exec(face)?.[1] || '').trim())
      if (!key) return face
      // the family stylesheets live under /acde/fonts/, so their file URLs must not be relative
      const abs = face.replace(/url\((["']?)(?!data:|https?:|\/)([^)"']+)\1\)/g, 'url(/$2)')
      if (!parts.has(key)) parts.set(key, [])
      parts.get(key)!.push(abs)
      return ''
    })
    base.set(name, kept)
  }
  const families = new Map<string, string>()
  for (const [k, faces] of parts) families.set(k, faces.join('\n'))
  return { base, families }
}

/** The stylesheet to serve in place of webDir/name, or undefined when the file is served as it is. */
export function baseCss(webDir: string, name: string): string | undefined {
  split ??= build(webDir)
  return split.base.get(name)
}

/** The faces of one CJK family (key: SC, TC, HK, JP, KR). */
export function familyCss(webDir: string, key: string): string | undefined {
  split ??= build(webDir)
  return split.families.get(key.toUpperCase())
}
