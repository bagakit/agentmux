const assert = require('node:assert/strict')

module.exports = async function rulerReturn({ window, read, until, settle, frame }) {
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
    operations.push({ width, before, afterJump, readsBeforeReturn, returned })
  }
  window.webContents.debugger.detach()
  return operations
}
