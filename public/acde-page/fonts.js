// Adds the CJK font faces the page needs, one family at a time (see src/fonts.ts for why they are not
// in the main stylesheet). The family follows the display language jellyfin-web sets on <html lang>,
// and before that the system language.
const FAMILY = [
  [/^zh-(tw|hant)/i, 'TC'],
  [/^zh-hk/i, 'HK'],
  [/^zh/i, 'SC'],
  [/^ja/i, 'JP'],
  [/^ko/i, 'KR'],
]
const loaded = new Set()

function familyFor(lang) {
  for (const [re, key] of FAMILY) if (re.test(lang || '')) return key
  return undefined
}

function add(key) {
  if (!key || loaded.has(key)) return
  loaded.add(key)
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = '/acde/fonts/' + key + '.css'
  link.dataset.acde = 'fonts-' + key
  document.head.append(link)
}

export function startFonts() {
  add(familyFor(navigator.language))
  const html = document.documentElement
  add(familyFor(html.lang))
  new MutationObserver(() => add(familyFor(html.lang))).observe(html, { attributes: true, attributeFilter: ['lang'] })
}
