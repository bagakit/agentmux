const assert = require('node:assert/strict')

// Drive the actual scroll owner with trusted Chromium wheels. Only the delivery
// of the original Core page is held to exercise both sides of the return race.
module.exports = async function exerciseRoundtrip({ window, read, until, frame }) {
  window.setContentSize(900, 530)
  const debuggerClient = window.webContents.debugger
  debuggerClient.attach()
  const geometry = async () => read(() => {
    const feed = document.querySelector('.activity-feed'), bounds = feed.getBoundingClientRect()
    const end = feed.querySelector('[data-conversation-reading-tail]').getBoundingClientRect()
    return { top: feed.scrollTop, height: feed.clientHeight, extent: feed.scrollHeight,
      remaining: end.top - bounds.top - feed.clientHeight, x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
  })
  const wheel = async delta => {
    const { x, y } = await geometry()
    await debuggerClient.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: delta })
  }
  const arrived = () => {
    const feed = document.querySelector('.activity-feed'), tail = feed.querySelector('[data-conversation-reading-tail]')
    return tail.getBoundingClientRect().top <= feed.getBoundingClientRect().bottom + 1 &&
      !document.querySelector('[data-message-tool-control="jump-to-latest"]')
  }
  const reads = () => read(() => window.readingDensityPreview.reads.filter(kind => kind === 'readAgentConversation' || kind === 'earlier'))
  const results = []
  try {
    for (const delayed of [false, true]) {
      if (delayed) {
        const loaded = new Promise(resolve => window.webContents.once('did-finish-load', resolve))
        window.webContents.reload()
        await loaded
      }
      await until(() => document.querySelector('[data-native-record-id="adopted-input"] .log-turn__body'))
      await until(arrived)
      const latest = await geometry()
      assert.ok(latest.extent > 2 * latest.height)
      assert.deepEqual(await reads(), ['readAgentConversation'])
      await wheel(-latest.extent)
      await until(() => window.readingDensityPreview.reads.includes('earlier') &&
        document.querySelector('[data-message-tool-control="jump-to-latest"]'))
      if (!delayed) {
        await read(() => window.readingDensityPreview.releaseEarlier())
        await until(() => document.querySelector('[data-native-record-id="earlier-0"]'))
        await frame('earlier-reading.png')
      }
      const history = await geometry()
      assert.ok(history.remaining > history.height / 2)
      await wheel(history.extent * 2)
      await until(arrived)
      if (delayed) {
        await read(() => window.readingDensityPreview.releaseEarlier())
        await until(() => document.querySelector('[data-native-record-id="earlier-0"]'))
        await until(arrived)
      }
      const end = await geometry()
      assert.deepEqual(await reads(), ['readAgentConversation', 'earlier'], 'A retained latest record needs no second window read')
      assert.equal(await read(() => {
        const body = document.querySelector('[data-native-record-id="adopted-input"] .log-turn__body')
        const feed = document.querySelector('.activity-feed').getBoundingClientRect(), rect = body.getBoundingClientRect()
        return rect.bottom > feed.top && rect.top < feed.bottom && rect.height > 0
      }), true)
      await frame(delayed ? 'latest-after-delayed-earlier.png' : 'latest-after-earlier.png')
      results.push({ delayed, reads: await reads(), transport: await read(() => window.readingDensityPreview.reads.slice()), latest, history, end })
    }
  } catch (error) {
    const state = await read(() => ({ reads: window.readingDensityPreview.reads,
      status: [...document.querySelectorAll('[role="status"]')].map(node => node.textContent),
      records: [...document.querySelectorAll('[data-native-record-id]')].map(node => node.dataset.nativeRecordId),
      service: document.querySelector('.conversation-read-failure, .activity-feed__read-notice')?.textContent }))
    throw Error(error.message + ' · ' + JSON.stringify({ ...state, geometry: await geometry() }), { cause: error })
  } finally { debuggerClient.detach() }
  return { scene: 'roundtrip', results }
}
