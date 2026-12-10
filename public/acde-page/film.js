// Time in the film, as against time in what the <video> element holds.
//
// A large file reaches the page a section at a time (src/features.ts, "large files"): the element then
// holds only the section that starts at `start` seconds of the film, and its own clock starts at zero.
// Everything in this folder that reads or sets a position goes through these three functions.

export function section(v) {
  const src = (v && (v.currentSrc || v.src)) || ''
  if (!src.includes('/acde/window.mp4')) return null
  const q = new URL(src, location.href).searchParams
  const start = Number(q.get('start')) || 0
  const total = Number(q.get('total')) || 0
  return total > 0 ? { start, total } : null
}

// The web client seeks inside whatever the element says is seekable, by setting the element's clock to the
// time in the film; in a section that lands past its end and the film "ends". An element holding a
// section therefore reports nothing seekable, and the web client asks the server for the stream again
// from the new place, which is how it treats every stream that starts at an offset.
const seekable = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'seekable')
if (seekable && seekable.get && seekable.configurable) {
  const none = { length: 0, start: () => 0, end: () => 0 }
  Object.defineProperty(HTMLMediaElement.prototype, 'seekable', {
    configurable: true,
    enumerable: seekable.enumerable,
    get() {
      return section(this) ? none : seekable.get.call(this)
    },
  })
}

// When a stream starts, the web client also puts the element's clock at the position it asked the server
// for. A section already starts there, so that would skip as far again; a section's clock is left alone.
const clock = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')
if (clock && clock.get && clock.set && clock.configurable) {
  Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
    configurable: true,
    enumerable: clock.enumerable,
    get() {
      return clock.get.call(this)
    },
    set(value) {
      if (!section(this)) clock.set.call(this, value)
    },
  })
}

export function filmTime(v) {
  const s = section(v)
  return (s ? s.start : 0) + (v.currentTime || 0)
}

export function filmDuration(v) {
  const s = section(v)
  if (s) return s.total
  return Number.isFinite(v.duration) ? v.duration : null
}

// Moving within a film that plays in sections is a seek on the player's own progress slider: the web
// client then asks the server for the stream again from there, as it does for any transcoded stream.
export function seekFilm(v, seconds) {
  const s = section(v)
  if (!s) {
    v.currentTime = Math.min(seconds, Number.isFinite(v.duration) ? Math.max(0, v.duration - 1) : seconds)
    return v.currentTime
  }
  const to = Math.max(0, Math.min(seconds, s.total - 1))
  const slider = document.querySelector('.osdPositionSlider')
  if (!slider) throw new Error('the player has no progress slider')
  slider.value = String((to / s.total) * 100)
  slider.dispatchEvent(new Event('change', { bubbles: true }))
  return to
}
