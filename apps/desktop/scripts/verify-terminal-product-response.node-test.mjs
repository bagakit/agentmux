import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { createRequire } from 'node:module'
import { nativeProbe, rendererProbe, hiddenReplyLine, hiddenReplyRecord, verifyHiddenWork, verifyRevealedWork } from './fixtures/terminal-product-response/protocol.mjs'
import './fixtures/terminal-product-response/key-events.node-test.mjs'
import './fixtures/terminal-product-response/window-server.node-test.mjs'
import './fixtures/terminal-product-response/input-trace.node-test.mjs'
import { markerBits, markerRecord } from './fixtures/terminal-product-response/marker.mjs'
import { correlateKeyFrames, correlatePtyEcho, measureResponse, responseVerdict, responseWindow, verifyForegroundCoverage } from './fixtures/terminal-product-response/response-window.mjs'
import { installFrameProbe, installWindowProbe, installTerminalProbe, installHiddenProtocolProbe } from './fixtures/terminal-product-response/observers.mjs'
import { measureHistoryScroll } from './fixtures/terminal-product-response/active-reading.mjs'
import { stopTerminalProbe } from './fixtures/terminal-product-response/cleanup.mjs'
import { startChatFixture } from './fixtures/terminal-product-response/chat.mjs'
import { measureConversationNavigation, navigationSample, readReplySources, verifyRevisits, watchConversation } from './fixtures/terminal-product-response/chat-navigation.mjs'
import { attachPaneReadings, privatePaneAuthority } from './fixtures/terminal-product-response/chat-reading.mjs'
import { contendWithProviderReads } from './fixtures/terminal-product-response/history.mjs'
import { runTerminalKeyBurst, verifyKeyboardLoad } from './fixtures/terminal-product-response/keyboard-load.mjs'
import { joinScreenFrames, markerArea, verifyScreenBudget } from './fixtures/terminal-product-response/window-server.mjs'

test('restricts the WindowServer source to marker cells in the original zoomed window', () => {
  const target = { pid: 7, window: 80, display: 5, bounds: { x: -1500, y: 10, width: 1200, height: 900 }, zoom: 1.5 }
  const box = { cols: 90, x: 30, y: 20, width: 720, height: 500, viewportWidth: 800, viewportHeight: 600 }
  assert.deepEqual(markerArea(target, box), { pid: 7, window: 80, display: 5, x: -1455, y: 40, width: 264, height: 750 })
  for (const changed of [{ cols: 21 }, { x: 710 }, { viewportWidth: 900 }, { y: -1 }]) {
    assert.throws(() => markerArea(target, { ...box, ...changed }), /geometry/)
  }
  assert.throws(() => markerArea({ ...target, window: 0 }, box), /geometry/)
})

test('joins each original display timestamp across clock brackets without substituting a capture callback', () => {
  const clocks = [{ before: 1, native: 1000, after: 3 }, { before: 202, native: 1200, after: 203 }]
  const samples = [...'aBCd'].map((key, i) => ({ key, dispatchAtMainMs: 20 + i * 40, matchingFrameCallbackMs: 500 }))
  const code = key => parseInt(markerBits(key.charCodeAt(0)).join(''), 2)
  const frames = { frames: 20, seen: { [code('a')]: { display: 1040, previous: 1030 }, [code('B')]: { display: 1045 }, [code('d')]: { display: 1320 } } }
  const runs = [{ samples }]
  const result = joinScreenFrames(runs, frames, clocks)
  assert.deepEqual(result.offsetMs, [-998, -997])
  assert.equal(result.matched, 1)
  assert.deepEqual(samples.map(s => s.windowServerFrameGapMs), [10, null, null, null])
  assert.equal(result.requested, 4)
  assert.deepEqual(samples.map(s => s.windowServerMsBound), [[22, 23], null, null, null])
  assert.throws(() => joinScreenFrames(runs, frames, [clocks[0], { ...clocks[1], native: 1210 }]), /clock/)
  assert.throws(() => joinScreenFrames(runs, { ...frames, frames: 0 }, clocks), /No WindowServer/)
  assert.throws(() => joinScreenFrames([...runs, ...runs], frames, clocks), /one key/)
})

test('budgets every screen workload on complete ordered markers, including a single slow tail', () => {
  const bursts = ['abcdefghijklmnopqrst', 'ABCDEFGHIJKLMNOPQRST', '0123456789uvwxyzUVWX']
  const runs = bursts.map((keys, i) => ({ label: 'case-' + i, samples: [...keys].map(key => ({
    key, windowServerMsBound: [18, 25], matchingFrameCallbackMs: 500
  })) }))
  const check = () => verifyScreenBudget(runs, bursts)
  const history = runs[2].samples
  history[0].windowServerMsBound[1] = 50
  history[1].windowServerMsBound[1] = 100
  check()
  history[1].windowServerMsBound[1] = 100.01
  assert.throws(check, /case-2 WindowServer p99/)
  history[1].windowServerMsBound[1] = 50.01
  history[0].windowServerMsBound[1] = 50.01
  history[0].windowServerFrameGapMs = 8
  history[1].windowServerFrameGapMs = 83
  assert.throws(check, /case-2 WindowServer p95 .* for 0, 1[.] No confirmed frame between dispatch and match for 1$/)
  history[1].windowServerFrameGapMs = 8
  assert.throws(check, /case-2 WindowServer p95 .* for 0, 1$/)
  history[0].windowServerMsBound[1] = 25
  for (const invalid of [null, [0, NaN], [null, 1], [2, 1], [-1, 8]]) {
    history[9].windowServerMsBound = invalid
    assert.throws(check, /display time for 9/)
  }
  history.splice(9, 1)
  assert.throws(check, /keyboard workload/)
  history.push(history[0])
  assert.throws(check, /keyboard workload/)
  runs.pop()
  assert.throws(check, /Missing screen workload/)
})

