const assert = require('node:assert/strict')

module.exports = async function exerciseRetry({ window, read, until, frame, keyboardActivate }) {
  const measure = () => read(() => {
    const feed = document.querySelector('.activity-feed')
    const overlay = feed.parentElement.querySelector('.activity-feed__overlay')
    const notice = overlay.querySelector('.activity-feed__reading-service').getBoundingClientRect()
    const targets = ['.service-disclosure__trigger', '.conversation-reading-retry', '.reading-find__trigger'].map(selector => {
      const button = feed.parentElement.querySelector(selector)
      const rect = button.getBoundingClientRect()
      return { hittable: button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)), top: rect.top, bottom: rect.bottom }
    })
    return { height: notice.height, position: getComputedStyle(overlay).position, insideScroller: feed.contains(overlay),
      compact: Math.abs(targets[0].top - targets[1].top) <= 1, targets,
      duplicates: document.querySelectorAll('[data-conversation-current-entry], .activity-feed .full-page-loading').length }
  })
  function check(geometry) {
    assert.equal(geometry.position, 'absolute')
    assert.equal(geometry.insideScroller, false)
    assert.ok(geometry.compact && geometry.height > 0 && geometry.targets.every(target => target.hittable),
      'The notice is one floating row; its two controls and Find remain independently reachable')
    assert.equal(geometry.duplicates, 0, 'Recovery owns one visible action and no loading scene')
  }
  await until(() => document.querySelector('.activity-feed__reading-service [aria-label="Retry reading"]:enabled'))
  await frame('failure-wide.png'); const wide = await measure(); check(wide)
  window.setContentSize(332, 600)
  await read(() => window.readingDensityPreview.appearance('light'))
  await frame('failure-narrow.png'); const narrow = await measure(); check(narrow)
  await keyboardActivate('.activity-feed__reading-service .service-disclosure__trigger')
  await until(() => document.querySelector('.service-disclosure__details:popover-open')?.innerText.includes('The original conversation source could not be read.'))
  await frame('failure-details.png')
  await keyboardActivate('.service-disclosure__details:popover-open [aria-label^="Collapse service details"]')

  // Splitting a large window leaves its media queries wide while the reader is narrow.
  window.setContentSize(1000, 475)
  await read(() => {
    const pane = document.querySelector('.reading-density-preview')
    pane.style.width = '332px'
    pane.style.marginLeft = 'auto'
  })
  await keyboardActivate('.reading-find__trigger')
  await until(() => document.activeElement?.matches('.reading-find__field input'))
  const targets = await read(() => {
    function targetCenter(selector) {
      const target = document.querySelector(selector)
      const rect = target.getBoundingClientRect()
      const x = Math.round(rect.left + rect.width / 2), y = Math.round(rect.top + rect.height / 2)
      return { x, y, hittable: target.contains(document.elementFromPoint(x, y)) }
    }
    return { retry: targetCenter('.conversation-reading-retry'), find: targetCenter('.reading-find__field input') }
  })
  assert.ok(targets.retry.hittable && targets.find.hittable, 'Both Find and the original Retry receive pointer input in a split pane')
  await read(() => window.readingDensityPreview.armRetry())
  for (const type of ['mouseDown', 'mouseUp']) {
    window.webContents.sendInputEvent({ type, x: targets.retry.x, y: targets.retry.y, button: 'left', clickCount: 1 })
  }
  await until(() => document.querySelector('.conversation-reading-retry[aria-busy="true"]:disabled'))
  await frame('retry-narrow.png'); const busy = await measure(); check(busy)
  assert.equal(busy.height, narrow.height)
  await read(() => window.readingDensityPreview.finishRetry())
  await until(() => document.querySelector('[data-native-record-id="final-reply"] .log-turn__body') && !document.querySelector('.activity-feed__reading-service'))
  assert.equal(await read(() => document.querySelector('textarea').value === window.readingDensityPreview.data.expected.draft), true)
  await read(() => {
    const feed = document.querySelector('.activity-feed')
    feed.scrollTop = feed.scrollHeight
    document.querySelector('.reading-find__field input').focus()
  })
  await window.webContents.insertText('已确认重复')
  await until(() => document.querySelector('.reading-find__count')?.textContent === '1 / 1')
  await keyboardActivate('[aria-label="Next match"]')
  const match = await read(() => {
    const [, highlight] = [...CSS.highlights].find(([id]) => id.endsWith('-current'))
    const [range] = highlight
    const rect = range.getBoundingClientRect()
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    return { text: range.toString(), hittable: range.startContainer.parentElement.contains(hit),
      top: rect.top, bottom: rect.bottom, rulerBottom: document.querySelector('.activity-ruler').getBoundingClientRect().bottom,
      feedBottom: document.querySelector('.activity-feed').getBoundingClientRect().bottom }
  })
  assert.equal(match.text, '已确认重复')
  assert.ok(match.hittable && match.top >= match.rulerBottom - 1 && match.bottom <= match.feedBottom + 1,
    'The only match is readable between the sticky ruler and the bottom of the feed: ' + JSON.stringify(match))
  await frame('split-find-match.png')
  await keyboardActivate('[aria-label="Close find"]')
  // The offscreen BrowserWindow must deliver keyboard focus just like the active Region.
  const cdp = window.webContents.debugger
  cdp.attach()
  await cdp.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
  // Check the lower obstruction with an actual later record beyond the match.
  await read(() => window.readingDensityPreview.append())
  await until(() => document.querySelector('[data-native-record-id="later-progress"]'))
  await read(() => {
    const pane = document.querySelector('.reading-density-preview')
    Object.assign(pane.style, { position: 'absolute', width: '320px', height: '425px', left: '240px', top: '20px', margin: '0' })
  })
  const record = '[data-native-record-id="progress-one"]'
  await keyboardActivate(record + ' [aria-label="Message details"]')
  await until(() => document.querySelector('.conversation-detail-popover')?.style.visibility === 'visible')
  assert.equal(await read(() => {
    const panel = document.querySelector('.conversation-detail-popover').getBoundingClientRect()
    const pane = document.querySelector('.activity-feed').getBoundingClientRect()
    return panel.left >= pane.left && panel.right <= pane.right
  }), true, 'Message information stays inside the original split')
  await keyboardActivate('.conversation-detail-popover__head button')
  await keyboardActivate(record + ' .conversation-actions-trigger')
  await until(() => document.activeElement?.matches('[role="menuitem"]'))
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
  window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
  await until(() => document.activeElement?.matches('.conversation-actions-trigger'))

  await keyboardActivate('.reading-find__trigger')
  const wheel = await read(() => {
    const feed = document.querySelector('.activity-feed')
    feed.scrollTop = feed.scrollHeight
    const box = feed.getBoundingClientRect()
    return { x: Math.round(box.left + 80), y: Math.round(box.top + box.height / 2) }
  })
  await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', ...wheel, deltaY: -2000, deltaX: 0 })
  await until(() => document.querySelector('.activity-feed__jump') && document.querySelector('.activity-feed').scrollTop < 50)
  await read(() => { const field = document.querySelector('.reading-find__field input'); field.focus(); field.select() })
  await window.webContents.insertText('减少重复装饰')
  await until(() => document.querySelector('.reading-find__count')?.textContent === '1 / 1')
  await keyboardActivate('[aria-label="Next match"]')
  const readable = await read(() => {
    const [, current] = [...CSS.highlights].find(([id]) => id.endsWith('-current'))
    const [range] = current
    const glyph = range.cloneRange()
    for (let i = range.startOffset; i < range.endOffset; i++) {
      glyph.setStart(range.startContainer, i)
      glyph.setEnd(range.startContainer, i + 1)
      const box = glyph.getBoundingClientRect()
      if (!range.startContainer.parentElement.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))) return false
    }
    return range.toString() === '减少重复装饰' && Boolean(document.querySelector('.activity-feed__jump'))
  })
  assert.ok(readable, 'All six matched glyphs remain readable beside the Jump to latest control')
  await frame('split-find-above-jump.png')
  await keyboardActivate('[aria-label="Close find"]')
  cdp.detach()
  await frame('retry-recovered.png')
  return { scene: 'reading-retry', wide, narrow, busy, match }
}
