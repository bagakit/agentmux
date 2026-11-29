import assert from 'node:assert/strict'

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
export function startFrameWindow() {
  const entries = []
  let observer, frame, first, previous, intervals = 0, slow = 0, longest = 0
  if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
    observer = new PerformanceObserver(list => entries.push(...list.getEntries()))
    observer.observe({ type: 'longtask' })
  }
  const visit = () => {
    const now = performance.now()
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
  const started = performance.now()
  frame = requestAnimationFrame(visit)
  return () => {
    const end = performance.now()
    cancelAnimationFrame(frame)
    if (observer) { entries.push(...observer.takeRecords()); observer.disconnect() }
    const elapsedMs = end - started
    const firstFrameWaitMs = first === undefined ? null : first - started
    const tailGapMs = previous === undefined ? null : end - previous
    return {
      elapsedMs, firstFrameWaitMs, tailGapMs, frames: intervals,
      framesOver50Ms: intervals ? slow : null,
      maxFrameGapMs: first === undefined ? elapsedMs : Math.max(firstFrameWaitMs, longest, tailGapMs),
      longTasks: observer ? entries.length : null,
      longTaskBusyMs: observer ? entries.reduce((n, entry) => n + entry.duration, 0) : null,
    }
  }
}

export function responseWindow(main, renderer, focusEmulated) {
  return {
    async acquire(receipt, expected, waitFor) {
      assert.equal(focusEmulated, false, 'Cannot activate a focus-emulated diagnostic')
      await renderer.evaluate(`void (globalThis.privateResponseToken = ${JSON.stringify(expected.token)})`)
      receipt.activation = await main.evaluate(`probe.activateOnce(${activatePrivateWindow}, ${JSON.stringify(expected)})`)
      await waitFor('the original private native window to receive focus', async () => {
        const observed = await main.evaluate(`probe.readFocus(${watchWindowFocus})`)
        receipt.activation.observed = observed
        return observed.windowId === receipt.activation.windowId && observed.contentsId === receipt.activation.contentsId &&
          focused(observed.after, observed.windowId)
      })
    },
    async start() {
      await main.evaluate(`probe.startFocusWatch(${watchWindowFocus})`)
      await renderer.evaluate(`void (globalThis.stopResponseWindow = (${startFrameWindow})())`)
    },
    async stop() {
      const metrics = await renderer.evaluate('stopResponseWindow()')
      const focus = await main.evaluate('probe.stopFocusWatch()')
      const gaps = []
      if (focusEmulated !== false) gaps.push('focus-emulated')
      if (!focused(focus.before, focus.windowId) || !focused(focus.after, focus.windowId) || focus.losses.length) gaps.push('focus-lost')
      if (!(metrics.frames > 0)) gaps.push('no-frame-interval')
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
}
