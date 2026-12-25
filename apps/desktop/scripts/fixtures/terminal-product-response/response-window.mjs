import assert from 'node:assert/strict'

export const stats = values => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  const percentile = p => sorted[Math.ceil(p * sorted.length) - 1] ?? null
  return { count: sorted.length, p50: percentile(.5), p95: percentile(.95), p99: percentile(.99) }
}

// Serialized into the private Main only for an explicit foreground run.
// Match the child, profile and the document reached through Renderer CDP.
export async function activatePrivateWindow({ app }, owner, expected) {
  const contents = owner.webContents
  if (process.pid !== expected.pid || app.getPath('userData') !== expected.userData ||
      await contents.executeJavaScript('globalThis.privateResponseToken') !== expected.token ||
      contents.getURL() !== expected.rendererDocument) {
    throw new Error('Refusing to focus an unverified private window')
  }
  app.focus({ steal: true })
  owner.focus()
  return { pid: process.pid, windowId: owner.id, contentsId: contents.id }
}

function focused(point, windowId) {
  return point.appActive && point.focusedWindowId === windowId &&
    point.windowFocused && point.visible && point.minimized === false && point.contentsFocused
}

// Serialized into the private Main. A later focus regain cannot erase a loss.
export function watchWindowFocus({ app, BrowserWindow }, owner) {
  const contents = owner.webContents
  const snapshot = () => ({
    appActive: app.isActive(), focusedWindowId: BrowserWindow.getFocusedWindow()?.id ?? null,
    windowFocused: owner.isFocused(), visible: owner.isVisible(), minimized: owner.isMinimized(),
    contentsFocused: contents.isFocused(),
  })
  const before = snapshot()
  const losses = []
  const subscriptions = [
    [app, 'did-resign-active'], [owner, 'blur'], [owner, 'hide'], [owner, 'minimize'], [contents, 'blur'],
  ].map(([source, event]) => {
    const listener = () => losses.push(source === contents ? 'contents-blur' : event)
    source.on(event, listener)
    return () => source.off(event, listener)
  })
  return () => {
    for (const unsubscribe of subscriptions) unsubscribe()
    return { windowId: owner.id, contentsId: contents.id, before, after: snapshot(), losses }
  }
}

// Serialized into the private Renderer. Use callback arrival on the same
// monotonic clock as both boundaries. These are not display timestamps.
export function startFrameWindow(terminal, collectKeys) {
  // Keep the same callback stream. Bound even a stalled probe and give up
  // per-key attribution if the complete burst no longer fits.
  const arrivals = collectKeys ? [] : null
  let overflow = false
  const entries = []
  let observer, frame, first, previous, intervals = 0, slow = 0, longest = 0
  if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
    observer = new PerformanceObserver(list => entries.push(...list.getEntries()))
    observer.observe({ type: 'longtask' })
  }
  const started = performance.now()
  const scroll = terminal && { wheels: 0, intervals: 0, firstWheelMs: null, firstFrameWaitMs: null, oldest: null }
  let lastScrollFrame
  const onWheel = event => {
    if (!event.isTrusted || event.deltaY >= 0) return
    scroll.wheels++
    scroll.firstWheelMs ??= performance.now() - started
  }
  terminal?.element.addEventListener('wheel', onWheel, { capture: true, passive: true })
  const visit = () => {
    const now = performance.now()
    if (arrivals) {
      if (arrivals.length < 4096) arrivals.push(now)
      else overflow = true
    }
    // Only callbacks after the actual wheel and up to the first observation
    // of row zero on this same terminal can cover the scroll.
    if (scroll?.wheels && !scroll.oldest && terminal.element.isConnected) {
      const sinceWheelMs = now - started - scroll.firstWheelMs
      scroll.firstFrameWaitMs ??= sinceWheelMs
      if (now > lastScrollFrame) scroll.intervals++
      lastScrollFrame = now
      const buffer = terminal.buffer.active
      if (buffer.viewportY === 0) {
        scroll.oldest = { top: 0, first: buffer.getLine(0)?.translateToString(true).trim(), sinceWheelMs }
      }
    }
    first ??= now
    if (now > previous) {
      const gap = now - previous
      intervals++
      if (gap > 50) slow++
      longest = Math.max(longest, gap)
    }
    previous = now
    frame = requestAnimationFrame(visit)
  }
  frame = requestAnimationFrame(visit)
  const stop = () => {
    const end = performance.now()
    cancelAnimationFrame(frame)
    terminal?.element.removeEventListener('wheel', onWheel, true)
    if (observer) { entries.push(...observer.takeRecords()); observer.disconnect() }
    const elapsedMs = end - started
    const firstFrameWaitMs = first === undefined ? null : first - started
    const tailGapMs = previous === undefined ? null : end - previous
    return {
      ...(arrivals && { keyFrames: { arrivals, overflow, origin: performance.timeOrigin } }),
      elapsedMs, firstFrameWaitMs, tailGapMs, frames: intervals, scroll,
      framesOver50Ms: intervals ? slow : null,
      maxFrameGapMs: first === undefined ? elapsedMs : Math.max(firstFrameWaitMs, longest, tailGapMs),
      longTasks: observer ? entries.length : null,
      longTaskBusyMs: observer ? entries.reduce((n, entry) => n + entry.duration, 0) : null,
    }
  }
  return { stop, scroll }
}

