import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { responseVerdict, responseWindow, verifyForegroundCoverage } from './fixtures/terminal-product-response/response-window.mjs'
import { measureHistoryScroll } from './fixtures/terminal-product-response/active-reading.mjs'
import { stopTerminalProbe } from './fixtures/terminal-product-response/cleanup.mjs'
import { startChatFixture } from './fixtures/terminal-product-response/chat.mjs'
import { measureConversationNavigation, navigationSample, readReplySources, verifyRevisits } from './fixtures/terminal-product-response/chat-navigation.mjs'
import { contendWithProviderReads } from './fixtures/terminal-product-response/history.mjs'
import { runTerminalKeyBurst, verifyKeyboardLoad } from './fixtures/terminal-product-response/keyboard-load.mjs'

const background = { id: 'background', pid: 123 }
const chatRun = { id: 'chat', pid: 456 }

const captured = ['original', 'captured', 'record']
const native = ['original', 'native', 'provider', 'thread', 'reply']
const navigation = { clickAt: 100, clickHandledAt: 101, editableAt: 115,
  keyAt: 124, inputAt: 127, draftAt: 135, preview: captured, previewAt: 150 }

test('preserves preview, original body, disclosure and keyboard timings independently', () => {
  const cold = navigationSample(navigation, 'original')
  assert.deepEqual([cold.previewMs, cold.bodyMs, cold.expansionToBodyMs], [50, null, null])
  assert.deepEqual([cold.editableMs, cold.keyToInputMs, cold.keyToDraftFrameMs, cold.navigationClickToScriptedInputMs],
    [15, 3, 11, 35])
  const opened = { ...navigation, expandAt: 200, bodyAt: 230, body: captured }
  const expanded = navigationSample(opened, 'original')
  assert.deepEqual([expanded.previewMs, expanded.bodyMs, expanded.expansionToBodyMs], [50, null, 30])
  const spontaneous = navigationSample({ ...navigation, bodyAt: 170, body: native }, 'original')
  assert.deepEqual([spontaneous.previewMs, spontaneous.bodyMs, spontaneous.expansionToBodyMs], [50, 70, null])
  assert.throws(() => navigationSample({ ...opened, body: native }, 'original'), /another record/)
  assert.throws(() => navigationSample({ ...navigation, expandAt: 180 }, 'original'), /must reveal/)
  assert.throws(() => navigationSample({ ...navigation, draftAt: undefined }, 'original'), /draft observations/)
  assert.throws(() => navigationSample({ ...navigation, inputAt: 120 }, 'original'), /in order/)
  assert.throws(() => navigationSample(navigation, 'other'), /another Session/)
})

test('only the same original assistant records can certify an already available reply', async () => {
  const opened = { hostId: 'local', sessionId: 'original' }
  const calls = []
  const history = { async call(method, input) {
    calls.push([method, input.hostId, input.agentSessionId, input.source, input.kind, input.query])
    const item = input.source === 'captured' ? { kind: 'assistant_message', agentSessionId: 'original', id: 'record' }
      : { kind: 'assistant-message', id: 'reply' }
    return { ...input, nativeSource: { providerId: 'provider', nativeSessionId: 'thread' },
      items: [{ item }, { item: { kind: 'user-message', id: 'irrelevant' } }] }
  } }
  const ready = await readReplySources(history, opened)
  assert.deepEqual(calls, ['captured', 'native'].map(source =>
    ['agent.history', 'local', 'original', source, 'text', 'Background conversation record 99.']))
  assert.deepEqual(ready.sources.map(source => source.keys), [[captured], [native]])
  assert.equal(navigationSample({ ...navigation, body: native, bodyAt: 215 }, 'original', ready).bodyMs, 115)
  const other = ['original', 'native', 'provider', 'other-thread', 'reply']
  assert.throws(() => navigationSample({ ...navigation, body: other, bodyAt: 215 }, 'original', ready), /exact reply/)
  const unknown = await readReplySources({ async call() { throw new Error('unavailable') } }, opened)
  assert.equal(unknown.sources[0].error, 'unavailable')
  assert.throws(() => navigationSample(navigation, 'original', unknown), /exact reply/)
  await assert.rejects(readReplySources(history, { ...opened, sessionId: 'other' }), /original/)
})