const background = { id: 'background', pid: 123 }
const chatRun = { id: 'chat', pid: 456 }

for (const split of [false, true]) test(`separates hidden xterm writes, native query receipts, Renderer replies and draws (split ${split})`, async t => {
  const { Terminal } = createRequire(import.meta.url)('@xterm/xterm')
  const terminal = new Terminal({ allowProposedApi: true, vtExtensions: { kittyKeyboard: 'state-only' } })
  t.after(() => terminal.dispose())
  // The Node parser has no DOM selection service. The product probe
  // verifies real selection and viewport retention on the opened xterm.
  terminal.select = () => {}
  const original = terminal.write
  const probe = runInNewContext(`(${installHiddenProtocolProbe})(terminal, replies)`, {
    terminal, replies: [nativeProbe.reply, rendererProbe.reply], TextEncoder
  })
  const write = bytes => new Promise(resolve => terminal.write(Buffer.from(bytes), resolve))
  try {
    const start = probe.read()
    let outputBytes = 0
    for (const query of [rendererProbe, nativeProbe]) {
      const before = probe.read()
      // Native projection cancels the last query byte. DECRQSS is answered
      // by xterm and can cross physical parser calls.
      const projected = query.owner === 'native' ? '\x1b[5\x18' : query.query
      const record = hiddenReplyRecord(query.reply)
      if (split) {
        await write(projected.slice(0, -1))
        await write(projected.slice(-1))
        assert.equal(probe.read(hiddenReplyLine(query.reply)).received, false)
        await write(record)
      } else await write(projected + record)
      const after = probe.read(hiddenReplyLine(query.reply))
      assert.equal(after.received, true)
      outputBytes += query.query.length + record.length
      const trigger = { start_byte: 16, end_byte: 17 }
      const output = { startByte: 48, endByte: 48 + query.query.length + record.length }
      const replied = { ...background, applied_input_bytes: 17 + query.reply.length }
      const receipt = { query_end_byte: 52, outcome: { state: 'applied', applied_range: { start_byte: 17, end_byte: 21 } } }
      const observation = { run_id: background.id, process_id: background.pid, covers_after_output_byte: 48,
        through_output_byte: output.endByte, applied_input_bytes: replied.applied_input_bytes, replies: query.owner === 'native' ? [receipt] : [] }
      const check = (work = {}, ledger = {}) => verifyHiddenWork({ ...query }, before, { ...after, ...work }, { ...observation, ...ledger }, output, trigger, replied)
      // The fixture controls its own calls. The acceptance rule permits any
      // nonempty segmentation and any positive number of parse callbacks.
      assert.equal(check().xtermWrites, split ? 3 : 1)
      assert.equal(check({ parsed: before.parsed + 1 }).parsed, 1)
      assert.throws(() => check({}, { run_id: 'different' }), /strictly equal/)
      assert.throws(() => check({}, { process_id: background.pid + 1 }), /strictly equal/)
      assert.throws(() => check({}, { through_output_byte: output.endByte - 1 }), /strictly equal/)
      assert.throws(() => check({ bytes: after.bytes + 1 }), /one projection/)
      assert.throws(() => check({ bytes: after.bytes + projected.length + record.length }), /one projection/)
      if (query.owner === 'native') {
        const deferred = check(before)
        assert.deepEqual([deferred.xtermWrites, deferred.xtermBytes, deferred.parsed], [0, 0, 0])
        assert.equal(check({ bytes: before.bytes + projected.length }).xtermBytes, projected.length)
      } else {
        assert.throws(() => check(before), /parser must run/)
        assert.throws(() => check({ writes: before.writes }), /parser must run/)
        assert.throws(() => check({ parsed: before.parsed }), /parser must run/)
        assert.throws(() => check({ bytes: after.bytes - 1 }), /one projection/)
      }
      assert.throws(() => check({ drawn: after.drawn + 1 }), /must not draw/)
      assert.throws(() => check({ replies: before.replies + (query.owner === 'native' ? 1 : 0) }), /Renderer-owned/)
      assert.throws(() => check({}, { covers_after_output_byte: 49 }), /ledger must cover/)
      assert.throws(() => check({}, { replies: query.owner === 'native' ? [] : [receipt] }), /Native ownership/)
      if (query.owner === 'native') {
        assert.throws(() => check({}, { replies: [receipt, receipt] }), /Native ownership/)
        assert.throws(() => check({}, { replies: [{ ...receipt, query_end_byte: 53 }] }), /Native ownership/)
        assert.throws(() => check({}, { replies: [{ ...receipt, outcome: { state: 'applied',
          applied_range: { start_byte: 16, end_byte: 20 } } }] }), /Native ownership/)
        assert.throws(() => check({}, { replies: [{ ...receipt, outcome: { state: 'pending' } }] }), /Native ownership/)
      }
    }
    assert.equal(verifyRevealedWork(start, probe.read(), outputBytes), outputBytes)
    await write('\x1b[5\x18')
    assert.equal(probe.read().replies, 1)
    assert.throws(() => verifyRevealedWork(start, probe.read(), outputBytes), /duplicate/)
  } finally {
    probe.dispose()
    assert.equal(terminal.write, original)
    assert.equal(Object.hasOwn(terminal, 'write'), false)
  }
})