// Join clocks after the entire burst. The Renderer can deliver a draw while
// Main is still waiting for the next matching bitmap callback.
export function correlateKeyFrames(measurement, clockBefore, clockAfter, keyFrames) {
  measurement.keyFrameCoverage = 'clock-unconfirmed'
  if (Number.isFinite(clockBefore.origin) && clockBefore.origin === clockAfter.origin &&
      clockBefore.lower <= clockAfter.upper && clockAfter.lower <= clockBefore.upper) {
    const lower = Math.min(clockBefore.lower, clockAfter.lower)
    const upper = Math.max(clockBefore.upper, clockAfter.upper)
    measurement.rendererClock = { before: clockBefore, after: clockAfter }
    const { origin, arrivals, overflow } = keyFrames
    const covered = origin === clockBefore.origin && Array.isArray(arrivals) && arrivals.length > 0 && !overflow
    measurement.keyFrameCoverage = covered ? 'complete' : overflow ? 'overflow' : 'unavailable'
    for (const sample of measurement.samples) {
      if (!Number.isFinite(sample.dispatchAtMainMs)) continue
      const sinceDispatch = timestamp => [lower, upper].map(offset => timestamp - sample.dispatchAtMainMs + offset)
      if (Number.isFinite(sample.dataAtRendererMs)) sample.dataMsBound = sinceDispatch(sample.dataAtRendererMs)
      if (Number.isFinite(sample.parsedAtRendererMs)) sample.parseMsBound = sinceDispatch(sample.parsedAtRendererMs)
      if (Number.isFinite(sample.renderedAtRendererMs)) {
        sample.renderMsBound = sinceDispatch(sample.renderedAtRendererMs)
        if (Number.isFinite(sample.matchingFrameCallbackMs)) {
          sample.renderToFrameCallbackMsBound = [
            sample.matchingFrameCallbackMs - sample.renderMsBound[1],
            sample.matchingFrameCallbackMs - sample.renderMsBound[0]
          ]
          if (!covered || sample.renderMsBound[1] < 0) continue
          const matching = sample.dispatchAtMainMs + sample.matchingFrameCallbackMs
          let certain = 0, possible = 0, previous, maxGap = null
          for (const arrival of arrivals) {
            if (arrival < sample.renderedAtRendererMs) continue
            if (arrival + lower > matching) break
            possible++
            if (arrival === sample.renderedAtRendererMs || arrival + upper > matching) continue
            if (previous !== undefined) maxGap = Math.max(maxGap ?? 0, arrival - previous)
            previous = arrival
            certain++
          }
          sample.rendererFramesBeforeMatchBound = [certain, possible]
          sample.maxRendererFrameGapMs = maxGap
        }
      }
    }
  }
}

// Never subtract absolute performance.now() readings from different processes.
// For every key, Main dispatch <= child stdin <= stdout.write <= Main SDK echo.
// Intersect these constraints on the child-to-Main offset over a single burst.
export function correlatePtyEcho(runs, { runId, pid }, transcript) {
  assert.ok(runId && Number.isSafeInteger(pid) && pid > 0 && transcript.pid === pid, 'Expected the original PTY process')
  const { timings } = transcript
  const keys = runs.flatMap(run => run.samples.map(sample => sample.key))
  assert.equal(new Set(keys).size, keys.length, 'Keyboard markers must be unique')
  assert.deepEqual(timings.map(row => row.byte), keys.map(key => key.charCodeAt(0)), 'PTY marker order changed')
  let index = 0
  for (const run of runs) {
    assert.ok(run.runId === runId && run.pid === pid, 'Keyboard burst changed Run or process')
    let lower = -Infinity, upper = Infinity
    for (const sample of run.samples) {
      const { received, writing, returned } = timings[index++]
      assert.ok([received, writing, returned, sample.dispatchAtMainMs, sample.rawMs].every(Number.isFinite)
        && received <= writing && writing <= returned, 'Missing or unordered PTY timings')
      lower = Math.max(lower, sample.dispatchAtMainMs - received)
      upper = Math.min(upper, sample.dispatchAtMainMs + sample.rawMs - writing)
      sample.ptyReceivedAtMs = received
      sample.ptyWritingAtMs = writing
      sample.ptyWriteCallMs = returned - writing
    }
    assert.ok(run.samples.length && lower <= upper, 'No common PTY clock offset for the original keys')
    run.ptyClock = { lower, upper }
    for (const sample of run.samples) {
      const received = sample.ptyReceivedAtMs - sample.dispatchAtMainMs
      const afterWrite = sample.dispatchAtMainMs + sample.rawMs - sample.ptyWritingAtMs
      sample.ptyReceiveMsBound = [received + lower, received + upper]
      if (sample.dataMsBound) sample.dataToPtyMsBound = [received + lower - sample.dataMsBound[1], received + upper - sample.dataMsBound[0]]
      sample.ptyPrepareMs = sample.ptyWritingAtMs - sample.ptyReceivedAtMs
      sample.ptyWriteToSdkMsBound = [afterWrite - upper, afterWrite - lower]
    }
  }
}