test('rejects an unbound Run before any navigation or input', async () => {
  await assert.rejects(measureConversationNavigation({ opened: { runId: 'expected' },
    readRun: async () => ({ ...chatRun, state: { type: 'running' } }) }), assert.AssertionError)
})

for (const arrival of ['metrics stop', 'waiting for the toggle', 'an intervening pointerdown', 'a missed click', 'explicit expansion']) {
  test(`first Focus preview becomes a body during ${arrival}`, async () => {
    const receipt = {}, events = []
    let draft = '', timing, attempts = 0
    const showNative = () => Object.assign(timing, { body: native, bodyAt: 170 })
    const observer = {
      text: () => draft, timing: () => timing, dispose() {},
      toggle: () => 'toggle', disclosure: () => ({ timing, disclosureEvents: events }),
    }
    const context = {
      AbortController, window: { addEventListener() {} }, document: { querySelectorAll: () => [] },
      productResponseWindow: {
        start() {
          timing = { ...navigation }
          if (draft !== 'a') showNative()
        },
        stop() { if (arrival === 'metrics stop') showNative() },
      },
    }
    const renderer = {
      async evaluate(expression) {
        const result = runInNewContext(expression, context)
        context.chatNavigation = observer
        return structuredClone(result) // CDP returns a snapshot, never a live reference.
      },
      async call(method, event) {
        assert.equal(method, 'Input.dispatchKeyEvent')
        if (event.type === 'keyDown') {
          draft += event.key
          timing.draft = draft
        }
      },
    }
    const run = measureConversationNavigation({
      renderer, monitor: context.productResponseWindow, receipt, waitFor: (_, observe) => observe(),
      opened: { sessionId: 'original', runId: chatRun.id, leaveConversation() {} },
      readRun: async () => ({ ...chatRun, state: { type: 'running' } }),
      readSources: async () => ({ sources: [{ keys: [native, captured] }] }),
      async click(selector, stopWhen) {
        if (selector !== 'toggle') return
        attempts++
        if (arrival === 'an intervening pointerdown') events.push({ type: 'pointerdown', onToggle: false })
        if (arrival === 'waiting for the toggle' || events.length) showNative()
        if (stopWhen && await renderer.evaluate(stopWhen)) return false
        events.push({ type: 'pointerdown', onToggle: true })
        if (arrival === 'explicit expansion') Object.assign(timing, { expandAt: 180, bodyAt: 210, body: captured })
        else showNative()
        return true
      },
    })
    if (arrival === 'a missed click' || arrival === 'an intervening pointerdown') {
      await assert.rejects(run, arrival === 'a missed click' ? /No trusted click/ : /before any pointer event/)
      assert.equal(receipt.focus.mouse[0].type, 'pointerdown')
    } else {
      await run
      const expanded = arrival === 'explicit expansion'
      assert.deepEqual([receipt.focus.previewMs, receipt.focus.bodyMs, receipt.focus.expansionToBodyMs],
        expanded ? [50, null, 30] : [50, 70, null])
      assert.equal(receipt.beforeRevisit.explicitlyExpanded, expanded)
      assert.equal(events.length, Number(expanded))
    }
    assert.equal(attempts, arrival === 'metrics stop' ? 0 : 1)
    assert.equal(draft, 'abcd')
  })
}

test('a subsequent keyboard disclosure and readable revisits cannot excuse the missed mouse click', () => {
  const focus = { body: captured, bodyMs: null, expansionToBodyMs: 38 }
  const body = { body: captured, bodyMs: 30 }
  const revisit = { focus: body, space: body }
  verifyRevisits({ focus, revisit })
  assert.throws(() => verifyRevisits({ focus: { ...focus, mouseFailure: 'missed', diagnosticInput: 'Enter' }, revisit }), /missed/)
  assert.throws(() => verifyRevisits({ focus, revisit: { focus: body, space: { preview: captured, bodyMs: null } } }), /preview alone/)
  assert.throws(() => verifyRevisits({ focus, revisit: { focus: { ...body, disclosureFailure: { message: 'unavailable' } }, space: body } }), /unavailable/)
})