test('times a parsed key only when xterm renders its row in the current reading viewport', () => {
  let data, parse, draw, now = 10
  // The marker ends in CRLF. Its text is on line 12, one above the cursor.
  const active = { baseY: 10, cursorY: 3, viewportY: 8,
    getLine: line => ({ translateToString: () => line === 12 ? '  KEY_a' : 'history' }) }
  const terminal = { buffer: { active },
    textarea: { ownerDocument: new EventTarget() },
    onKey() { return { dispose() {} } },
    onData(callback) { data = callback; return { dispose() { data = undefined } } },
    onWriteParsed(callback) { parse = callback; return { dispose() {} } },
    onRender(callback) { draw = callback; return { dispose() {} } }
  }
  const probe = runInNewContext(`(${installTerminalProbe})(terminal)`, { terminal, performance: { now: () => now } })
  const timing = () => probe.read('a')[0]
  probe.begin('a')
  now = 4; data('ab')
  now = 5; data('a')
  now = 8; data('a')
  assert.equal(timing().dataAtRendererMs, 5)
  now = 10
  parse()
  assert.equal(timing().parsedAtRendererMs, 10)
  now = 12
  draw({ start: 0, end: 3 })
  assert.equal(timing().renderedAtRendererMs, null, 'history repaint excludes the offscreen marker')
  active.viewportY = 9
  draw({ start: 0, end: 2 })
  assert.equal(timing().renderedAtRendererMs, null, 'partial repaint ends above the marker')
  now = 15
  draw({ start: 3, end: 3 })
  assert.equal(timing().renderedAtRendererMs, 15, 'last visible row while still reading above the bottom')
  active.viewportY = active.baseY
  now = 20
  draw({ start: 2, end: 2 })
  assert.equal(timing().renderedAtRendererMs, 15, 'retain the first matching render')
  probe.dispose()
  assert.equal(data, undefined)
})

