export { findVisibleTerminal } from '../../../src/main/terminal-probe-observer.ts'

export function readTerminalView(terminal) {
  if (!terminal) return null
  const { element, buffer: { active: buffer } } = terminal
  const { x, y, width, height } = element.querySelector('.xterm-screen').getBoundingClientRect()
  return {
    first: buffer.getLine(buffer.viewportY)?.translateToString(true).trim(),
    top: buffer.viewportY,
    base: buffer.baseY,
    focused: document.activeElement === element.querySelector('.xterm-helper-textarea'),
    box: { x, y, width, height, cols: terminal.cols, viewportWidth: innerWidth, viewportHeight: innerHeight },
  }
}

export function findVisibleTerminalRecord(terminal, expected) {
  if (!terminal) return null
  const buffer = terminal.buffer.active
  for (let row = buffer.viewportY; row < buffer.viewportY + terminal.rows; row++) {
    if (buffer.getLine(row)?.translateToString(true).trim() === expected) return { row, top: buffer.viewportY }
  }
  return null
}

export function installTerminalProbe(terminal) {
  const input = new Map()
  const parsed = new Map()
  const rendered = new Map()
  // Observe only the requested markers, only during this burst. Window focus
  // alone cannot distinguish a different DOM target from a missing dispatch.
  const textarea = terminal.textarea
  const doc = textarea?.ownerDocument
  const events = ['keypress', 'beforeinput', 'input', 'focus', 'blur', 'compositionstart', 'compositionend']
  let markers, changes, keySubscription
  const record = (key, phase, event) => {
    const row = markers.get(key)
    if (!row) return
    if (row[phase]) { row[phase].count++; return }
    row[phase] = {
      atRendererMs: performance.now(), count: 1, trusted: event.isTrusted,
      target: event.target === textarea, focused: doc.activeElement === textarea,
      composing: event.isComposing, modified: 'ctrlKey' in event ? event.ctrlKey || event.metaKey || event.altKey : null
    }
  }
  const observeEvent = event => {
    if (event.type === 'keypress') {
      record(event.charCode ? String.fromCharCode(event.charCode) : event.key, event.type, event)
    } else if (event.type === 'beforeinput' || event.type === 'input') {
      if (event.data?.length === 1) record(event.data, event.type, event)
    } else if (event.target === textarea) {
      if (changes.length < 32) changes.push({ type: event.type, atRendererMs: performance.now() })
      else if (changes.length === 32) changes.push({ type: 'overflow' })
    }
  }
  const stop = () => {
    if (!keySubscription) return
    for (const event of events) doc.removeEventListener(event, observeEvent, true)
    keySubscription.dispose()
    keySubscription = undefined
  }
  const observe = (times, range) => {
    const buffer = terminal.buffer.active
    // The marker ends in CRLF. Cursor coordinates follow the live screen,
    // while onRender ranges follow the reader's current viewport.
    const line = buffer.baseY + buffer.cursorY - 1
    if (range) {
      const row = line - buffer.viewportY
      if (row < range.start || row > range.end) return
    }
    const record = buffer.getLine(line)?.translateToString(true).trim()
    const key = /^KEY_(.)$/.exec(record ?? '')?.[1]
    if (key && !times.has(key)) times.set(key, performance.now())
  }
  const dataSubscription = terminal.onData(key => {
    if (key.length === 1 && (!markers || keySubscription && markers.has(key)) && !input.has(key)) input.set(key, performance.now())
  })
  const parseSubscription = terminal.onWriteParsed(() => observe(parsed))
  const renderSubscription = terminal.onRender(range => observe(rendered, range))
  return {
    begin(keys) {
      if (!doc || keySubscription) throw new Error('Expected an idle original terminal textarea')
      input.clear()
      parsed.clear()
      rendered.clear()
      changes = []
      markers = new Map([...keys].map(key => [key, { keypress: null, beforeinput: null, input: null, xtermKey: null }]))
      keySubscription = terminal.onKey(({ key, domEvent }) => record(key, 'xtermKey', domEvent))
      for (const event of events) doc.addEventListener(event, observeEvent, true)
    },
    focusChanges: () => changes,
    read(keys) {
      stop()
      return [...keys].map(key => ({
        keyEvents: markers?.get(key) ?? null,
        dataAtRendererMs: input.get(key) ?? null,
        parsedAtRendererMs: parsed.get(key) ?? null,
        renderedAtRendererMs: rendered.get(key) ?? null
      }))
    },
    dispose() {
      stop()
      dataSubscription.dispose()
      parseSubscription.dispose()
      renderSubscription.dispose()
    }
  }
}