function activity() {
  const status = (original, throughByte) => ({ ...original, state: 'running', throughByte })
  return {
    samples: [{ dispatchAtMainMs: 100 }, { dispatchAtMainMs: 200 }],
    activity: {
      afterFirstKeyMs: 10, beforeLastKeyMs: 20,
      originalBackground: background, originalChat: chatRun,
      initial: { requestedAtMs: 10, completedAtMs: 11, background: status(background, 200), chat: status(chatRun, 20) },
      final: { requestedAtMs: 18, completedAtMs: 19, background: status(background, 320), chat: status(chatRun, 40) },
      chatDeltas: [
        { startedAtMs: 3, flushedAtMs: 4 },
        { startedAtMs: 10, flushedAtMs: 11 },
        { startedAtMs: 12, flushedAtMs: 13 },
        { startedAtMs: 16, flushedAtMs: 17 },
        { startedAtMs: 17, flushedAtMs: 19 },
        { startedAtMs: 21, flushedAtMs: 22 },
      ],
    },
  }
}

test('counts only fully flushed chat deltas between two original Run observations', () => {
  const burst = activity()
  assert.deepEqual(verifyKeyboardLoad(burst), { backgroundPtyBytes: 120, chat: {
    deltasDuringInput: 2, firstDelta: burst.activity.chatDeltas[2], lastDelta: burst.activity.chatDeltas[3],
    nativeOutputBytesDuringInput: 20,
  } })
  burst.activity.chatDeltas.splice(2, 2)
  assert.throws(() => verifyKeyboardLoad(burst), /No streamed chat deltas flushed inside/)
})

test('rejects background work outside the first and last original key dispatch', () => {
  const early = activity()
  early.activity.initial.requestedAtMs = 9
  assert.throws(() => verifyKeyboardLoad(early), /status observations must complete inside/)
  const late = activity()
  late.activity.final.completedAtMs = 21
  assert.throws(() => verifyKeyboardLoad(late), /status observations must complete inside/)
  const undispatched = activity()
  delete undispatched.samples[1].dispatchAtMainMs
  assert.throws(() => verifyKeyboardLoad(undispatched), /Missing first or last Chromium key dispatch/)
})

test('rejects stationary output or a different Run or process in either status observation', () => {
  const idlePty = activity()
  idlePty.activity.final.background.throughByte = idlePty.activity.initial.background.throughByte
  assert.throws(() => verifyKeyboardLoad(idlePty), /Background PTY: no original output progress/)
  const idleChat = activity()
  idleChat.activity.final.chat.throughByte = idleChat.activity.initial.chat.throughByte
  assert.throws(() => verifyKeyboardLoad(idleChat), /Chat PTY: no original output progress/)
  const replaced = activity()
  replaced.activity.initial.chat.pid++
  assert.throws(() => verifyKeyboardLoad(replaced), /Chat PTY: original Run and process/)
  const other = activity()
  other.activity.final.background.id = 'other-run'
  assert.throws(() => verifyKeyboardLoad(other), /Background PTY: original Run and process/)
})

test('requires each public history reader to advance between interior keys', async () => {
  const measure = readers => runTerminalKeyBurst('ABCDEF', async key => {
    for (const [index, reader] of readers.entries()) {
      if (key === 'A' || key === 'F') {
        reader.requests++
        reader.items++
      }
      if (key === 'B' && reader.active) {
        reader.requests += index + 1
        if (!reader.empty) reader.items += (index + 1) * 16
      }
    }
    return { dispatchAtMainMs: performance.now() }
  }, { readers })
  const readers = Array.from({ length: 4 }, () => ({ requests: 8, items: 128, active: true }))
  assert.deepEqual(verifyKeyboardLoad(await measure(readers)), {
    historyResponsesDuringInput: [1, 2, 3, 4], historyItemsDuringInput: [16, 32, 48, 64],
  })
  readers[2].empty = true
  const blank = await measure(readers)
  assert.throws(() => verifyKeyboardLoad(blank), /Every reader must receive original records/)
  readers[2].empty = false
  readers[2].active = false
  const missed = await measure(readers)
  assert.throws(() => verifyKeyboardLoad(missed), /Every reader must make progress/)
  const empty = await measure([])
  assert.throws(() => verifyKeyboardLoad(empty), /Expected the same public history readers/)
})