// Keep the operation error as the primary failure. Stop may fail independently.
export async function measureResponse(monitor, receipt, operation, { terminal, keyFrames } = {}) {
  await monitor.start(terminal, Boolean(keyFrames))
  let completed = false
  try {
    const result = await operation()
    completed = true
    return result
  } finally {
    try {
      receipt.renderer = await monitor.stop()
      if (keyFrames && receipt.renderer?.keyFrames) {
        Object.assign(keyFrames, receipt.renderer.keyFrames)
        delete receipt.renderer.keyFrames
      }
    }
    catch (error) {
      receipt.stopError = String(error)
      if (completed) throw error
    }
  }
}

export function responseWindow(main, renderer, focusEmulated) {
  return {
    async acquire(receipt, expected, waitFor) {
      assert.equal(focusEmulated, false, 'Cannot activate a focus-emulated diagnostic')
      await renderer.evaluate(`void (globalThis.privateResponseToken = ${JSON.stringify(expected.token)})`)
      receipt.activation = await main.evaluate(`probe.activateOnce(${activatePrivateWindow}, ${JSON.stringify(expected)})`)
      await waitFor('the original private native window and its visible Renderer to receive focus', async () => {
        const observed = await main.evaluate(`probe.readFocus(${watchWindowFocus})`)
        receipt.activation.observed = observed
        // Chromium may still be occluded after Electron confirms native focus.
        receipt.activation.rendererVisible = await renderer.evaluate(`globalThis.privateResponseToken === ${JSON.stringify(expected.token)} && document.visibilityState === 'visible'`)
        return observed.windowId === receipt.activation.windowId && observed.contentsId === receipt.activation.contentsId &&
          focused(observed.after, observed.windowId) && receipt.activation.rendererVisible
      })
    },
    async start(terminal = 'undefined', collectKeys = false) {
      await main.evaluate(`probe.startFocusWatch(${watchWindowFocus})`)
      try {
        await renderer.evaluate(`void (globalThis.productResponseWindow = (${startFrameWindow})(${terminal}, ${collectKeys}))`)
      } catch (error) {
        await main.evaluate('probe.stopFocusWatch()').catch(() => {})
        throw error
      }
    },
    observedOldest: () => renderer.evaluate('productResponseWindow.scroll.oldest'),
    async stop() {
      const [metrics, focus] = await Promise.all([
        renderer.evaluate('productResponseWindow.stop()'), main.evaluate('probe.stopFocusWatch()'),
      ])
      const gaps = []
      if (focusEmulated !== false) gaps.push('focus-emulated')
      if (!focused(focus.before, focus.windowId) || !focused(focus.after, focus.windowId) || focus.losses.length) gaps.push('focus-lost')
      if (!(metrics.frames > 0)) gaps.push('no-frame-interval')
      if (metrics.scroll && !metrics.scroll.intervals) gaps.push('no-wheel-interval')
      if (metrics.scroll && !metrics.scroll.oldest) gaps.push('missing-oldest-frame')
      return { ...metrics, focus, gaps }
    },
  }
}

export function verifyForegroundCoverage({ runs, activeReading, chat }) {
  const windows = [...runs, { label: 'active-reading', renderer: activeReading.renderer }]
  assert.equal(runs.length, 3, 'Expected all three keyboard workloads')
  if (chat) {
    for (const [round, group] of [['first', chat.navigation], ['revisit', chat.navigation.revisit]]) {
      for (const route of ['space', 'focus']) windows.push({ label: round + '-' + route, renderer: group[route].renderer })
    }
  }
  const missing = windows.filter(row => row.renderer.gaps.length)
  assert.equal(missing.length, 0, 'Missing native foreground coverage ' +
    missing.map(row => row.label + ' ' + row.renderer.gaps.join(', ')).join(' | '))
  const scroll = activeReading.renderer.scroll
  assert.ok(scroll?.wheels > 0 && scroll.intervals > 0, 'No frame interval within the wheel operation')
  assert.equal(scroll.oldest?.top, 0, 'No frame sampled at the oldest position')
  assert.equal(activeReading.oldest.top, 0)
  assert.ok(activeReading.oldest.first && activeReading.oldest.first === scroll.oldest.first,
    'The frame must observe the same original first line as the terminal read')
}

export function responseVerdict(foregroundRequired, completed) {
  return {
    diagnosticPassed: foregroundRequired ? null : completed,
    foregroundPassed: foregroundRequired ? completed : null,
  }
}