export function installHiddenProtocolProbe(terminal, expectedReplies) {
  terminal.select(0, terminal.buffer.active.viewportY, 6)
  // Count physical calls only on this isolated xterm. onWriteParsed can
  // coalesce calls, and the Desktop write counter includes framing batches.
  const original = terminal.write, own = Object.getOwnPropertyDescriptor(terminal, 'write')
  let parsed = 0, drawn = 0, replies = 0, writes = 0, bytes = 0
  terminal.write = function (data, callback) {
    writes++
    bytes += typeof data === 'string' ? new TextEncoder().encode(data).length : data.byteLength
    return original.call(this, data, callback)
  }
  const observations = [terminal.onWriteParsed(() => parsed++), terminal.onRender(() => drawn++),
    terminal.onData(bytes => { if (expectedReplies.includes(bytes)) replies++ })]
  return {
    read(record) {
      const buffer = terminal.buffer.active
      const received = record && buffer.getLine(buffer.baseY + buffer.cursorY - 1)?.translateToString(true) === record
      return { parsed, drawn, replies, writes, bytes, received, selection: terminal.getSelection(), range: terminal.getSelectionPosition() }
    },
    dispose() {
      if (own) Object.defineProperty(terminal, 'write', own)
      else delete terminal.write
      for (const observation of observations) observation.dispose()
    },
  }
}