for (const path of [['a', 'a'], ['a', 'b', 'a']]) {
  test('rejects repeated history cursors within one walk: ' + path.join(' → '), async () => {
    const source = { nativeHandle: { sessionId: 'original' } }
    const stalled = Promise.withResolvers()
    let index = 0
    const client = { async call(method, params) {
      if (method === 'agent.native.ls') return { sessions: [{ source }] }
      assert.equal(method, 'agent.native.history')
      assert.equal(params.cursor, path[index - 1])
      const nextCursor = path[index++]
      if (index === path.length) stalled.resolve()
      return { items: params.cursor ? [] : [{ id: 'first' }], nextCursor }
    } }
    await assert.rejects(contendWithProviderReads([client], {}, 'original', () => stalled.promise), /cursor did not advance/)
  })
}

test('runs the real loopback stream during the keyboard burst without waiting for background status on the key path', async () => {
  const chat = await startChatFixture(process.execPath, 'unused-test-executor-home')
  let streamed = ''
  let drain
  try {
    const option = 'model_providers.probe.base_url='
    const base = JSON.parse(chat.executor.args.find(argument => argument.startsWith(option)).slice(option.length))
    const response = await fetch(`${base}/responses`, { method: 'POST', body: chat.prompt })
    assert.equal(response.status, 200)
    drain = (async () => {
      for await (const text of response.body.pipeThrough(new TextDecoderStream())) streamed += text
    })().catch(error => error)
    assert.equal(chat.observed.deltasWritten, 0)
    const begins = Promise.withResolvers()
    const ends = Promise.withResolvers()
    const calls = []
    const keys = 'ABCDEFGHIJ'
    const burst = await runTerminalKeyBurst(keys, async key => {
      const dispatchAtMainMs = performance.now() + 100
      if (key === 'B') begins.resolve()
      if (key === 'I') ends.resolve()
      await delay(33)
      return { dispatchAtMainMs }
    }, {
      background, chat: { original: chatRun, release: chat.release, readDeltas: chat.readDeltas },
      async readStatus(id) {
        const observation = calls.push(id)
        const initial = observation <= 2
        await (initial ? begins.promise : ends.promise)
        const original = id === background.id ? background : chatRun
        return { ...original, state: { type: 'running' }, latest_output_bytes: initial ? 20 : 150 }
      },
    })
    assert.deepEqual(calls, [background.id, chatRun.id, background.id, chatRun.id])
    assert.equal(burst.samples.length, keys.length)
    const observed = verifyKeyboardLoad(burst)
    assert.equal(observed.backgroundPtyBytes, 130)
    assert.equal(observed.chat.nativeOutputBytesDuringInput, 130)
    assert.ok(observed.chat.deltasDuringInput >= 2)
    assert.ok(observed.chat.deltasDuringInput < chat.observed.deltasWritten, 'Pre- and post-fence SSE writes do not count')
    assert.match(streamed, /event: response.output_text.delta\n/)
  } finally {
    await chat.close()
    await drain
  }
})

