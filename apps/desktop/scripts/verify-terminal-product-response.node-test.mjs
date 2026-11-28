import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stopTerminalProbe } from './fixtures/terminal-product-response/cleanup.mjs'
import { startChatFixture } from './fixtures/terminal-product-response/chat.mjs'
import { contendWithProviderReads } from './fixtures/terminal-product-response/history.mjs'
import { runTerminalKeyBurst, verifyKeyboardLoad } from './fixtures/terminal-product-response/keyboard-load.mjs'

const background = { id: 'background', pid: 123 }
const chatRun = { id: 'chat', pid: 456 }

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
