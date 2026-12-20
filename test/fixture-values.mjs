/** Shared browser/Node fixtures, derived from the module location rather than a machine root. */
const moduleLocation = import.meta.url
const fixtureBase = new URL('../fixture/', moduleLocation)
const fixtureRoot = decodeURIComponent(fixtureBase.pathname).replace(/\/$/, '')

export function fixturePath(relativePath) {
  return `${fixtureRoot}/${relativePath}`
}

export function fixtureFileUrl(relativePath) {
  const url = new URL('file:' + fixtureBase.pathname)
  url.pathname = fixturePath(relativePath)
  return url.href
}

/** Relative instants keep packet format tests independent of a calendar date. */
export function fixtureIso(offsetMs = 0) {
  const dayMs = 24 * 60 * 60 * 1000
  return new Date(dayMs + offsetMs).toISOString()
}

/** Exact Unix-zero-relative fixture instants; offsets preserve ordering and sentinels. */
export function fixtureEpoch(days, seconds = 0, milliseconds = 0) {
  return days * 24 * 60 * 60 * 1_000 + seconds * 1_000 + milliseconds
}

export function fixtureDay(days) {
  return new Date(fixtureEpoch(days)).toISOString().slice(0, 10)
}

export function fixtureClock(hour, minute, second) {
  const parts = second === undefined ? [hour, minute] : [hour, minute, second]
  return parts.map(value => String(value).padStart(2, '0')).join(':')
}

export function fixtureDayLabel(days) {
  return new Date(fixtureEpoch(days)).toLocaleDateString('en-US', {
    timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric'
  })
}
