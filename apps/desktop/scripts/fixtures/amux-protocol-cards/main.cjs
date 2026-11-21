const assert = require('node:assert/strict')
const fs = require('node:fs/promises'), path = require('node:path')
const { app, BrowserWindow } = require('electron')
const [url, temporary, evidence] = process.argv.slice(2)
const conversationOnly = process.argv.includes('--conversation')
const a2aInspector = process.argv.includes('--a2a-inspector')
app.setPath('userData', path.join(temporary, 'user-data'))
app.setPath('sessionData', path.join(temporary, 'session-data'))
const result = { passed: false, captureOnly: true, aestheticReview: 'not-performed', frames: [], operations: [], errors: [], console: [] }
app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 1080, height: 1000, show: false, useContentSize: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  const read = (fn, ...args) => window.webContents.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`)
  const settle = () => read(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  const until = async (fn, ...args) => {
    const deadline = Date.now() + 25000
    while (!await read(fn, ...args)) { assert.ok(Date.now() < deadline, 'Expected UI state: ' + fn); await new Promise(done => setTimeout(done, 30)) }
    await settle()
  }
  const shown = async selector => {
    await until(selector => Boolean(document.querySelector(selector)), selector)
    await read(selector => document.querySelector(selector).scrollIntoView({ block: 'start' }), selector)
    await settle()
  }
  const click = async selector => {
    await shown(selector)
    const position = await read(selector => { const rect = document.querySelector(selector).getBoundingClientRect(); return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) } }, selector)
    window.webContents.sendInputEvent({ type: 'mouseMove', ...position })
    window.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...position })
    window.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...position })
    await settle()
  }
  const key = async (selector, keyCode = 'Enter') => {
    await read(selector => document.querySelector(selector).focus(), selector)
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode })
    if (keyCode === 'Enter') window.webContents.sendInputEvent({ type: 'char', keyCode: '\r' })
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode })
  }
  const touchAt = async (devtools, x, y) => {
    await devtools.sendCommand('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await devtools.sendCommand('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  const touchMessage = async (devtools, selector) => {
    await shown(selector)
    const point = await read(selector => {
      const rect = document.querySelector(selector).getBoundingClientRect()
      return { x: rect.left + 4, y: rect.top + 4 }
    }, selector)
    await touchAt(devtools, point.x, point.y)
    await until(selector => document.querySelector(selector)?.hasAttribute('data-actions-revealed'), selector)
  }
  const appearance = async (theme, width) => {
    window.setContentSize(width, 1000)
    await read(theme => window.protocolCapture.appearance(theme), theme)
    await settle()
    assert.equal(await read(() => document.documentElement.dataset.appearance), theme)
  }
  const frame = async name => {
    await settle()
    assert.equal(await read(() => document.documentElement.scrollWidth <= innerWidth), true, 'No page-wide horizontal overflow')
    await fs.writeFile(path.join(evidence, name), (await window.webContents.capturePage()).toPNG())
    result.frames.push({ file: name, ...await read(() => ({ width: innerWidth, height: innerHeight,
      scene: document.querySelector('[data-scene]').dataset.scene, appearance: document.documentElement.dataset.appearance,
      background: getComputedStyle(document.querySelector('[data-scene]')).backgroundColor })) })
  }
  const search = async text => {
    await click('[data-documentation-search]')
    await read(() => document.querySelector('[data-documentation-search]').select())
    window.webContents.insertText(text)
    await until(() => document.querySelector('.amux-protocols__count')?.textContent.includes(' of '))
  }
  const mode = async (value, group) => {
    await read((value, group) => { if (group) window.protocolCapture.group(group); window.protocolCapture.mode(value) }, value, group)
    await until(value => document.querySelector('[data-scene]')?.dataset.scene === value, value)
    if (value !== 'reference') await until(group => document.querySelectorAll('.conversation-protocol').length === group.count,
      { count: { markers: 3, answers: 1, collaboration: 2, events: 5 }[group] })
  }
  const context = '.log-turn__declared-context'
  const contextSummary = `${context} > summary`
  const disclosureSize = selector => read(selector => Number.parseFloat(getComputedStyle(document.querySelector(selector), '::details-content').blockSize), selector)
  const settledDisclosure = (selector, tail) => until(({ selector, tail }) => {
    const disclosure = document.querySelector(selector), last = disclosure?.querySelector(tail)
    return disclosure?.open && last && getComputedStyle(disclosure, '::details-content').opacity === '1' &&
      last.getBoundingClientRect().bottom <= disclosure.getBoundingClientRect().bottom + 1
  }, { selector, tail })
  const sampleMotion = async selector => {
    await read(selector => {
      const details = document.querySelector(selector), started = performance.now()
      window.protocolSizes = []
      const sample = time => {
        const elapsed = time - started
        window.protocolSizes.push({ elapsed, size: Number.parseFloat(getComputedStyle(details, '::details-content').blockSize) })
        if (elapsed < 260) requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    }, selector)
    await key(`${selector} > summary`)
    await until(() => window.protocolSizes.at(-1)?.elapsed >= 260)
    return read(() => window.protocolSizes)
  }
  const captureMotion = async (selector, full, name) => {
    const devtools = window.webContents.debugger
    // The native pseudo-element does not emit DOM transition events. Slow the actual CSS
    // timeline only for the screenshot. The separate frame sample uses normal playback.
    await devtools.sendCommand('Animation.setPlaybackRate', { playbackRate: .1 })
    try {
      await key(`${selector} > summary`)
      await until(({ selector, full }) => {
        const size = Number.parseFloat(getComputedStyle(document.querySelector(selector), '::details-content').blockSize)
        return size > full * .24 && size < full * .7
      }, { selector, full })
      await devtools.sendCommand('Animation.setPlaybackRate', { playbackRate: 0 })
      const intermediate = await disclosureSize(selector)
      assert.ok(intermediate > 0 && intermediate < full, `${name}: ${intermediate} of ${full}`)
      await frame(name)
      return intermediate
    } finally {
      await devtools.sendCommand('Animation.setPlaybackRate', { playbackRate: 1 })
    }
  }
  async function captureA2AInspector() {
    const message = '.log-turn:has([data-protocol-kind="a2a"])'
    const info = `${message} .conversation-input-details__toggle`
    const panel = `${message} .conversation-input-details__body[data-amux-protocol]`
    const raw = `${panel} .conversation-protocol__original`
    const devtools = window.webContents.debugger
    await mode('desktop', 'collaboration'); await appearance('dark', 1080)
    await shown(message)
    assert.equal(await read(selector => document.querySelector(selector).querySelectorAll('.log-turn__text details').length, message), 0)
    await frame('a2a-desktop-dark-reading.png')
    await read(selector => {
      window.inspectorBody = document.querySelector(`${selector} [data-markdown-root]`)
      const range = document.createRange(); range.selectNodeContents(window.inspectorBody)
      getSelection().removeAllRanges(); getSelection().addRange(range)
      window.inspectorSelection = getSelection().toString()
    }, message)
    devtools.attach('1.3')
    await devtools.sendCommand('Animation.enable')
    await devtools.sendCommand('Animation.setPlaybackRate', { playbackRate: .08 })
    await key(info)
    await until(selector => {
      const detail = document.querySelector(selector)
      const opacity = detail && Number(getComputedStyle(detail).opacity)
      return opacity > .18 && opacity < .82
    }, panel)
    await devtools.sendCommand('Animation.setPlaybackRate', { playbackRate: 0 })
    await frame('a2a-desktop-dark-opening.png')
    await devtools.sendCommand('Animation.setPlaybackRate', { playbackRate: 1 })
    await until(selector => getComputedStyle(document.querySelector(selector)).opacity === '1', panel)
    assert.equal(await read(selector => window.inspectorBody === document.querySelector(`${selector} [data-markdown-root]`) &&
      Boolean(window.inspectorSelection) && window.inspectorSelection === getSelection().toString(), message), true)
    await read(() => getSelection().removeAllRanges())
    await frame('a2a-desktop-dark-details.png')
    await appearance('light', 332)
    await devtools.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    await until(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
    await key(`${raw} > summary`)
    await until(selector => document.querySelector(selector).open, raw)
    await shown(message)
    const geometry = await read(({ panel, raw, message }) => {
      const outer = document.querySelector(panel), inner = document.querySelector(`${raw} > pre`)
      const outside = outer.getBoundingClientRect(), inside = inner.getBoundingClientRect()
      const body = document.querySelector(`${message} .log-turn__body`).getBoundingClientRect()
      return { outsideRadius: parseFloat(getComputedStyle(outer).borderTopLeftRadius), insideRadius: parseFloat(getComputedStyle(inner).borderTopLeftRadius),
        inset: inside.left - outside.left, width: outside.width, raw: inner.textContent === window.protocolCapture.data.groups.collaboration.wires[2],
        reduced: getComputedStyle(outer).animationName === 'none', afterBody: outside.top >= body.bottom }
    }, { panel, raw, message })
    assert.ok(geometry.width > 0 && geometry.inset > 0 && geometry.raw && geometry.reduced && geometry.afterBody, JSON.stringify(geometry))
    assert.ok(Math.abs(Math.max(0, geometry.outsideRadius - geometry.inset) - geometry.insideRadius) < .5, JSON.stringify(geometry))
    await frame('a2a-desktop-narrow-light-original.png')
    await devtools.sendCommand('Emulation.setEmulatedMedia', { features: [] })
    await mode('mobile', 'collaboration'); await appearance('light', 390)
    await devtools.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
    await until(() => matchMedia('(pointer: coarse)').matches)
    await touchMessage(devtools, message)
    await shown(info)
    const touch = await read(selector => {
      const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect()
      return { x: Math.round(x + width / 2), y: Math.round(y + height / 2), width, height }
    }, info)
    assert.ok(touch.width >= 44 && touch.height >= 44, JSON.stringify(touch))
    await touchAt(devtools, touch.x, touch.y)
    await until(selector => {
      const detail = document.querySelector(selector)
      return detail && getComputedStyle(detail).opacity === '1'
    }, panel)
    await shown(message)
    assert.equal(await read(({ message, panel }) => {
      const outer = document.querySelector(message).getBoundingClientRect()
      const body = document.querySelector(`${message} .log-turn__body`).getBoundingClientRect()
      const detail = document.querySelector(panel).getBoundingClientRect()
      return detail.left >= outer.left && detail.right <= outer.right + 1 && detail.top >= body.bottom
    }, { message, panel }), true)
    await frame('a2a-mobile-light-details.png')
    await devtools.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: false })
    devtools.detach()
    assert.deepEqual(await read(() => window.protocolCapture.controls), [])
    result.operations.push({ scene: 'a2a-inspector', geometry, touch, retainedBodyAndSelection: true, usedKeyboard: true, visibleOnMobile: true })
  }
  window.webContents.on('console-message', event => {
    result.console.push({ level: event.level, message: event.message })
    if (event.level === 'error') result.errors.push(event.message)
  })
  window.webContents.on('did-fail-load', (_event, code, description) => result.errors.push(`${code}: ${description}`))
  try {
    await window.loadURL(url)
    await until(() => window.protocolCapture?.ready && document.querySelectorAll('.amux-protocols__row').length === window.protocolCapture.data.catalogCount)
    await read(() => document.fonts.ready)
    assert.equal(await read(() => document.querySelectorAll('[data-protocol-example]').length), 0)
    if (a2aInspector) {
      await captureA2AInspector()
      assert.deepEqual(result.errors, [])
      assert.deepEqual(await read(() => window.protocolCaptureErrors), [])
      result.passed = true
      return
    }
    if (!conversationOnly) {
      await appearance('dark', 1080); await frame('reference-wide-dark.png')
      await appearance('light', 332); await search('generic')
      await click('[data-protocol-entry="generic"] > summary')
      await shown('[data-protocol-example="generic"]')
      assert.equal(await read(() => document.querySelector('[data-protocol-entry="generic"] .amux-protocols__wire pre').textContent ===
        window.protocolCapture.data.catalog.find(entry => entry.id === 'generic').examples[0].wire), true)
      await frame('reference-narrow-light-generic.png')
      result.operations.push({ scene: 'reference', initiallyLazy: true, searchAndExpand: true, originalWireExact: true })
    }

    await mode('desktop', 'markers'); await appearance('dark', 1080)
    await shown('[data-protocol-kind="generic"]')
    await frame('desktop-wide-dark-markers.png')
    const original = '[data-protocol-kind="generic"] .conversation-protocol__original'
    assert.equal(await read(selector => document.querySelector(selector).querySelector('dd').checkVisibility({ contentVisibilityAuto: true }), original), false)
    await key(`${original} > summary`)
    await until(selector => document.querySelector(selector).open, original)
    await until(selector => document.querySelector(selector).querySelector('dd').checkVisibility({ contentVisibilityAuto: true }), original)
    await read(() => document.querySelector('[data-protocol-kind="generic"]').closest('.log-turn').querySelector('[aria-label="Copy message"]').click())
    await until(() => window.protocolCapture.copies.at(-1) === window.protocolCapture.data.groups.markers.wires[0])
    await read(() => { document.querySelector('[data-protocol-kind="generic"] .conversation-protocol__original').open = false })
    await click('[aria-label="Reply draft"]')
    await read(() => document.querySelector('[aria-label="Reply draft"]').select())
    window.webContents.insertText('Preserve this unsent reply draft.')
    await read(() => {
      const body = document.querySelector('[data-protocol-kind="generic"] .conversation-protocol__body')
      const range = document.createRange(); range.selectNodeContents(body); getSelection().removeAllRanges(); getSelection().addRange(range)
      window.originalProtocolNode = body; window.originalProtocolSelection = getSelection().toString(); window.protocolCapture.update()
    })
    await settle()
    assert.equal(await read(() => window.originalProtocolNode === document.querySelector('[data-protocol-kind="generic"] .conversation-protocol__body') && getSelection().toString() === window.originalProtocolSelection), true)
    assert.equal(await read(() => document.querySelector('[aria-label="Reply draft"]').value), 'Preserve this unsent reply draft.')
    await read(() => getSelection().removeAllRanges())
    await appearance('light', 332); await shown('[data-protocol-kind="generic"]')
    await frame('desktop-narrow-light-markers.png')
    result.operations.push({ scene: 'desktop-markers', originalCopy: true, keyboardDisclosure: true, originalNodeAndRange: true, controlledReplyDraftPreserved: true })

    await mode('desktop', 'collaboration'); await appearance('dark', 1080)
    await shown('.log-turn__text:has(.log-turn__declared-context)')
    assert.equal(await read(selector => {
      const details = document.querySelector(selector), paragraph = details.parentElement.querySelector('.md-paragraph')
      const summary = details.querySelector('summary')
      return paragraph.compareDocumentPosition(details) === Node.DOCUMENT_POSITION_FOLLOWING &&
        summary.getBoundingClientRect().width < details.parentElement.getBoundingClientRect().width
    }, context), true)
    await frame('desktop-wide-dark-collaboration.png')
    window.webContents.debugger.attach('1.3')
    await window.webContents.debugger.sendCommand('Performance.enable')
    await window.webContents.debugger.sendCommand('Animation.enable')
    const before = await window.webContents.debugger.sendCommand('Performance.getMetrics')
    const opening = await sampleMotion(context), full = opening.at(-1).size
    const closing = await sampleMotion(context)
    const after = await window.webContents.debugger.sendCommand('Performance.getMetrics')
    assert.ok(full > 0 && closing.at(-1).size === 0)
    for (const samples of [opening, closing]) assert.ok(samples.filter(sample => sample.size > 0 && sample.size < full).length >= 2, JSON.stringify(samples))
    const openingFrame = await captureMotion(context, full, 'desktop-wide-dark-opening.png')
    await until(({ selector, full }) => Number.parseFloat(getComputedStyle(document.querySelector(selector), '::details-content').blockSize) === full,
      { selector: context, full })
    await frame('desktop-wide-dark-open.png')
    const closingFrame = await captureMotion(context, full, 'desktop-wide-dark-closing.png')
    await until(selector => Number.parseFloat(getComputedStyle(document.querySelector(selector), '::details-content').blockSize) === 0, context)
    const metrics = Object.fromEntries(after.metrics.filter(metric => ['LayoutCount', 'RecalcStyleCount', 'LayoutDuration', 'RecalcStyleDuration'].includes(metric.name))
      .map(metric => [metric.name, metric.value - before.metrics.find(previous => previous.name === metric.name).value]))
    result.operations.push({ scene: 'native-details-motion', full, opening, closing, metrics, openingFrame, closingFrame, browser: process.versions.chrome })
    await appearance('light', 332)
    await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    await until(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
    await key(contextSummary)
    await until(selector => document.querySelector(selector).open, context)
    assert.ok(await disclosureSize(context) > 0)
    assert.equal(await read(selector => getComputedStyle(document.querySelector(`${selector} > summary svg`)).transitionDuration, context), '0s')
    assert.equal(await read(selector => document.querySelector(selector).getAnimations({ subtree: true }).length, context), 0)
    await frame('desktop-narrow-light-reduced-open.png')
    await key(contextSummary)
    await until(selector => !document.querySelector(selector).open, context)
    assert.equal(await disclosureSize(context), 0)
    await frame('desktop-narrow-light-reduced-closed.png')
    result.operations.push({ scene: 'reduced-motion', keyboard: true, transitions: 0, sameEndStates: true })
    await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] })
    await window.webContents.debugger.detach()
    await appearance('dark', 332); await shown('[data-protocol-kind="a2a"]')
    await frame('desktop-narrow-dark-a2a.png')
    await click('.conversation-browser-context > summary')
    await until(() => document.querySelector('.conversation-browser-context').open)
    await shown('.conversation-browser-context')
    await frame('desktop-narrow-dark-browser.png')
    result.operations.push({ scene: 'desktop-collaboration', originalCoreRecords: true, context: true, browser: true, a2a: true, references: true })

    await mode('desktop', 'events'); await appearance('light', 1080)
    await shown('[data-protocol-kind="heartbeat"]')
    await frame('desktop-wide-light-events.png')
    await click('[data-channel-quote] > summary')
    await settledDisclosure('[data-channel-quote]', '.conversation-protocol__original > summary')
    await frame('desktop-wide-light-channel-history.png')

    await mode('mobile', 'markers'); await appearance('dark', 390)
    await shown('[data-protocol-kind="generic"]')
    await frame('mobile-narrow-dark-markers.png')
    const shortMarkers = await read(() => ['continue', 'reaction'].map(kind => {
      const message = document.querySelector(`[data-protocol-kind="${kind}"]`).closest('.log-turn')
      const bodyElement = message.querySelector('.log-turn__body')
      const body = bodyElement.getBoundingClientRect()
      return { kind, bodyHeight: body.height, emptyTail: message.getBoundingClientRect().bottom - body.bottom }
    }))
    result.operations.push({ scene: 'mobile-short-marker-density', shortMarkers })
    for (const marker of shortMarkers) assert.ok(marker.emptyTail <= 20, `A short mobile marker has no empty action row: ${JSON.stringify(marker)}`)
    await mode('mobile', 'collaboration'); await appearance('light', 760)
    await shown('.log-turn__declared-context')
    await frame('mobile-wide-light-collaboration.png')
    await appearance('light', 390)
    const browserSummary = '.conversation-browser-context > summary'
    await shown(browserSummary)
    const mobileTools = window.webContents.debugger
    mobileTools.attach('1.3')
    await mobileTools.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
    await until(() => matchMedia('(pointer: coarse)').matches)
    const browserMessage = '.mobile-conversation .log-turn:has(.conversation-browser-context)'
    await touchMessage(mobileTools, browserMessage)
    const messageActions = await read(selector => {
      const message = document.querySelector(selector), request = message.querySelector('.log-turn__body .md').getBoundingClientRect()
      return [...message.querySelectorAll('.log-turn__head :is(.log-turn__action, .conversation-input-details__toggle)')].map(button => {
        const { x, y, width, height, top, bottom, left } = button.getBoundingClientRect()
        return { name: button.getAttribute('aria-label'), width, height, top, hit: button.contains(document.elementFromPoint(x + width / 2, y + height / 2)),
          onBodyRow: top < request.bottom && bottom > request.top && left >= request.right - 1 }
      })
    }, browserMessage)
    result.operations.push({ scene: 'mobile-visible-actions', messageActions })
    assert.ok(messageActions.length >= 2 && messageActions.every(action => action.width >= 44 && action.height >= 44 && action.hit && action.onBodyRow &&
      Math.abs(action.top - messageActions[0].top) < 1),
      `Original actions share the body row and keep separate touch targets: ${JSON.stringify(messageActions)}`)
    const touch = await read(selector => {
      const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect()
      return { x: Math.round(x + width / 2), y: Math.round(y + height / 2), height }
    }, browserSummary)
    assert.ok(touch.height >= 44, `Expected 44px touch target, got ${touch.height}`)
    await touchAt(mobileTools, touch.x, touch.y)
    await settledDisclosure('.conversation-browser-context', '.conversation-browser-context__data > summary')
    const readingWidth = await read(selector => {
      const message = document.querySelector(selector)
      const bodyElement = message.querySelector('.log-turn__body')
      const body = bodyElement.getBoundingClientRect()
      const context = message.querySelector('.conversation-browser-context').getBoundingClientRect()
      const title = message.querySelector('.conversation-browser-context__title')
      return { fullWidth: Math.abs(context.width - body.width) < 1, titleVisible: title.scrollWidth <= title.clientWidth + 1,
        bodyWidth: body.width, contextWidth: context.width, titleWidth: title.clientWidth, naturalTitleWidth: title.scrollWidth,
        cardWidth: message.getBoundingClientRect().width, grid: getComputedStyle(bodyElement).gridTemplateColumns,
        bodyParts: [...bodyElement.children].map(part => [part.className, [...part.children].map(child => child.className)]) }
    }, browserMessage)
    result.operations.push({ scene: 'mobile-browser-context-width', ...readingWidth })
    assert.ok(readingWidth.fullWidth && readingWidth.titleVisible, `The original Browser disclosure uses the reading width: ${JSON.stringify(readingWidth)}`)
    await frame('mobile-narrow-light-browser.png')
    await mobileTools.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: false })
    mobileTools.detach()
    result.operations.push({ scene: 'mobile', actualMobileConsumer: true, originalCoreRecords: true, touchOpened: true, targetHeight: touch.height, physicalDevice: false })

    await mode('desktop', 'answers'); await appearance('dark', 1080)
    await shown('[data-protocol-kind="capsule-answer"]')
    await frame('desktop-wide-dark-answer.png')
    await appearance('light', 332); await shown('[data-protocol-kind="capsule-answer"]')
    await frame('desktop-narrow-light-answer.png')
    await mode('mobile', 'answers'); await appearance('dark', 390)
    await shown('[data-protocol-kind="capsule-answer"]')
    await frame('mobile-narrow-dark-answer.png')
    assert.equal(await read(() => document.querySelector('[data-protocol-kind="capsule-answer"] .conversation-capsule-answer__answer')?.textContent), 'B, with a lighter shadow')
    result.operations.push({ scene: 'capsule-answer', originalCoreRecords: true, desktop: true, mobile: true })
    assert.deepEqual(await read(() => window.protocolCapture.controls), [])
    assert.equal(await read(() => window.protocolCapture.reads.length > 0), true)
    result.controls = await read(() => window.protocolCapture.controls)
    result.reads = await read(() => window.protocolCapture.reads)
    assert.deepEqual(result.errors, [])
    assert.deepEqual(await read(() => window.protocolCaptureErrors), [])
    result.passed = true
  } catch (error) {
    result.failure = { name: error.name, message: error.message, stack: error.stack }
    result.page = await read(() => ({ state: document.readyState, text: document.body.innerText.slice(0, 1000), errors: window.protocolCaptureErrors,
      motionSamples: window.protocolSizes, motionSupport: CSS.supports('interpolate-size: allow-keywords') && CSS.supports('selector(details::details-content)') }))
    await fs.writeFile(path.join(evidence, 'failure.png'), (await window.webContents.capturePage()).toPNG())
  } finally {
    await fs.writeFile(path.join(evidence, 'actual.json'), JSON.stringify(result, null, 2) + '\n')
    window.destroy(); app.exit(result.passed ? 0 : 1)
  }
})