test('collects child timings outside the PTY byte stream and stops before the hidden queries', async t => {
  const root = await mkdtemp(join(tmpdir(), 'amux-echo-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'timings.json')
  const child = spawn(process.execPath, [join(import.meta.dirname, 'fixtures/terminal-product-response/pty.mjs'), 'foreground', path],
    { timeout: 10000 })
  const stdout = [], stderr = []
  child.stdout.on('data', bytes => stdout.push(bytes))
  child.stderr.on('data', bytes => stderr.push(bytes))
  child.stdin.end('aB\x01\x02%' + String.fromCharCode(nativeProbe.trigger) + nativeProbe.reply)
  const [status] = await once(child, 'close')
  assert.equal(status, 0, Buffer.concat(stderr).toString())
  const output = Buffer.concat(stdout).toString()
  assert.ok(output.includes('PROBE_239\r\n' + markerRecord(97) + markerRecord(66) + 'READING_0\r\n'))
  assert.ok(output.endsWith('READING_DONE\r\n' + markerRecord(37) + nativeProbe.query + hiddenReplyRecord(nativeProbe.reply)))
  const { pid, timings } = JSON.parse(await readFile(path, 'utf8'))
  assert.equal(pid, child.pid)
  assert.deepEqual(timings.map(row => row.byte), [97, 66])
  assert.ok(timings.every(row => row.received <= row.writing && row.writing <= row.returned))
})

test('bounds child clock offset across a burst, separating 88 ms stalls before and after the write', () => {
  const identity = { runId: 'run', pid: 3 }
  const timings = [[10, 11], [104, 106], [151, 152], [171, 172]].map(([received, writing], i) =>
    ({ byte: 97 + i, received, writing, returned: writing + 1 }))
  const samples = [[1008, 4], [1020, 88], [1150, 2], [1170, 88]].map(([dispatchAtMainMs, rawMs], i) =>
    ({ key: 'abcd'[i], dispatchAtMainMs, rawMs }))
  samples[1].dataAtRendererMs = 22
  const run = { ...identity, samples }
  const clock = { lower: 999, upper: 1001, origin: 0 }
  correlateKeyFrames(run, clock, clock, {})
  correlatePtyEcho([run], identity, { pid: 3, timings })
  assert.deepEqual(run.ptyClock, { lower: 999, upper: 1000 })
  const [, before, , after] = samples
  assert.deepEqual(before.dataMsBound, [1, 3])
  assert.deepEqual(before.ptyReceiveMsBound, [83, 84])
  assert.deepEqual(before.dataToPtyMsBound, [80, 83])
  assert.deepEqual([before.ptyPrepareMs, before.ptyWriteCallMs], [2, 1])
  assert.deepEqual(before.ptyWriteToSdkMsBound, [2, 3])
  assert.equal(after.dataToPtyMsBound, undefined)
  assert.deepEqual(after.ptyWriteToSdkMsBound, [86, 87])
  const check = (data, pid = 3) => correlatePtyEcho([run], identity, { pid, timings: data })
  assert.throws(() => check(timings, 4), /original PTY process/)
  assert.throws(() => check(timings.toReversed()), /marker order/)
  assert.throws(() => check([{ ...timings[0], writing: 9 }, ...timings.slice(1)]), /unordered/)
  assert.throws(() => check([{ ...timings[0], received: 5 }, ...timings.slice(1)]), /common PTY clock/)
})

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

test('the Renderer associates retained text and trusted editor clicks with the original row and Region', () => {
  for (const previous of [native, captured]) {
    let frame, now = 100, visible = false
    const clicks = []
    const box = { x: 0, y: 0, width: 8, height: 8 }
    const row = { checkVisibility: () => visible, contains: () => true, getBoundingClientRect: () => box,
      textContent: 'Background conversation record 2.', dataset: { messageSourceKey: JSON.stringify(previous) },
      closest: selector => selector === '.log-turn[data-message-source-key]' ? row : null }
    const context = { AbortController, performance: { now: () => now }, NodeFilter: { SHOW_TEXT: 4 },
      window: { addEventListener(type, handler) { if (type === 'click') clicks.push(handler) } },
      Range: class { setStart() {} setEnd() {} getClientRects() { return [box] } },
      requestAnimationFrame(callback) { frame = callback }, cancelAnimationFrame() {},
      document: { querySelectorAll: () => [row], elementFromPoint: () => row,
        createTreeWalker() {
          const nodes = [{ parentElement: row, data: row.textContent }]
          return { nextNode: () => nodes.shift() }
        } },
    }
    const observer = runInNewContext(`(${watchConversation})('entry', '#region', 'a', ['a'])`, context)
    const click = (selector, isTrusted = true) => clicks.forEach(handler => handler({ timeStamp: now,
      isTrusted, target: { closest: actual => actual === selector } }))
    click('entry')
    visible = true
    row.dataset.messageSourceKey = JSON.stringify(native)
    now = 123
    frame()
    assert.equal(observer.timing().bodyAlreadyMounted, previous === native)
    assert.equal(observer.timing().bodyAt, 123)
    now = 135
    observer.text()
    const selector = '#region .tiptap[contenteditable="true"]'
    click(selector, false)
    click('#elsewhere .tiptap[contenteditable="true"]')
    assert.equal(observer.timing().editorClickAt, undefined)
    now = 140
    click(selector)
    assert.equal(observer.timing().draftCheckAt, 135)
    assert.equal(observer.timing().editorClickAt, 140)
    observer.dispose()
  }
})

test('a delayed scripted editor click does not inflate trusted key latency', () => {
  const sample = { ...navigation, draftCheckAt: 155, editorClickAt: 601, keyAt: 615, inputAt: 620, draftAt: 625 }
  const result = navigationSample(sample, 'original')
  assert.deepEqual(result.editorDispatch, { editableToDraftCheckMs: 40, draftCheckToEditorClickMs: 446, editorClickToKeyMs: 14 })
  assert.equal(result.editableToKeyMs, 500)
  assert.equal(result.keyToDraftFrameMs, 10)
  for (const editorClickAt of [undefined, 120, 620]) {
    assert.equal(navigationSample({ ...sample, editorClickAt }, 'original').editorDispatch, null)
  }
})

test('the original pane can commit after a late page or show retained content before any new commit', async () => {
  const opened = { hostId: 'local', sessionId: 'original', runId: 'run', regionId: 'region' }
  const document = { windowId: 'main', documentGeneration: 'doc', target: null }
  const scope = { hostId: 'local', agentSessionId: 'original', runId: 'run', consumerId: 'one',
    owner: 'renderer', consumerKind: 'conversation-pane' }
  const frame = { windowId: 'reading', windowRevision: 4 }
  const attempt = { attemptId: '2', operation: 'changes' }
  const reading = { logId: 'log', scope, trigger: 'release', coverage: { overwritten: 0, rejected: 0 }, events: [
    { phase: 'read-started', ...attempt, monoMs: 115, sequence: 1 },
    { phase: 'read-page', attemptId: '1', monoMs: 125, sequence: 2 },
    { phase: 'read-page', ...attempt, monoMs: 580, sequence: 3 },
    { phase: 'assembly-complete', ...attempt, ...frame, monoMs: 590, sequence: 4 },
    { phase: 'admission-accepted', ...attempt, ...frame, monoMs: 595, sequence: 5 },
    { phase: 'dom-committed', regionId: 'region', document, ...frame, monoMs: 600, sequence: 6, itemCount: 1 },
  ] }
  const producer = { kind: 'renderer', windowId: '3' }
  const ref = { logId: 'log', authority: { kind: 'client-incident-archive', id: 'archive' } }
  const authority = async () => ref.authority
  const coverage = { startup: 'ready', pendingWrites: 0, dropped: 0, invalid: 0, writeFailures: 0 }
  const calls = []
  const control = { async call(method, input) {
    calls.push([method, input])
    if (method === 'app.window.ls') return { windows: [document] }
    const data = input.target.recent ? { kind: 'client-incident-page', coverage, items: [
      { recordRef: ref, attemptId: 'one' }, { recordRef: { ...ref, logId: 'old' }, attemptId: 'one' },
    ] } : { kind: 'client-incident', authority: ref.authority, logId: 'log', producer, report: { reading } }
    return { reads: [{ data, completeness: 'complete', authorityStatus: 'verified', readAuthority: ref.authority }] }
  } }
  function visit(clickAt, bodyMs, bodyAlreadyMounted) {
    const result = navigationSample({ ...navigation, clickAt, clickHandledAt: clickAt, editableAt: clickAt + 5,
      keyAt: clickAt + 10, inputAt: clickAt + 12, draftAt: clickAt + 16, preview: undefined, previewAt: undefined,
      body: native, bodyAt: clickAt + bodyMs, bodyAlreadyMounted }, 'original')
    result.renderer = { focus: { windowId: 3 } }
    return { clickAt, result }
  }
  const first = visit(100, 550, false), parked = visit(700, 24, true)
  assert.deepEqual(await attachPaneReadings(control, opened, [first, parked], authority),
    { available: true, truncated: false, requested: 1, received: 1, matched: 1, archiveId: ref.authority.id, coverage })
  assert.deepEqual(calls.map(([method]) => method), ['app.window.ls', 'system.diagnostics.inspect', 'system.diagnostics.inspect'])
  assert.deepEqual(calls[1][1].target.authority, ref.authority)
  assert.deepEqual(calls[1][1].target.recent, { agentSessionId: 'original', runId: 'run', kind: 'conversation-reading-progress', limit: 16 })
  assert.deepEqual(calls[2][1], { target: { ...ref, hostId: 'local', domain: 'client.incident' }, includeRaw: false, includeRelated: false })
  assert.deepEqual(first.result.paneReading, {
    logId: 'log', consumerId: 'one', windowId: 'reading', revision: 4, itemCount: 1, through: 'body',
    operation: 'changes', attemptId: '2', clickToReadStartMs: 15, clickToFirstPageMs: 480,
    clickToAssemblyMs: 490, clickToAdmissionMs: 495, clickToCommitMs: 500, commitToVisibleMs: 50,
    overwritten: 0, rejected: 0,
    timeline: [
      { atMs: 15, phase: 'read-started', ...attempt },
      { atMs: 25, phase: 'read-page', attemptId: '1' },
      { atMs: 480, phase: 'read-page', attemptId: '2' },
      { atMs: 490, phase: 'assembly-complete', attemptId: '2', revision: 4 },
      { atMs: 495, phase: 'admission-accepted', attemptId: '2', revision: 4 },
      { atMs: 500, phase: 'dom-committed', revision: 4, itemCount: 1 },
    ],
  })
  assert.equal(parked.result.bodyAlreadyMounted, true)
  assert.equal(parked.result.paneReading, null)
  assert.equal(parked.result.bodyMs, 24)
  const commit = reading.events.at(-1)
  for (const [object, key, value] of [[commit, 'regionId', 'other'], [commit, 'document', { ...document, documentGeneration: 'old' }],
    [scope, 'runId', 'other'], [scope, 'agentSessionId', 'other'], [scope, 'consumerKind', 'focus-preview'],
    [producer, 'windowId', '4'], [commit, 'monoMs', 660]]) {
    const original = object[key]
    object[key] = value
    assert.equal((await attachPaneReadings(control, opened, [first], authority)).matched, 0, key)
    assert.equal(first.result.paneReading, null)
    object[key] = original
  }
  reading.events.shift()
  reading.coverage.overwritten++
  await attachPaneReadings(control, opened, [first], authority)
  assert.equal(first.result.paneReading.overwritten, 1)
  assert.equal(first.result.paneReading.clickToReadStartMs, null)
  assert.equal(first.result.paneReading.clickToFirstPageMs, 480)
  assert.deepEqual(first.result.paneReading.timeline[0], { atMs: 25, phase: 'read-page', attemptId: '1' })
  commit.windowRevision++
  await attachPaneReadings(control, opened, [first], authority)
  assert.equal(first.result.paneReading.clickToFirstPageMs, null)
  assert.equal((await attachPaneReadings({ call() { throw Error('unavailable') } }, opened, [first], authority)).available, false)
  assert.equal(first.result.paneReading, null)
  assert.equal(first.result.bodyMs, 550)
})

test('routes an isolated desktop publication to its own archive and never substitutes mobile evidence', async t => {
  const { ClientIncidentArchive } = await import('@agentmux/host/client-incident-archive')
  const { AgentMuxRpcService } = await import('@agentmux/core')
  const { createReadingDiagnosticRecorder } = await import('@agentmux/core/reading-diagnostic-recorder')
  const { readingClientIncident } = await import('../src/renderer/src/lib/reading-client-incident.ts')
  const profile = await realpath(await mkdtemp(join(tmpdir(), 'pane-reader-')))
  t.after(() => rm(profile, { recursive: true, force: true }))
  const archive = new ClientIncidentArchive(join(profile, 'client-incidents'))
  const opened = { hostId: 'local', sessionId: 'original', runId: 'run', regionId: 'region' }
  const document = { windowId: 'main', documentGeneration: 'doc' }
  const producer = { kind: 'renderer', appInstanceId: archive.appInstanceId, producerInstanceId: 'renderer',
    windowId: '3', documentGeneration: '1', buildId: null }
  let clock = 99
  const recorder = createReadingDiagnosticRecorder({ hostId: 'local', agentSessionId: 'original', runId: 'run',
    sourceHostId: null, owner: 'renderer', ownerInstanceId: 'owner', producerBuildId: null,
    consumerId: 'reader', consumerKind: 'conversation-pane' }, {
    now: () => clock, publish: record => archive.enqueue(readingClientIncident(record, 0), producer)
  })
  const record = (time, event) => { clock = time; recorder.record(event) }
  const first = { attemptId: '1', operation: 'latest' }, next = { attemptId: '2', operation: 'changes' }
  const frame = { windowId: 'pane', windowRevision: 1, itemCount: 1 }
  const commit = { phase: 'dom-committed', regionId: 'region', document, ...frame }
  record(99, { phase: 'consumer-visible' })
  record(100, { phase: 'consumer-started' })
  record(101, { phase: 'read-started', ...first, windowId: 'previous', windowRevision: 3,
    sourceKind: 'native', nativeSource: { providerId: 'provider', nativeSessionId: 'private' } })
  record(102, { phase: 'read-page', ...first, itemCount: 1 })
  record(103, { phase: 'watch-opening', attemptId: '1', watchId: '1', ...frame })
  record(104, { phase: 'admission-accepted', ...first, ...frame })
  record(105, commit)
  record(105, { ...commit, document: { ...document, documentGeneration: 'previous' } })
  record(106, { phase: 'watch-opened', attemptId: '1', watchId: '1', ...frame })
  record(106, { phase: 'read-deferred', operation: 'changes', reason: 'in-flight' })
  record(107, { phase: 'read-ended', ...first })
  record(108, { phase: 'read-started', ...next, ...frame })
  record(109, { phase: 'admission-accepted', ...next, ...frame, windowRevision: 2 })
  record(110, { ...commit, windowRevision: 2 })
  record(110, { phase: 'read-ended', ...next })
  recorder.flush('release')
  await archive.flush()
  let forwarded = 0
  const service = new AgentMuxRpcService({ clientIncidents: () => archive, coreClients: () => [],
    callOriginalCore() { forwarded++; throw new Error('Unqualified read forwarded to mobile domain') } })
  t.after(() => service.dispose())
  const control = { call: (method, params) => method === 'app.window.ls'
    ? { windows: [{ ...document, target: null }] } : service.call(method, params) }
  const visit = { clickAt: 100, result: { bodyMs: 30, renderer: { focus: { windowId: 3 } } } }
  const summary = await attachPaneReadings(control, opened, [visit], () => privatePaneAuthority(profile))
  assert.equal(forwarded, 0)
  assert.equal(summary.matched, 1, JSON.stringify(summary))
  assert.equal(visit.result.paneReading.clickToCommitMs, 10)
  assert.equal(visit.result.paneReading.rejected, 0)
  assert.equal(visit.result.paneReading.clickToReadStartMs, 8)
  assert.equal(visit.result.paneReading.clickToFirstPageMs, null)
  assert.deepEqual(visit.result.paneReading.timeline, [
    { atMs: 0, phase: 'consumer-started' },
    { atMs: 1, phase: 'read-started', ...first, otherWindow: true, revision: 3 },
    { atMs: 2, phase: 'read-page', attemptId: '1', itemCount: 1 },
    { atMs: 3, phase: 'watch-opening', attemptId: '1', watchId: '1', revision: 1 },
    { atMs: 4, phase: 'admission-accepted', attemptId: '1', revision: 1 },
    { atMs: 5, phase: 'dom-committed', revision: 1, itemCount: 1 },
    { atMs: 6, phase: 'watch-opened', attemptId: '1', watchId: '1', revision: 1 },
    { atMs: 6, phase: 'read-deferred', operation: 'changes', reason: 'in-flight' },
    { atMs: 7, phase: 'read-ended', attemptId: '1' },
    { atMs: 8, phase: 'read-started', ...next, revision: 1 },
    { atMs: 9, phase: 'admission-accepted', attemptId: '2', revision: 2 },
    { atMs: 10, phase: 'dom-committed', revision: 2, itemCount: 1 },
  ])
  const missing = await attachPaneReadings(control, opened, [visit], () => privatePaneAuthority(join(profile, 'absent')))
  assert.equal(missing.missing, 'archive-authority')
  assert.equal(visit.result.paneReading, null)
  assert.equal(forwarded, 0)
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
      const visits = await run
      assert.deepEqual(visits.map(item => item.result), [receipt.space, receipt.focus, receipt.revisit.focus, receipt.revisit.space])
      for (const { result } of visits) {
        assert.deepEqual(Object.keys(result.probeCommandMs), ['entryClick', 'waitEditable', 'draftCheck', 'editorClick', 'keyDown', 'keyUp'])
        assert.ok(Object.values(result.probeCommandMs).every(value => value >= 0))
      }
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
    performance: { now: () => now, timeOrigin: 1000 }, PerformanceObserver: { supportedEntryTypes: [] },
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

test('the original capture callback separates prior scans, bitmap copies, Main turn and matching receipt', async () => {
  let now = 100, callback, turn
  const echo = Promise.withResolvers(), received = Promise.withResolvers()
  class CtxmuxClient {
    status() { return { latest_output_bytes: 0 } }
    attach() { return { snapshot: { replay: { truncated: false, chunks: [] } },
      async *events() { yield await echo.promise; received.resolve() }, close() {} } }
  }
  const webContents = { getURL: () => 'file:///out/renderer/index.html',
    beginFrameSubscription(_, read) { callback = read }, endFrameSubscription() {},
    sendInputEvent({ keyCode }) {
      assert.equal(keyCode, 'a')
      echo.resolve({ type: 'output', chunk: { start_byte: 0, end_byte: 1, data: Buffer.from(keyCode) } })
    } }
  const windows = [{ webContents }]
  const electron = { BrowserWindow: { getAllWindows: () => windows } }
  const context = {
    process: { getBuiltinModule: () => ({ createRequire: () => id => id === 'electron' ? electron : { CtxmuxClient } }) },
    Buffer, performance: { now: () => now }, setTimeout, clearTimeout, setImmediate(fn) { turn = fn }, clearImmediate() {},
  }
  const probe = runInNewContext(`(${installWindowProbe})('test')`, context)
  const attach = () => runInNewContext(`probe.attachFrames(${installFrameProbe}, { sdkPath: 'sdk' })`, { ...context, probe })
  const original = windows[0]
  windows[0] = { webContents }
  await assert.rejects(attach(), /frame owner changed/)
  windows[0] = original
  assert.equal(callback, undefined)
  await attach()
  const pending = probe.frames.type({ key: 'a', expected: 'a', bits: [1],
    box: { x: 0, y: 0, width: 4, height: 4, cols: 4, viewportWidth: 4, viewportHeight: 4 } })
  now = 102; turn()
  await received.promise
  const bitmap = (at, fill, cost) => {
    now = at
    callback({ isEmpty: () => false, getSize() { now++; return { width: 4, height: 4 } },
      toBitmap() { now += cost; return Buffer.alloc(64, fill) } })
  }
  bitmap(104, 0, 3); bitmap(112, 0, 2); bitmap(180, 255, 7)
  const sample = structuredClone(await pending)
  assert.deepEqual([sample.rawMs, sample.framesObserved, sample.matchingFrameCallbackMs, sample.mainTurnMs], [2, 3, 80, 2])
  assert.deepEqual(sample.capture, { firstCallbackMs: 4, matchingGapMs: 68, maxGapMs: 68,
    bitmapMs: 12, priorChecksMs: 7, matchingCheckMs: 8 })
  probe.dispose()
})

test('joins only the same key draw and callback, allowing ambiguous clocks, missing pixels and dropped frames', async () => {
  const h = responseHarness(), keyFrames = {}, receipt = {}
  await measureResponse(h.monitor, receipt, async () => {
    for (const ms of [5, 10, 15, 35, 5, 5, 10]) h.frame(ms)
  }, { keyFrames })
  assert.equal(receipt.renderer.keyFrames, undefined)
  const clock = { origin: 1000, lower: 9, upper: 11 }
  const sample = { dispatchAtMainMs: 110, renderedAtRendererMs: 115, matchingFrameCallbackMs: 70 }
  const second = { dispatchAtMainMs: 181, renderedAtRendererMs: 174, matchingFrameCallbackMs: 18 }
  const measurement = { samples: [{ ...sample }, second, { ...sample, matchingFrameCallbackMs: null }] }
  correlateKeyFrames(measurement, clock, clock, keyFrames)
  const [first, next, missing] = measurement.samples
  assert.deepEqual(first.renderToFrameCallbackMsBound, [54, 56])
  assert.deepEqual(first.rendererFramesBeforeMatchBound, [2, 4])
  assert.equal(first.maxRendererFrameGapMs, 35)
  assert.deepEqual(next.rendererFramesBeforeMatchBound, [2, 2])
  assert.equal(next.maxRendererFrameGapMs, 10)
  assert.equal(missing.rendererFramesBeforeMatchBound, undefined)
  for (const [end, frames] of [[{ ...clock, origin: 2 }, keyFrames], [{ ...clock, lower: 15, upper: 18 }, keyFrames],
    [clock, { ...keyFrames, origin: 2 }], [clock, { ...keyFrames, overflow: true }], [clock, {}]]) {
    const result = { samples: [{ ...sample }] }
    correlateKeyFrames(result, clock, end, frames)
    assert.notEqual(result.keyFrameCoverage, 'complete')
    assert.equal(result.samples[0].rendererFramesBeforeMatchBound, undefined)
  }
})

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
  const expected = { pid: process.pid, userData: 'isolated', rendererDocument: 'file:///out/renderer/index.html', token: 'original' }
  const renderer = { document: { visibilityState: 'hidden' } }
  const calls = []
  let active = false
  const app = Object.assign(new EventEmitter(), {
    isActive: () => active,
    getPath(name) { assert.equal(name, 'userData'); return expected.userData },
    focus(options) { calls.push(['app', options.steal]) },
  })
  const owner = Object.assign(new EventEmitter(), {
    id: 7, focus() { calls.push(['window', this.id]) }, isFocused: () => true, isVisible: () => true, isMinimized: () => false,
    webContents: Object.assign(new EventEmitter(), {
      id: 8, isFocused: () => true, getURL: () => expected.rendererDocument, executeJavaScript: code => runInNewContext(code, renderer),
    }),
  })
  const electron = { app, BrowserWindow: { getAllWindows: () => [owner], getFocusedWindow: () => owner } }
  let probe
  const create = emulated => {
    probe = runInNewContext(`(${installWindowProbe})('test')`, {
      process: { getBuiltinModule: () => ({ createRequire: () => id => { assert.equal(id, 'electron'); return electron } }) },
    })
    return responseWindow({ evaluate: code => runInNewContext(code, { probe, process }) },
      { evaluate: code => runInNewContext(code, renderer) }, emulated)
  }
  const waitFor = async (_, observe) => {
    assert.equal(await observe(), false)
    active = true
    assert.equal(await observe(), false, 'Native focus alone cannot reveal a hidden Renderer')
    renderer.document.visibilityState = 'visible'
    assert.equal(await observe(), true)
  }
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
  const monitor = create(false)
  await monitor.acquire(receipt, expected, waitFor)
  await assert.rejects(monitor.acquire({}, expected, waitFor), /already requested/)
  assert.deepEqual(calls, [['app', true], ['window', 7]])
  assert.equal(receipt.activation.observed.after.appActive, true)
  assert.equal(receipt.activation.rendererVisible, true)
  runInNewContext('globalThis.privateResponseToken = undefined', renderer)
  await assert.rejects(probe.attachFrames(installFrameProbe, { sdkPath: 'sdk' }), /Renderer changed/)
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

test('navigation timeout retains only observed stages and cannot turn partial progress into a successful visit', async () => {
  for (const missing of ['body', 'draft', 'observer']) {
    const receipt = {}, events = []
    const context = { AbortController, window: { addEventListener() {} }, document: { querySelectorAll: () => [] } }
    const points = { clickAt: 10, editableAt: 20, keyAt: 24, inputAt: 25,
      ...(missing === 'body' ? { draftAt: 32 } : { bodyAt: 41 }) }
    const timing = missing === 'body' ? { ...points, draft: 'private' } : { ...points, body: native }
    const renderer = {
      async evaluate(code) {
        const result = runInNewContext(code, context)
        context.chatNavigation = {
          text: () => '', timing() {
            if (missing === 'observer' && events.includes('stop')) throw new Error('observer unavailable')
            return timing
          },
          dispose() {
            events.push('dispose')
            if (missing === 'observer') throw new Error('cleanup unavailable')
          },
        }
        return structuredClone(result)
      },
      async call() {},
    }
    await assert.rejects(measureConversationNavigation({
      receipt, renderer, click() {}, async waitFor(_, observe) {
        if (!await observe()) throw new Error('navigation timeout')
      },
      opened: { runId: chatRun.id }, readRun: () => ({ ...chatRun, state: { type: 'running' } }),
      monitor: { start() { events.push('start') }, stop() {
        events.push('stop')
        if (missing === 'observer') throw new Error('stop unavailable')
        return { frames: 0 }
      } },
    }), /navigation timeout/)
    assert.deepEqual(events, ['start', 'stop', 'dispose'])
    assert.equal(receipt.space.readableMs, undefined)
    assert.equal(receipt.space.keyToDraftFrameMs, undefined)
    if (missing === 'observer') {
      assert.match(receipt.space.stopError, /stop unavailable/)
      assert.match(receipt.space.observationError, /observer unavailable/)
      assert.match(receipt.space.disposeError, /cleanup unavailable/)
    } else {
      assert.equal(receipt.space.renderer.frames, 0)
      assert.deepEqual(receipt.space.partial, points)
      assert.ok(!JSON.stringify(receipt).includes('private'))
    }
  }
})

test('a simulated diagnostic cannot sign a native foreground verdict', () => {
  for (const completed of [true, false]) {
    assert.deepEqual(responseVerdict(false, completed), { diagnosticPassed: completed, foregroundPassed: null })
    assert.deepEqual(responseVerdict(true, completed), { diagnosticPassed: null, foregroundPassed: completed })
  }
})
