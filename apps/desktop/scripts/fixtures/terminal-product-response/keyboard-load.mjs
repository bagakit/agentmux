import assert from 'node:assert/strict'

function observeOutput(load) {
  const requestedAtMs = performance.now()
  if (load.readers) {
    const readers = load.readers.map(({ requests, items }) => ({ requests, items }))
    return { requestedAtMs, completedAtMs: performance.now(), readers }
  }
  const readRun = async original => {
    const current = await load.readStatus(original.id)
    return { id: current.id, pid: current.pid, state: current.state.type, throughByte: current.latest_output_bytes }
  }
  return Promise.all([readRun(load.background), load.chat && readRun(load.chat.original)]).then(
    ([background, chat]) => ({ requestedAtMs, completedAtMs: performance.now(), background, chat }),
    error => ({ requestedAtMs, completedAtMs: performance.now(), error: String(error) })
  )
}

export async function runTerminalKeyBurst(keys, sendKey, load) {
  const samples = []
  let afterFirstKeyMs, beforeLastKeyMs, start, end
  if (load) {
    assert.ok(keys.length >= 5, 'A contention sample needs interior keys')
    load.chat?.release()
  }
  for (const [index, key] of Array.from(keys).entries()) {
    // The observation ranges must fit between delivered keys. Give the final
    // status two key round trips to finish without putting it in the input path.
    if (load && index === keys.length - 3) end = observeOutput(load)
    if (load && index === keys.length - 1) beforeLastKeyMs = performance.now()
    samples.push(await sendKey(key))
    if (load && index === 0) {
      afterFirstKeyMs = performance.now()
      start = observeOutput(load)
    }
  }
  if (!load) return { samples }
  const [initial, final] = await Promise.all([start, end])
  return { samples, activity: {
    afterFirstKeyMs, beforeLastKeyMs, initial, final,
    originalBackground: load.background,
    ...(load.chat && { originalChat: load.chat.original, chatDeltas: load.chat.readDeltas() })
  } }
}

export function verifyKeyboardLoad({ samples, activity }) {
  const { afterFirstKeyMs, beforeLastKeyMs, initial, final, originalBackground, originalChat, chatDeltas } = activity
  assert.ok(Number.isFinite(samples[0]?.dispatchAtMainMs) && Number.isFinite(samples.at(-1)?.dispatchAtMainMs),
    'Missing first or last Chromium key dispatch')
  assert.equal(initial.error, undefined, 'Could not read the initial original Run status')
  assert.equal(final.error, undefined, 'Could not read the final original Run status')
  assert.ok(afterFirstKeyMs <= initial.requestedAtMs && initial.completedAtMs < final.requestedAtMs && final.completedAtMs <= beforeLastKeyMs,
    'Both status observations must complete inside the measured keyboard burst')
  if (initial.readers) {
    const before = initial.readers, after = final.readers
    assert.ok(before.length > 0 && before.length === after.length, 'Expected the same public history readers')
    const historyResponsesDuringInput = after.map((reader, index) => reader.requests - before[index].requests)
    const historyItemsDuringInput = after.map((reader, index) => reader.items - before[index].items)
    assert.ok(historyResponsesDuringInput.every(count => count > 0), 'Every reader must make progress during keyboard input')
    assert.ok(historyItemsDuringInput.every(count => count > 0), 'Every reader must receive original records during keyboard input')
    return { historyResponsesDuringInput, historyItemsDuringInput }
  }

  const progressed = (label, original, before, after) => {
    assert.ok(original.pid > 0, `${label}: original Run has no live PID`)
    for (const current of [before, after]) {
      assert.deepEqual([current.id, current.pid, current.state], [original.id, original.pid, 'running'], `${label}: original Run and process`)
      assert.ok(Number.isSafeInteger(current.throughByte) && current.throughByte >= 0, `${label}: original output waterline`)
    }
    assert.ok(after.throughByte > before.throughByte, `${label}: no original output progress during keyboard input`)
    return after.throughByte - before.throughByte
  }
  const result = { backgroundPtyBytes: progressed('Background PTY', originalBackground, initial.background, final.background) }
  if (originalChat) {
    const overlap = chatDeltas.filter(delta => delta.startedAtMs >= initial.completedAtMs && delta.flushedAtMs <= final.requestedAtMs)
    assert.ok(overlap.length > 1, 'No streamed chat deltas flushed inside the measured keyboard burst')
    result.chat = { deltasDuringInput: overlap.length, firstDelta: overlap[0], lastDelta: overlap.at(-1),
      nativeOutputBytesDuringInput: progressed('Chat PTY', originalChat, initial.chat, final.chat) }
  }
  return result
}
