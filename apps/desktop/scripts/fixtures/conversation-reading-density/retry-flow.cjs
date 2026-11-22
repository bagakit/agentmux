const assert = require('node:assert/strict')

module.exports = async function exerciseRetry({ window, read, until, frame, keyboardActivate }) {
  const measure = () => read(() => {
    const header = document.querySelector('.activity-feed__reading-header[data-reading-interrupted]')
    const bounds = selector => header.querySelector(selector).getBoundingClientRect()
    const notice = bounds('.activity-feed__reading-service'), search = bounds('.reading-find__floating-trigger')
    const center = rect => rect.top + rect.height / 2
    return { height: header.getBoundingClientRect().height, notice: notice.height, alignment: Math.abs(center(notice) - center(search)),
      overlaps: notice.right > search.left, duplicates: document.querySelectorAll('[data-conversation-current-entry], .activity-feed .full-page-loading').length }
  })
  function check(geometry) {
    assert.ok(geometry.height <= geometry.notice + 12 && geometry.notice > 0, 'The interruption uses one header row')
    assert.ok(geometry.alignment <= 1 && !geometry.overlaps, 'Search and notice share a row without overlap')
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
  await read(() => window.readingDensityPreview.armRetry())
  await keyboardActivate('.conversation-reading-retry')
  await until(() => document.querySelector('.conversation-reading-retry[aria-busy="true"]:disabled'))
  await frame('retry-narrow.png'); const busy = await measure(); check(busy)
  assert.equal(busy.height, narrow.height)
  await read(() => window.readingDensityPreview.finishRetry())
  await until(() => document.querySelector('[data-native-record-id="final-reply"] .log-turn__body') && !document.querySelector('.activity-feed__reading-service'))
  assert.equal(await read(() => document.querySelector('textarea').value === window.readingDensityPreview.data.expected.draft), true)
  await frame('retry-recovered.png')
  return { scene: 'reading-retry', wide, narrow, busy }
}