for (const unresponsive of [false, true]) {
  test(`withdraw the Host only after the private Desktop exits (${unresponsive ? 'forced' : 'requested'})`,
    { skip: process.platform === 'win32' }, async t => {
    const root = await mkdtemp(join(tmpdir(), 'terminal-exit-'))
    const desktop = spawn(process.execPath, ['-e', `
      process.on('SIGTERM', () => { if (!${unresponsive}) setImmediate(() => process.exit(0)) })
      setInterval(() => {}, 1000)
      process.send('ready')
    `], { detached: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
    t.after(async () => {
      if (desktop.exitCode === null && desktop.signalCode === null) {
        desktop.kill('SIGKILL')
        await once(desktop, 'exit')
      }
      await rm(root, { recursive: true })
    })
    await once(desktop, 'message', { signal: AbortSignal.timeout(5000) })
    let withdrawals = 0
    desktop.kill('SIGTERM')
    assert.equal(await stopTerminalProbe(desktop, root, async () => {
      if (unresponsive) assert.equal(desktop.signalCode, 'SIGKILL')
      else assert.equal(desktop.exitCode, 0)
      withdrawals++
    }), !unresponsive)
    assert.equal(withdrawals, 1)
  })
}

test('an unconfirmed Host removal stays a failed cleanup', async () => {
  const failure = new Error('Host removal unconfirmed')
  await assert.rejects(stopTerminalProbe({ exitCode: 0 }, undefined, async () => { throw failure }), failure)
})

function responseHarness({ emulated = false, active = true, focusedId = 7, contentsFocused = true } = {}) {
  const app = Object.assign(new EventEmitter(), { isActive: () => active })
  const webContents = Object.assign(new EventEmitter(), { id: 4, isFocused: () => contentsFocused })
  const owner = Object.assign(new EventEmitter(), { id: 7, webContents,
    isFocused: () => true, isVisible: () => true, isMinimized: () => false })
  const electron = { app, BrowserWindow: { getFocusedWindow: () => ({ id: focusedId }) } }
  const probe = { startFocusWatch(watch) { this.stopFocusWatch = watch(electron, owner) } }
  let now = 100, visit, wheelListener
  const buffer = { viewportY: 5100, getLine: () => ({ translateToString: () => 'oldest' }) }
  const element = {
    isConnected: true,
    addEventListener(name, fn) { assert.equal(name, 'wheel'); wheelListener = fn },
    removeEventListener(name, fn) { assert.equal(fn, wheelListener); wheelListener = undefined },
  }
  const context = {
    terminal: { element, buffer: { active: buffer } },
    performance: { now: () => now }, PerformanceObserver: { supportedEntryTypes: [] },
    requestAnimationFrame(callback) { visit = callback; return 1 },
    cancelAnimationFrame() { visit = undefined },
  }
  const monitor = responseWindow({ evaluate: code => structuredClone(runInNewContext(code, { probe })) },
    { evaluate: code => structuredClone(runInNewContext(code, context)) }, emulated)
  return { monitor, owner, app,
    wheel(top, trusted = true) {
      wheelListener({ isTrusted: trusted, deltaY: -1 })
      buffer.viewportY = top
    },
    frame(ms) { now += ms; visit(now) },
    wait(ms) { now += ms },
  }
}

test('counts interior intervals while retaining longer first and last waits on independent windows', async () => {
  const h = responseHarness()
  await h.monitor.start()
  h.frame(105); h.frame(16); h.frame(68); h.wait(4)
  const keys = await h.monitor.stop()
  assert.deepEqual([keys.frames, keys.framesOver50Ms, keys.firstFrameWaitMs, keys.tailGapMs, keys.maxFrameGapMs],
    [2, 1, 105, 4, 105])
  assert.equal(keys.longTasks, null)
  assert.deepEqual(keys.gaps, [])

  const positions = [{ top: 2300, first: 'middle' }, { top: 0, first: 'oldest' }]
  const scroll = { tail: { top: 5100 } }
  await measureHistoryScroll({
    receipt: scroll, monitor: h.monitor, terminal: 'terminal',
    wheel(_, direction) { assert.equal(direction, -1); h.wheel(positions[0].top); h.frame(16) },
    waitFor: (_, read) => read(),
    read() { const position = positions.shift(); if (!position.top) h.wait(180); return position },
    status: () => ({ latest_output_bytes: 4 }), advance: () => ({ latest_output_bytes: 24 }),
  })
  assert.deepEqual(scroll.steps.map(step => step.first), ['middle', 'oldest'])
  assert.equal(scroll.liveBytesDuringRead, 20)
  const { renderer } = scroll
  assert.deepEqual([renderer.frames, renderer.framesOver50Ms, renderer.firstFrameWaitMs, renderer.tailGapMs, renderer.maxFrameGapMs],
    [1, 0, 16, 180, 180])
  assert.equal(renderer.elapsedMs, 212)
  assert.equal(renderer.scroll.oldest.sinceWheelMs, 32)
  verifyForegroundCoverage({ runs: Array(3).fill({ renderer: keys }), activeReading: scroll })
})

test('missing frames and a single callback cannot qualify typing or active reading', async () => {
  const h = responseHarness()
  await h.monitor.start()
  h.frame(10); h.frame(16)
  const valid = { renderer: await h.monitor.stop() }
  for (const callbacks of [0, 1]) {
    await h.monitor.start()
    if (callbacks) h.frame(17)
    h.wait(125)
    const renderer = await h.monitor.stop()
    assert.deepEqual([renderer.frames, renderer.framesOver50Ms, renderer.maxFrameGapMs], [0, null, 125])
    assert.throws(() => verifyForegroundCoverage({ runs: [valid, valid, valid], activeReading: { renderer } }),
      /active-reading no-frame-interval/)
    assert.throws(() => verifyForegroundCoverage({ runs: [valid, { label: 'burst', renderer }, valid], activeReading: valid }),
      /burst no-frame-interval/)
  }
})

test('emulation, a different focused window, inactive contents and transient losses cannot qualify a native run', async () => {
  for (const [options, event] of [
    [{ emulated: true }], [{ active: false }], [{ focusedId: 3 }], [{ contentsFocused: false }],
    [{}, 'did-resign-active'], [{}, 'blur'], [{}, 'contents-blur'], [{}, 'hide'], [{}, 'minimize'],
  ]) {
    const h = responseHarness(options)
    await h.monitor.start()
    h.frame(16)
    if (event === 'did-resign-active') h.app.emit(event)
    else if (event === 'contents-blur') h.owner.webContents.emit('blur')
    else if (event) h.owner.emit(event)
    h.frame(16)
    const renderer = await h.monitor.stop()
    if (event) assert.deepEqual(renderer.focus.losses, [event])
    for (const emitter of [h.app, h.owner, h.owner.webContents]) assert.deepEqual(emitter.eventNames(), [])
    const run = { label: 'keys', renderer }
    assert.throws(() => verifyForegroundCoverage({ runs: [run, run, run], activeReading: run }),
      options.emulated ? /focus-emulated/ : /focus-lost/)
  }
})

test('preserves the last confirmed scroll position and frame gap if the next wheel loses focus', async () => {
  const h = responseHarness()
  const receipt = { tail: { top: 5100 } }
  await assert.rejects(measureHistoryScroll({
    receipt, monitor: h.monitor, terminal: 'terminal',
    wheel(current) {
      h.wheel(500)
      h.frame(16)
      if (current.top === 500) { h.owner.emit('blur'); h.wait(125); throw new Error('wheel interrupted') }
    },
    waitFor: (_, read) => read(), read: () => ({ top: 500, first: 'pinned' }),
    status: () => ({ latest_output_bytes: 1 }), advance: () => ({ latest_output_bytes: 2 }),
  }), /wheel interrupted/)
  assert.deepEqual(receipt.steps, [{ top: 500, first: 'pinned' }])
  assert.equal(receipt.oldest, undefined)
  assert.deepEqual(receipt.renderer.gaps, ['focus-lost', 'missing-oldest-frame'])
  assert.equal(receipt.renderer.tailGapMs, 125)
})

test('requests focus only on the original private document and never retries activation while waiting', async () => {
  const expected = { pid: process.pid, userData: 'isolated', rendererDocument: 'file:///private/index.html', token: 'original' }
  const renderer = {}
  const calls = []
  const app = {
    getPath(name) { assert.equal(name, 'userData'); return expected.userData },
    focus(options) { calls.push(['app', options.steal]) },
  }
  const owner = { id: 7, focus() { calls.push(['window', this.id]) }, webContents: {
    id: 8, getURL: () => expected.rendererDocument, executeJavaScript: code => runInNewContext(code, renderer),
  } }
  const probe = {
    activateOnce: (activate, target) => activate({ app }, owner, target),
    readFocus() {
      const appActive = calls.length > 2
      calls.push(['read'])
      return { windowId: 7, contentsId: 8, after: {
        focusedWindowId: 7, appActive, windowFocused: true, contentsFocused: true, visible: true, minimized: false,
      } }
    },
  }
  const create = emulated => responseWindow({ evaluate: code => runInNewContext(code, { probe, process }) },
    { evaluate: code => runInNewContext(code, renderer) }, emulated)
  const waitFor = async (_, observe) => { assert.equal(await observe(), false); assert.equal(await observe(), true) }
  await assert.rejects(create(true).acquire({}, expected, waitFor), /emulated/)
  for (const wrong of [{ pid: -1 }, { userData: 'different' }, { rendererDocument: 'different' }]) {
    await assert.rejects(create(false).acquire({}, { ...expected, ...wrong }, waitFor), /unverified/)
  }
  const readToken = owner.webContents.executeJavaScript
  owner.webContents.executeJavaScript = () => 'different'
  await assert.rejects(create(false).acquire({}, expected, waitFor), /unverified/)
  owner.webContents.executeJavaScript = readToken
  assert.deepEqual(calls, [])
  const receipt = {}
  await create(false).acquire(receipt, expected, waitFor)
  assert.deepEqual(calls, [['app', true], ['window', 7], ['read'], ['read']])
  assert.equal(receipt.activation.observed.after.appActive, true)
})

test('warm-up and post-arrival frames do not cover a wheel action that never sampled an interval', async () => {
  for (const mode of ['no frames', 'only the last frame', 'untrusted', 'wrong row', 'slow response']) {
    const h = responseHarness()
    const receipt = { tail: { top: 5100 } }
    const steps = [{ top: 2000, first: 'middle' }, { top: 0, first: 'oldest' }]
    await measureHistoryScroll({
      receipt, monitor: h.monitor, terminal: 'terminal',
      wheel(current) {
        if (current === receipt.tail) { h.frame(8); h.frame(8) }
        h.wheel(mode === 'wrong row' ? 30 : steps[0].top, mode !== 'untrusted')
        if (mode === 'slow response' || mode === 'wrong row' || mode === 'untrusted') h.frame(16)
        if (current === receipt.tail) h.wait(900)
        else if (mode === 'only the last frame') { h.frame(10); h.frame(10) }
      },
      waitFor: (_, observe) => observe(),
      read: () => steps.shift(), status: () => ({ latest_output_bytes: 1 }), advance: () => ({ latest_output_bytes: 2 }),
    })
    const { renderer } = receipt
    assert.ok(renderer.frames > 0 && renderer.maxFrameGapMs >= 900)
    const check = () => verifyForegroundCoverage({ runs: Array(3).fill({ renderer: { gaps: [] } }), activeReading: receipt })
    if (mode === 'slow response') {
      check()
      assert.equal(renderer.scroll.oldest.sinceWheelMs, 932)
      receipt.oldest.first = 'different'
      assert.throws(check, /same original first line/)
    } else {
      assert.throws(check, /no-wheel-interval|missing-oldest-frame/)
      if (mode === 'no frames') assert.equal(renderer.tailGapMs, 900)
    }
  }
})

test('a second failure stopping the frame sample cannot replace the original wheel failure', async () => {
  const receipt = { tail: { top: 3 } }
  await assert.rejects(measureHistoryScroll({
    receipt, monitor: { start() {}, stop() { throw new Error('stop failed') } },
    wheel() { throw new Error('wheel failed') },
  }), /wheel failed/)
  assert.match(receipt.stopError, /stop failed/)
})

test('navigation timeout retains its route and frame sample before disposing the observer', async () => {
  for (const stopFails of [false, true]) {
    const receipt = {}, events = []
    const context = { AbortController, window: { addEventListener() {} }, document: { querySelectorAll: () => [] } }
    const renderer = {
      evaluate(code) {
        const result = runInNewContext(code, context)
        context.chatNavigation = { dispose() { events.push('dispose') } }
        return structuredClone(result)
      },
    }
    await assert.rejects(measureConversationNavigation({
      receipt, renderer, click() {}, waitFor() { throw new Error('navigation timeout') },
      opened: { runId: chatRun.id }, readRun: () => ({ ...chatRun, state: { type: 'running' } }),
      monitor: { start() { events.push('start') }, stop() {
        events.push('stop')
        if (stopFails) throw new Error('stop unavailable')
        return { frames: 0 }
      } },
    }), /navigation timeout/)
    assert.deepEqual(events, ['start', 'stop', 'dispose'])
    if (stopFails) assert.match(receipt.space.stopError, /stop unavailable/)
    else assert.equal(receipt.space.renderer.frames, 0)
  }
})

test('a simulated diagnostic cannot sign a native foreground verdict', () => {
  for (const completed of [true, false]) {
    assert.deepEqual(responseVerdict(false, completed), { diagnosticPassed: completed, foregroundPassed: null })
    assert.deepEqual(responseVerdict(true, completed), { diagnosticPassed: null, foregroundPassed: completed })
  }
})
