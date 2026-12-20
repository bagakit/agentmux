const assert = require('node:assert/strict')
const { contentTracing } = require('electron')
const { readFile } = require('node:fs/promises')
const { join } = require('node:path')

// Count style resolutions too. Chromium can resolve descendants inside
// Layout without including them in UpdateLayoutTree's elementCount.
async function measureReadingInsets({ window, read, settle, temporary }) {
  const measure = () => read(() => ({
    height: Math.ceil(document.querySelector('.activity-ruler').getBoundingClientRect().height),
    inset: parseFloat(getComputedStyle(document.querySelector('.activity-feed')).scrollPaddingTop),
    viewport: document.querySelector('.activity-feed').clientHeight,
    turns: document.querySelectorAll('.activity-feed .log-turn').length
  }))
  await settle()
  const before = await measure()
  assert.ok(before.turns >= 30 && before.height === before.inset && before.height > 0)
  await contentTracing.startRecording({ included_categories: [
    'devtools.timeline', 'blink', 'disabled-by-default-devtools.timeline.invalidationTracking'
  ] })
  let file
  try {
    await read(() => {
      const ruler = document.querySelector('.activity-ruler')
      ruler.style.minHeight = Math.ceil(ruler.getBoundingClientRect().height) + 12 + 'px'
      window.readingDensityPreview.reserve(66)
    })
    await settle()
  } finally { file = await contentTracing.stopRecording(join(temporary, 'ruler-inset.json')) }
  const changed = await measure()
  assert.ok(changed.height > before.height && changed.inset === changed.height)
  assert.equal(changed.viewport, before.viewport - 66 - 8)
  const { traceEvents } = JSON.parse(await readFile(file, 'utf8'))
  const pid = window.webContents.getOSProcessId()
  const elements = traceEvents.filter(e => e.pid === pid && e.name === 'UpdateLayoutTree' && e.ph === 'X').map(e => e.args.elementCount)
  assert.ok(elements.length && elements.every(Number.isFinite) && elements.some(n => n > 0))
  assert.ok(Math.max(...elements) < before.turns, 'Ruler inset invalidated retained messages: ' + elements)
  const resolutions = traceEvents.filter(e => e.pid === pid && e.name === 'StyleResolver::ResolveStyle').length
  assert.ok(resolutions > 0 && resolutions < before.turns * 2, 'Reading inset style resolutions: ' + resolutions)
  await read(() => {
    document.querySelector('.activity-ruler').style.removeProperty('min-height')
    window.readingDensityPreview.reserve(0)
  })
  await settle()
  assert.deepEqual(await measure(), before)
  return { before, changed, elements, resolutions }
}

module.exports = async function rulerReturn({ window, read, until, settle, frame, temporary }) {
  const operations = []
  const press = keyCode => {
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode })
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode })
  }
  const click = ({ x, y }) => {
    window.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
    window.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
  }
  window.webContents.debugger.attach()
  await until(() => Boolean(window.readingDensityPreview))
  for (const width of [900, 332]) {
    window.setContentSize(width, 648)
    await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [
      { name: 'prefers-reduced-motion', value: width === 332 ? 'reduce' : 'no-preference' }
    ] })
    await read(`window.readingDensityPreview.appearance('${width === 332 ? 'light' : 'dark'}')`)
    await until(() => Boolean(document.querySelector('[data-native-record-id="earlier-14"]') && document.querySelector('.activity-ruler__track')))
    const inset = width === 900 ? await measureReadingInsets({ window, read, settle, temporary }) : undefined
    // Establish a place halfway down the retained originals before operating the actual timeline.
    await read(() => document.querySelector('[data-native-record-id="earlier-14"]').scrollIntoView({ block: 'center' }))
    await until(() => document.querySelector('.activity-ruler__in-view')?.textContent.includes('正在看第'))
    await settle()
    const before = await read(() => {
      const feed = document.querySelector('.activity-feed'), row = document.querySelector('[data-native-record-id="earlier-14"]')
      const bounds = row.getBoundingClientRect(), v = feed.getBoundingClientRect()
      return { offset: bounds.top - v.top, original: row.textContent, draft: document.querySelector('textarea').value,
        reads: window.readingDensityPreview.reads.length, top: feed.scrollTop,
        range: document.querySelector('.activity-ruler__in-view').textContent }
    })
    assert.ok(before.top > 150 && before.original.length > 10 && before.draft.length > 0)
    if (width === 900) {
      await read(() => document.querySelector('.activity-ruler__track').focus({ preventScroll: true }))
      press('End')
    } else {
      click(await read(() => {
        const r = document.querySelector('.activity-ruler__track').getBoundingClientRect()
        return { x: Math.floor(r.right - 1), y: Math.round(r.top + r.height / 2) }
      }))
    }
    await until(() => Boolean(document.querySelector('.conversation-ruler__return button')))
    await settle()
    const afterJump = await read(() => ({ top: document.querySelector('.activity-feed').scrollTop,
      reads: window.readingDensityPreview.reads.length, range: document.querySelector('.activity-ruler__in-view')?.textContent,
      selected: document.querySelector('.activity-ruler__track').getAttribute('aria-valuenow') }))
    assert.ok(Math.abs(afterJump.top - before.top) > 100)
    assert.equal(afterJump.reads, before.reads)
    await frame(`ruler-jump-${width}.png`)
    if (width === 900) {
      await read(() => window.readingDensityPreview.append())
      await until(() => document.querySelector('[data-native-record-id="later-progress"]'))
    }
    const readsBeforeReturn = await read(() => window.readingDensityPreview.reads.length)
    const buttonCenter = await read(() => {
      const b = document.querySelector('.conversation-ruler__return button'), r = b.getBoundingClientRect()
      const x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2)
      return b.contains(document.elementFromPoint(x, y)) ? { x, y } : null
    })
    assert.ok(buttonCenter, 'Return is visible and actionable')
    click(buttonCenter)
    await until(() => !document.querySelector('.conversation-ruler__return'))
    const returned = await read(() => {
      const row = document.querySelector('[data-native-record-id="earlier-14"]'), feed = document.querySelector('.activity-feed')
      return { offset: row.getBoundingClientRect().top - feed.getBoundingClientRect().top, original: row.textContent,
        reads: window.readingDensityPreview.reads.length, draft: document.querySelector('textarea').value,
        fit: feed.scrollWidth <= feed.clientWidth + 1, focused: document.activeElement.matches('.activity-ruler__track'),
        reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
        controls: window.readingDensityPreview.controls }
    })
    assert.ok(Math.abs(before.offset - returned.offset) <= 2, 'Return restores the same original and screen offset: ' + JSON.stringify({ before, returned }))
    assert.equal(returned.original, before.original)
    assert.equal(returned.draft, before.draft)
    assert.equal(returned.reads, readsBeforeReturn)
    assert.equal(returned.fit && returned.focused, true)
    assert.equal(returned.reducedMotion, width === 332)
    assert.deepEqual(returned.controls, [])
    await frame(`ruler-return-${width}.png`)
    operations.push({ width, inset, before, afterJump, readsBeforeReturn, returned })
  }
  window.webContents.debugger.detach()
  return operations
}
