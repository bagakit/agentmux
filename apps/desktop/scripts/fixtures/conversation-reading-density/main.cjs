const assert = require('node:assert/strict')
const fs = require('node:fs/promises'), path = require('node:path')
const { app, BrowserWindow } = require('electron')
const [url, temporary, evidence] = process.argv.slice(2)
const historyFind = new URL(url).searchParams.has('history-find')
const roundtrip = new URL(url).searchParams.has('roundtrip')
const rulerReturn = new URL(url).searchParams.has('ruler-return')
const loading = new URL(url).searchParams.has('loading')
const retry = new URL(url).searchParams.has('retry')
const receiptGallery = new URL(url).searchParams.has('receipt-gallery')
if (loading) app.commandLine.appendSwitch('force-device-scale-factor', '2')
app.setPath('userData', path.join(temporary, 'user-data')); app.setPath('sessionData', path.join(temporary, 'session-data'))
const result = { passed: false, frames: [], operations: [], errors: [] }
app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 1000, height: 960, show: false, useContentSize: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  const read = code => window.webContents.executeJavaScript(typeof code === 'function' ? `(${code.toString()})()` : code)
  const settle = () => read(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  const until = async predicate => {
    const deadline = Date.now() + 15000
    while (!await read(predicate)) { assert.ok(Date.now() < deadline, 'Expected UI state: ' + predicate); await new Promise(done => setTimeout(done, 20)) }
    await settle()
  }
  const frame = async name => {
    await settle()
    const image = await window.webContents.capturePage()
    await fs.writeFile(path.join(evidence, name), image.toPNG())
    result.frames.push({ file: name })
    return image.toBitmap()
  }
  const keyboardActivate = async selector => {
    await read(`(() => { const button = document.querySelector(${JSON.stringify(selector)}); if (!button) throw Error('Missing keyboard target'); button.scrollIntoView({block:'center'}); button.focus() })()`)
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' }); window.webContents.sendInputEvent({ type: 'char', keyCode: '\r' }); window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' })
    await settle()
  }
  const keyboardEscape = async () => {
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
    await settle()
  }
  const hasNoOverflow = async () => {
    assert.equal(await read(() => document.documentElement.scrollWidth <= innerWidth), true, 'No page-wide horizontal overflow')
    assert.equal(await read(() => { const previews = [...document.querySelectorAll('.conversation-reply-observation__toggle')]; return previews.length > 0 && previews.every(node => node.scrollWidth <= node.clientWidth + 1) }), true, 'Nonempty previews fit their own available width')
  }
  const checkReadingLayout = async () => {
    const layout = await read(() => {
      const box = (root, selector) => root.querySelector(selector).getBoundingClientRect()
      const speech = ['progress-one', 'progress-two', 'final-reply'].map(id => {
        const card = document.querySelector('[data-native-record-id="' + id + '"] > .log-turn')
        const author = box(card, '.conversation-person, .log-turn__who')
        const clock = box(card, '.log-turn__time'), text = box(card, '.md-paragraph')
        const avatar = card.querySelector('.conversation-person__face > *')?.getBoundingClientRect()
        return { id, name: box(card, '.log-turn__who').left, body: text.left, gap: clock.left - author.right,
          headerFirst: author.bottom <= text.top, avatar: avatar?.width, width: Math.min(author.width, clock.width, text.width) }
      })
      const snapshot = document.querySelector('[data-captured-reply-observation] .conversation-reply-observation__toggle')
      const label = box(snapshot, '.conversation-source-labels'), time = box(snapshot, 'time')
      const action = snapshot.querySelector('.conversation-reply-observation__expand')?.getBoundingClientRect()
      const process = document.querySelector('.conversation-record-process .wf-head')
      return { speech, processGap: box(process, '.wf-observation__label').left - box(process, '.log-fold__node').right,
        snapshotGap: label.left - box(snapshot, '.conversation-reply-observation__node').right, timeGap: time.left - label.right, actionGap: action?.width ? action.left - time.right : null,
        touch: matchMedia('(hover: none)').matches, collapsed: snapshot.getAttribute('aria-expanded') === 'false' }
    })
    const close = gap => gap >= 0 && gap <= 12
    for (const row of layout.speech) {
      assert.ok(row.headerFirst && row.width > 0 && close(row.gap) &&
        Math.abs(row.name - row.body) <= 1 && Math.abs(row.body - layout.speech[0].body) <= 1,
        'Agent text follows the name column and the clock stays beside its author: ' + JSON.stringify(layout))
      if (row.id !== 'progress-two') assert.equal(row.avatar, layout.touch ? 15 : 32)
    }
    assert.ok(close(layout.processGap) && close(layout.snapshotGap), 'Disclosure arrows precede process and snapshot labels')
    assert.ok(close(layout.timeGap), 'Snapshot time follows the source label')
    if (layout.collapsed && !layout.touch) assert.ok(layout.actionGap !== null && close(layout.actionGap), 'Open original follows snapshot time')
  }
  const captureReceipt = async name => {
    await until(() => document.querySelector('[data-native-record-id="adopted-input"] [data-receipt-tail]'))
    await read(() => document.querySelector('[data-native-record-id="adopted-input"]').scrollIntoView({ block: 'center' }))
    assert.equal(await read(() => {
      const card = document.querySelector('[data-native-record-id="adopted-input"]')
      const toggle = card.querySelector('[data-linked-native-body] .conversation-receipt-mark')
      const rect = toggle.getBoundingClientRect()
      // Narrow panes reserve a hit area beside the clock for all delivery states.
      const clock = card.querySelector('.log-turn__time').getBoundingClientRect()
      const author = card.querySelector('.conversation-person').getBoundingClientRect()
      const icon = toggle.querySelector('svg').getBoundingClientRect()
      const compact = innerWidth > 460 ? rect.width <= 44 :
        rect.width >= 44 && rect.width <= 88 && rect.right <= card.getBoundingClientRect().right &&
        Math.abs(rect.left - clock.right) <= 1 && Math.abs(rect.y + rect.height / 2 - clock.y - clock.height / 2) <= 1
      return toggle.getAttribute('aria-expanded') === 'false' && rect.width > 0 && rect.height > 0 &&
        clock.left >= author.right && clock.left - author.right <= 12 &&
        compact && icon.width > 0 && icon.width <= 16 && card.querySelector('.log-turn__body').textContent.includes('继续核对原记录')
    }), true, 'Collapsed receipt occupies a compact target alongside a readable original')
    if (name === 'desktop-linked-receipt.png') {
      const mark = await read(() => {
        const card = document.querySelector('[data-native-record-id="adopted-input"] > .log-turn')
        const button = card.querySelector('.conversation-receipt-mark')
        const ink = button.querySelector('[data-semantic-icon="conversation.delivery-admitted"] use').getBoundingClientRect()
        const text = card.querySelector(':scope > .log-turn__body p:last-child')
        const range = document.createRange()
        range.selectNodeContents(text)
        const line = [...range.getClientRects()].at(-1)
        return { width: ink.width, edge: card.getBoundingClientRect().left - ink.right,
          offset: ink.y + ink.height / 2 - (line.y + line.height / 2), hit: button.getBoundingClientRect().width }
      })
      assert.ok(mark.width >= 7 && mark.width <= 9 && mark.edge >= 3 && mark.edge <= 7 &&
        Math.abs(mark.offset) <= 1.5 && mark.hit >= 40, 'The quiet admitted mark follows the last line beside the bubble: ' + JSON.stringify(mark))
    }
    if (await read(() => Boolean(document.querySelector('.mobile-app')))) {
      assert.equal(await read(() => {
        const card = document.querySelector('[data-native-record-id="adopted-input"] .log-turn[data-message-layout="stacked"]')
        const body = card.querySelector(':scope > .log-turn__body').getBoundingClientRect()
        const clock = card.querySelector(':scope > .log-turn__head .log-turn__time').getBoundingClientRect()
        const toggle = card.querySelector('[data-receipt-tail] .conversation-receipt-mark').getBoundingClientRect()
        const center = rect => rect.y + rect.height / 2
        return body.width >= card.clientWidth * 0.8 && Math.abs(center(clock) - center(toggle)) <= 2
      }), true, 'Touch receipt shares the clock row and preserves the width of the words')
    }
    await frame(name)
  }
  window.webContents.on('console-message', event => { if (event.level === 'error') result.errors.push(event.message) })
  try {
    await window.loadURL(historyFind || rulerReturn || roundtrip || loading || retry || receiptGallery ? url : new URL('?retry', url).href)
    await read(() => document.fonts.ready)
    if (receiptGallery) {
      const mark = '#send-receipts .conversation-receipt-mark'
      await until(() => document.querySelector('#send-receipts [data-surface-mode="merged"]'))
      const activatePhase = async (phase, intermediate) => {
        await keyboardActivate(`#send-receipts [data-surface-mode="${phase}"]`)
        if (intermediate) await frame(intermediate)
        await read(() => Promise.allSettled(document.querySelector('#send-receipts .liquid-selection').getAnimations().map(animation => animation.finished)))
        assert.equal(await read(() => {
          const gallery = document.querySelector('#send-receipts'), pane = gallery.closest('.reading-density-preview__reading')
          const lens = gallery.querySelector('.liquid-selection').getBoundingClientRect()
          const selected = gallery.querySelector('[role=tab][aria-selected=true]').getBoundingClientRect()
          return pane.scrollWidth <= pane.clientWidth &&
            Math.abs(lens.left - selected.left) < 1 && Math.abs(lens.right - selected.right) < 1 &&
            [...gallery.querySelectorAll('[role=tab]')].every(tab => tab.scrollWidth <= tab.clientWidth && tab.scrollHeight <= tab.clientHeight)
        }), true, 'Receipt gallery and its phase controls fit the reading pane')
      }
      for (const [width, theme] of [[900, 'dark'], [900, 'light'], [332, 'dark'], [332, 'light']]) {
        window.setContentSize(width, 800)
        await read(`window.readingDensityPreview.appearance(${JSON.stringify(theme)})`)
        const thumb = '#send-receipts .log-turn__body .md-conversation-image'
        const visibleThumbnail = () => {
          const image = document.querySelector('#send-receipts .log-turn__body .md-conversation-image__thumb')
          return image?.complete && image.naturalWidth > 0
        }
        await activatePhase('waiting')
        await until(visibleThumbnail)
        assert.equal(await read(() => document.querySelectorAll('#send-receipts .log-turn__body .md-conversation-image__thumb').length), 1)
        await frame(`selected-image-${width}-${theme}.png`)
        await activatePhase('merged', width === 900 && theme === 'dark' ? 'receipt-selection-transition.png' : undefined)
        await until(() => document.querySelector('#send-receipts[data-gallery-receipt-phase="merged"] .log-turn'))
        await until(visibleThumbnail)
        assert.equal(await read(() => document.querySelectorAll('#send-receipts .log-turn__body .md-conversation-image__thumb').length), 1)
        const closed = await read(() => {
          const gallery = document.querySelector('#send-receipts'), body = gallery.querySelector('.log-turn__body')
          return { bubbles: gallery.querySelectorAll('.log-turn').length, details: gallery.querySelectorAll('.conversation-original-record, .conversation-original-json').length, body: body.getBoundingClientRect().toJSON() }
        })
        assert.equal(closed.bubbles, 1); assert.equal(closed.details, 0)
        await frame(`merged-${width}-${theme}.png`)
        await keyboardActivate(thumb)
        await until(() => document.querySelector('[role="dialog"][data-state="open"] .md-conversation-image__lightbox'))
        await frame(`image-lightbox-${width}-${theme}.png`)
        await keyboardEscape()
        await until(() => document.activeElement.matches('#send-receipts .md-conversation-image'))
        await keyboardActivate(mark)
        await keyboardActivate('#send-receipts .conversation-receipt-panel__original')
        await until(() => document.querySelector('#send-receipts [aria-label="记录详情"]:popover-open .conversation-original-record'))
        assert.deepEqual(await read(() => document.querySelector('#send-receipts .log-turn__body').getBoundingClientRect().toJSON()), closed.body)
        await frame(`merged-${width}-${theme}-details.png`)
        await keyboardEscape()
        await until(() => document.activeElement.matches('#send-receipts .conversation-receipt-mark'))
        result.operations.push({ width, theme, mainBubbles: closed.bubbles, detailsInFeed: closed.details, focusReturned: true })
        for (const [phase, label] of [['file-references', '已按文件引用发送'], ['missing-image', '第 1 张图片无法发送']]) {
          await activatePhase(phase)
          await until(() => document.querySelector('#send-receipts .conversation-receipt-mark')?.hasAttribute('aria-label'))
          assert.equal(await read(`document.querySelector('${mark}').getAttribute('aria-label').includes(${JSON.stringify(label)})`), true)
          assert.equal(await read(() => document.querySelectorAll('#send-receipts .log-turn').length), 1)
          await until(visibleThumbnail)
          assert.equal(await read(() => document.querySelector('#send-receipts .log-turn__body').textContent.includes('[Image 1:')), false)
          await frame(`${phase}-${width}-${theme}.png`)
          await keyboardActivate(mark)
          await until(() => document.querySelector('#send-receipts [role="dialog"]:popover-open'))
          await frame(`${phase}-${width}-${theme}-details.png`)
          await keyboardEscape()
        }
      }
      assert.deepEqual(result.errors, []); result.passed = true
      return
    }
    if (historyFind) {
      result.operations.push(await require('./history-find.cjs')({ window, read, until, settle, frame, keyboardActivate, keyboardEscape }))
      assert.deepEqual(result.errors, [])
      result.passed = true
      return
    }
    if (rulerReturn) {
      result.operations.push(...await require('./ruler-return.cjs')({ window, read, until, settle, frame, temporary }))
      assert.deepEqual(result.errors, [])
      result.passed = true
      return
    }
    if (roundtrip) {
      result.operations.push(await require('./roundtrip.cjs')({ window, read, until, frame }))
      assert.deepEqual(result.errors, [])
      result.passed = true
      return
    }
    if (loading) {
      result.operations.push(await require('./loading-flow.cjs')({ window, read, until, frame, temporary }))
      assert.deepEqual(result.errors, [])
      result.passed = true
      return
    }
    result.operations.push(await require('./retry-flow.cjs')({ window, read, until, frame, keyboardActivate }))
    if (retry) {
      assert.deepEqual(result.errors, [])
      result.passed = true
      return
    }
    window.setContentSize(1000, 960)
    await window.loadURL(url)
    await read(() => document.fonts.ready)
    await until(() => document.querySelector('[data-native-record-id="final-reply"] .log-turn__body'))
    await until(() => document.querySelector('[data-native-record-id="progress-two"] [data-message-continuation="true"]'))
    assert.equal(await read(() => document.querySelector('[data-captured-reply-observation] .conversation-reply-observation__preview').textContent), '已完成对话记录检查。')
    assert.equal(await read(() => document.querySelector('[data-captured-reply-observation] button[aria-expanded]').getAttribute('aria-expanded')), 'false')
    assert.equal(await read(() => JSON.parse(document.querySelector('[data-native-record-id="progress-two"] [data-conversation-author]').dataset.conversationAuthor).agentSessionId === window.readingDensityPreview.data.expected.sessionId), true)
    assert.equal(await read(() => document.querySelectorAll('[data-captured-reply-observation]').length), 1)
    assert.equal(await read(() => document.querySelector('[data-captured-reply-observation]').closest('.conversation-record-process') !== null), true)
    await checkReadingLayout(); await hasNoOverflow(); await frame('desktop-wide-dark.png')
    window.setContentSize(332, 960); await settle(); await checkReadingLayout(); await hasNoOverflow(); await frame('desktop-narrow-dark.png')
    await read(() => window.readingDensityPreview.appearance('light')); await settle(); await hasNoOverflow(); await frame('desktop-narrow-light.png')
    window.setContentSize(1000, 960); await settle(); await frame('desktop-wide-light.png')
    await captureReceipt('desktop-linked-receipt.png')
    const signedBy = () => document.querySelector('[data-native-record-id="adopted-input"] .log-turn__sender')?.textContent
    assert.equal(await read(signedBy), await read(() => window.readingDensityPreview.profileName))
    window.setContentSize(332, 610); await settle()
    await read(() => window.readingDensityPreview.appearance('dark'))
    await captureReceipt('desktop-linked-receipt-narrow.png')
    const receiptGeometry = () => read(() => {
      const card = document.querySelector('[data-native-record-id="adopted-input"]')
      const body = card.querySelector(':scope > .log-turn > .log-turn__body')
      const cardY = card.getBoundingClientRect().top
      const neighbor = document.querySelector('[data-native-record-id="final-reply"]')
      return [card.offsetHeight, body.getBoundingClientRect().top - cardY, neighbor.getBoundingClientRect().top - cardY]
    })
    const closedReceipt = await receiptGeometry()
    await keyboardActivate('[data-native-record-id="adopted-input"] .conversation-receipt-mark')
    await until(() => document.querySelector('[role="dialog"][aria-label="投递状态"]:popover-open'))
    await frame('desktop-linked-receipt-status.png')
    await keyboardActivate('.conversation-receipt-panel__original')
    await until(() => document.querySelector('[role="dialog"][aria-label="记录详情"]:popover-open .conversation-original-json'))
    assert.equal(await read(() => document.querySelector('.conversation-receipt-record .log-turn, .conversation-receipt-record pre')), null)
    await keyboardActivate('.conversation-receipt-record .conversation-receipt-panel__original')
    await until(() => document.querySelector('[role="dialog"][aria-label="原提交"]:popover-open .log-turn__body'))
    assert.deepEqual(await receiptGeometry(), closedReceipt)
    await keyboardActivate('[role="dialog"][aria-label="原提交"] .conversation-original-json > summary')
    await until(() => document.querySelector('[role="dialog"][aria-label="原提交"] .conversation-original-json[open]'))
    assert.deepEqual(await receiptGeometry(), closedReceipt)
    await hasNoOverflow()
    await frame('desktop-linked-receipt-expanded.png')
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
    await until(() => document.activeElement.matches('[data-native-record-id="adopted-input"] .conversation-receipt-mark'))
    await read(() => window.readingDensityPreview.setProfileName(''))
    await until(() => document.querySelector('[data-native-record-id="adopted-input"] .log-turn__sender')?.textContent === 'You')
    await read(() => window.readingDensityPreview.setProfileName(window.readingDensityPreview.profileName))
    window.setContentSize(1000, 960); await settle()
    result.operations.push({ scene: 'desktop', actualActivityView: true, compactOriginalObservation: true, continuedExactIdentity: true, width: [1000, 332], themes: ['dark', 'light'] })

    await read(() => window.readingDensityPreview.appearance('dark'))
    await keyboardActivate('[data-captured-reply-observation] button[aria-expanded]')
    assert.equal(await read(() => document.querySelector('[data-captured-reply-observation] button[aria-expanded]').getAttribute('aria-expanded')), 'true')
    await until(() => document.querySelector('[data-captured-reply-observation] .log-turn__body'))
    assert.equal(await read(() => document.querySelector('[data-captured-reply-observation] .log-turn__sender')), null, 'An expanded snapshot keeps its own heading')
    await read(() => document.querySelector('[data-captured-reply-observation]').scrollIntoView({ block: 'start' }))
    await frame('desktop-expanded-snapshot.png')
    await read(() => document.querySelector('[data-captured-reply-observation] [aria-label="Message details"]').click()); await settle()
    assert.equal(await read(() => document.querySelector('[data-captured-reply-observation] .conversation-input-details__body').textContent.includes('Stop')), true)
    await read(() => document.querySelector('[data-captured-reply-observation] [aria-label="Copy message"]').click()); await settle()
    assert.equal(await read(() => window.readingDensityPreview.copies.at(-1) === window.readingDensityPreview.data.expected.reply), true)
    await read(() => {
      const original = document.querySelector('[data-captured-reply-observation] .log-turn__body'), range = document.createRange()
      range.selectNodeContents(original); getSelection().removeAllRanges(); getSelection().addRange(range)
      window.originalDensityNode = original; window.originalDensitySelection = getSelection().toString()
      document.querySelector('[data-captured-reply-observation]').closest('.conversation-record-process').querySelector('.wf-head').click()
    }); await settle()
    await read(() => document.querySelector('[data-captured-reply-observation]').closest('.conversation-record-process').querySelector('.wf-head').click()); await settle()
    await checkReadingLayout()
    assert.equal(await read(() => document.querySelector('[data-captured-reply-observation] .log-turn__body') === window.originalDensityNode && getSelection().toString() === window.originalDensitySelection), true, 'Original DOM and Range survive process disclosure')
    const readsBefore = await read(() => window.readingDensityPreview.reads.length)
    for (let count = 0; count < 8; count++) { await read(() => window.readingDensityPreview.unrelated()); await settle() }
    assert.equal(await read(() => window.readingDensityPreview.reads.length), readsBefore, 'Unrelated host renders do not read history')
    assert.equal(await read(() => document.querySelector('[data-captured-reply-observation] .log-turn__body') === window.originalDensityNode && getSelection().toString() === window.originalDensitySelection), true)
    await read(() => window.readingDensityPreview.append())
    await until(() => window.readingDensityPreview.reads.includes('readConversationChanges'))
    assert.equal(await read(() => document.querySelector('[data-captured-reply-observation] .log-turn__body') === window.originalDensityNode && getSelection().toString() === window.originalDensitySelection), true, 'Original reading survives public changes')
    assert.equal(await read(() => document.querySelector('[data-captured-reply-observation] button[aria-expanded]').getAttribute('aria-expanded')), 'true')
    assert.equal(await read(() => document.querySelector('[data-captured-reply-observation] .conversation-input-details__body') !== null), true)
    await read(() => { getSelection().removeAllRanges(); document.dispatchEvent(new Event('selectionchange')) }); await settle()
    await read(() => document.querySelector('[data-captured-reply-observation]').scrollIntoView({ block: 'start' }))
    await frame('desktop-original-reading.png')
    assert.equal(await read(() => document.querySelector('[aria-label="Reply draft"]').value === window.readingDensityPreview.data.expected.draft), true)
    result.operations.push({ scene: 'original', originalCopy: true, exactInfo: true, keyboardExpand: true, processDisclosure: true, originalNodeAndRange: true, unrelatedReads: 0, publicChanges: true, detailsPreserved: true, hostDraftPreserved: true })

    await keyboardActivate('.conversation-detail-summary > button')
    await read(() => {
      document.querySelectorAll('.conversation-record-process .wf-head').forEach(button => { if (button.getAttribute('aria-expanded') !== 'true') button.click() })
    }); await settle()
    await until(() => document.querySelector('[data-native-record-id="collaboration-report"] .log-turn__collaboration-toggle'))
    assert.equal(await read(() => document.querySelector('[data-native-record-id="collaboration-report"] .log-turn__collaboration-path').textContent), '/root/reviewer')
    await keyboardActivate('[data-native-record-id="collaboration-report"] .log-turn__collaboration-toggle')
    await until(() => document.querySelector('[data-native-record-id="collaboration-report"] .log-turn__body'))
    assert.equal(await read(() => document.querySelector('[data-native-record-id="collaboration-report"] .log-turn__sender-id')), null, 'Native actors are not AgentMux Session identities')
    assert.equal(await read(() => document.querySelector('[data-native-record-id="collaboration-report"] .log-turn__body').textContent.includes('独立评审')), true, 'Recorded collaboration body is directly readable')
    await keyboardActivate('[data-native-record-id="collaboration-report"] [aria-label="Message details"]')
    assert.equal(await read(() => {
      const details = document.querySelector('[data-native-record-id="collaboration-report"] .conversation-input-details__body')
      return details.textContent.includes('native-reading-review') && details.textContent.includes('原生发送者') && details.textContent.includes('原生接收者')
    }), true, 'Original native source and actor scope are accessible by keyboard')
    await read(() => document.querySelector('[data-native-record-id="collaboration-report"]').scrollIntoView({ block: 'center' }))
    await frame('desktop-collaboration.png')
    result.operations.push({ scene: 'collaboration', recordedNativeScope: true, recordedSenderRecipient: true, originalMessageId: true, directOriginalBody: true, keyboardDetails: true })

    window.webContents.debugger.attach()
    await window.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
    await read(() => window.readingDensityPreview.mode('mobile')); window.setContentSize(390, 960)
    await until(() => document.querySelector('.mobile-conversation [data-native-record-id="final-reply"] .log-turn__body'))
    assert.equal(await read(() => matchMedia('(hover: none)').matches), true, 'Mobile receipt fits with actual touch affordances')
    await read(() => document.querySelector('[data-native-record-id="progress-one"]').scrollIntoView({ block: 'start' })); await settle()
    await checkReadingLayout(); await hasNoOverflow(); await frame('mobile-dark.png')
    await keyboardActivate('[data-captured-reply-observation] button[aria-expanded]')
    assert.equal(await read(() => document.querySelector('[data-captured-reply-observation] .log-turn__sender')), null, 'Mobile uses the same snapshot heading')
    await read(() => document.querySelector('[data-captured-reply-observation] [aria-label="Copy message"]').click()); await settle()
    assert.equal(await read(() => window.readingDensityPreview.copies.at(-1) === window.readingDensityPreview.data.expected.reply), true)
    await read(() => window.readingDensityPreview.appearance('light')); await settle()
    await read(() => document.querySelector('[data-captured-reply-observation]').scrollIntoView({ block: 'start' }))
    await hasNoOverflow(); await frame('mobile-original-light.png')
    await captureReceipt('mobile-linked-receipt.png')
    window.setContentSize(332, 960); await settle()
    await checkReadingLayout()
    await captureReceipt('mobile-linked-receipt-narrow.png')
    await keyboardActivate('[data-native-record-id="adopted-input"] .conversation-receipt-mark')
    await keyboardActivate('[role="dialog"][aria-label="投递状态"] .conversation-receipt-panel__original')
    await until(() => document.querySelector('[role="dialog"][aria-label="记录详情"]:popover-open .conversation-original-json'))
    assert.equal(await read(() => document.querySelector('.conversation-receipt-record .log-turn, .conversation-receipt-record pre')), null)
    await keyboardActivate('.conversation-receipt-record .conversation-receipt-panel__original')
    const originalInfo = '[role="dialog"][aria-label="原提交"] [aria-label="Message details"]'
    await keyboardActivate(originalInfo)
    await until(() => document.querySelector('[role="dialog"][aria-label="消息信息"]:popover-open')?.style.visibility === 'visible')
    const nested = await read(() => {
      const panel = document.querySelector('[role="dialog"][aria-label="消息信息"]')
      const close = panel.querySelector('[aria-label="关闭消息信息"]'), bounds = panel.getBoundingClientRect()
      const target = close.getBoundingClientRect(), x = target.x + target.width / 2, y = target.y + target.height / 2
      const heading = panel.querySelector('header').getBoundingClientRect().height
      const row = panel.querySelector('dt').getBoundingClientRect().height
      return { height: bounds.height, heading, row, x, y, canClose: close.contains(document.elementFromPoint(x, y)) }
    })
    assert.ok(nested.row > 0 && nested.height >= nested.heading + nested.row && nested.canClose,
      'Nested message information needs room for its own heading, content and reachable close button: ' + JSON.stringify(nested))
    await frame('mobile-linked-original-info.png')
    await window.webContents.debugger.sendCommand('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: nested.x, y: nested.y }] })
    await window.webContents.debugger.sendCommand('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await until(() => !document.querySelector('[role="dialog"][aria-label="消息信息"]:popover-open') &&
      document.querySelector('[role="dialog"][aria-label="原提交"]:popover-open'))
    assert.deepEqual(await read(() => window.readingDensityPreview.controls), [])
    result.operations.push({ scene: 'mobile', actualMobileConsumer: true, width: 390, originalCopy: true, keyboardExpand: true, themes: ['dark', 'light'], physicalDevice: false })
    assert.deepEqual(result.errors, []); result.passed = true
  } catch (error) {
    result.failure = { name: error.name, message: error.message, stack: error.stack }
    if (historyFind) result.diagnostic = await read(() => ({ reads: window.readingDensityPreview.reads, current: document.activeElement?.outerHTML.slice(0, 600),
      notice: [...document.querySelectorAll('[role="dialog"] [role="status"]')].map(n => n.textContent), ids: [...document.querySelectorAll('[role="dialog"] [data-native-record-id]')].map(n => n.dataset.nativeRecordId) }))
    await fs.writeFile(path.join(evidence, 'failure.png'), (await window.webContents.capturePage()).toPNG())
  } finally {
    await fs.writeFile(path.join(evidence, 'actual.json'), JSON.stringify(result, null, 2) + '\n')
    window.destroy(); app.exit(result.passed ? 0 : 1)
  }
})