// Pin the private window before any UI operation. Screen sampling and SDK
// attachment must wait for the idle PTY boundary on that same window.
export function installWindowProbe(payload) {
  const originalRequire = process.getBuiltinModule('module').createRequire(payload + '/package.json')
  const electron = originalRequire('electron')
  function primary() {
    const windows = electron.BrowserWindow.getAllWindows().filter(window => /\/out\/renderer\//.test(window.webContents.getURL()))
    if (windows.length !== 1) throw new Error('Expected one packaged primary frame owner')
    return windows[0]
  }
  const owner = primary(), contents = owner.webContents
  let stopFocusWatch, activation
  return {
    activateOnce(activate, expected) {
      if (activation) throw new Error('Private foreground activation was already requested')
      activation = expected
      return activate(electron, owner, expected)
    },
    readFocus(watch) {
      return watch(electron, owner)()
    },
    startFocusWatch(watch) {
      stopFocusWatch = watch(electron, owner)
    },
    stopFocusWatch() {
      const stop = stopFocusWatch
      stopFocusWatch = undefined
      return stop()
    },
    async attachFrames(install, { sdkPath, socketPath, runId }) {
      if (primary() !== owner || owner.webContents !== contents) throw new Error('Private frame owner changed')
      if (activation && (contents.getURL() !== activation.rendererDocument ||
        await contents.executeJavaScript('globalThis.privateResponseToken') !== activation.token)) throw new Error('Private Renderer changed')
      this.frames = await install(contents, originalRequire(sdkPath), { socketPath, runId })
    },
    dispose() {
      stopFocusWatch?.()
      this.frames?.dispose()
    },
  }
}

// The passive pixel callback uses the private Main clock, as does the original
// PTY echo observed by the SDK. It has no OS presentation timestamp.
export async function installFrameProbe(contents, { CtxmuxClient }, { socketPath, runId }) {
  const sdk = new CtxmuxClient({ socketPath })
  const initial = await sdk.status(runId)
  const attachment = await sdk.attach(runId, initial.latest_output_bytes)
  let cursor = initial.latest_output_bytes
  if (attachment.snapshot.replay.truncated || attachment.snapshot.replay.chunks.length) throw new Error('Unexpected replay at the idle probe boundary')
  let active, error
  void (async () => {
    for await (const event of attachment.events()) {
      if (event.type !== 'output') {
        if (event.type === 'gap' || event.type === 'observation_discontinuity') throw new Error('Discontinuous original PTY observation')
        continue
      }
      const { start_byte: start, end_byte: end, data } = event.chunk
      if (start !== cursor || end !== start + data.length) throw new Error('Unexpected original PTY byte range')
      cursor = end
      if (!active) throw new Error('Unsolicited output from the keyboard fixture')
      active.raw = Buffer.concat([active.raw, data])
      if (active.raw.length > active.expected.length || !active.raw.equals(active.expected.subarray(0, active.raw.length))) {
        throw new Error('PTY echo did not match the original key and swatch')
      }
      if (active.raw.length === active.expected.length) {
        active.result.rawMs = performance.now() - active.started
        active.result.throughByte = cursor
        active.complete()
      }
    }
  })().catch(cause => { error = cause; active?.complete() })

  const matches = (frame, { box, bits, result }) => {
    const { width, height } = frame.getSize()
    const start = performance.now()
    const pixels = frame.toBitmap()
    result.capture.bitmapMs += performance.now() - start
    const xScale = width / box.viewportWidth, yScale = height / box.viewportHeight
    const cellWidth = box.width / box.cols
    const xs = bits.map((_, index) => Math.floor((box.x + cellWidth * (2 * index + 1)) * xScale))
    const rowMatches = y => bits.every((bit, index) => {
      const offset = (y * width + xs[index]) * 4
      const b = pixels[offset], g = pixels[offset + 1], r = pixels[offset + 2]
      return bit ? Math.min(r, g, b) >= 190 : Math.max(r, g, b) <= 60
    })
    for (let y = Math.max(0, Math.floor(box.y * yScale)); y + 2 < Math.min(height, Math.floor((box.y + box.height) * yScale)); y++) {
      if (rowMatches(y) && rowMatches(y + 2)) return true
    }
    return false
  }
  contents.beginFrameSubscription(false, frame => {
    const received = performance.now()
    if (!active || active.result.matchingFrameCallbackMs !== null || frame.isEmpty()) return
    const { result } = active, { capture } = result
    result.framesObserved++
    capture.firstCallbackMs ??= received - active.started
    const gap = active.previous === undefined ? null : received - active.previous
    active.previous = received
    if (gap !== null) capture.maxGapMs = Math.max(capture.maxGapMs ?? 0, gap)
    try {
      const matched = matches(frame, active)
      const elapsed = performance.now() - received
      // The matching check itself runs AFTER the timestamp we report.
      if (!matched) { capture.priorChecksMs += elapsed; return }
      capture.matchingCheckMs = elapsed
      capture.matchingGapMs = gap
      result.matchingFrameCallbackMs = received - active.started
    } catch (cause) { error = cause }
    active.complete()
  })
  return {
    async clockBracket() {
      if (error) throw error
      const start = performance.now()
      const point = await contents.executeJavaScript('({ now: performance.now(), origin: performance.timeOrigin })')
      const end = performance.now()
      // Chromium reports a reduced-precision clock. Include one millisecond
      // of uncertainty before comparing its observation to Main.
      return { origin: point.origin, lower: start - point.now - 1, upper: end - point.now + 1 }
    },
    async type({ key, expected, bits, box }) {
      if (error) throw error
      if (active) throw new Error('Previous key still pending')
      const dispatchAtMainMs = performance.now()
      const result = { dispatchAtMainMs, rawMs: null, matchingFrameCallbackMs: null, throughByte: null, framesObserved: 0,
        capture: { firstCallbackMs: null, maxGapMs: null, matchingGapMs: null, bitmapMs: 0, priorChecksMs: 0, matchingCheckMs: null },
        mainTurnMs: null }
      return await new Promise((resolve, reject) => {
        const finish = () => {
          clearTimeout(timer)
          clearImmediate(turn)
          active = undefined
          if (error) reject(error)
          else resolve(result)
        }
        active = { expected: Buffer.from(expected), raw: Buffer.alloc(0), bits, box, result,
          started: dispatchAtMainMs,
          complete() { if (error || result.rawMs !== null && result.matchingFrameCallbackMs !== null) finish() } }
        const timer = setTimeout(finish, 700)
        const turn = setImmediate(() => { result.mainTurnMs = performance.now() - dispatchAtMainMs })
        contents.sendInputEvent({ type: 'char', keyCode: key })
      })
    },
    dispose() {
      contents.endFrameSubscription()
      attachment.close()
    },
  }
}
