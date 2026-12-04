import assert from 'node:assert/strict'
import { findVisibleTerminal, findVisibleTerminalRecord } from './observers.mjs'
import { measureResponse } from './response-window.mjs'
import { markerRecord } from './marker.mjs'

// Use Chromium wheel input throughout. A replay reader and xterm selection are
// witnesses, never substitutes for reading through the mounted terminal.
export async function verifyActiveReading({ foreground, background, renderer, monitor, sdk, view, waitFor, click, assertOutput, receipt }) {
  const { runId, regionId, tabId } = foreground
  const original = await sdk.status(runId)
  assert.ok(Number.isSafeInteger(original.pid) && original.pid > 0)
  const status = async () => {
    const current = await sdk.status(runId)
    assert.deepEqual([current.id, current.pid, current.state.type], [runId, original.pid, 'running'])
    return current
  }
  const terminal = `(${findVisibleTerminal})(${JSON.stringify(regionId)})`
  const visible = text => renderer.evaluate(`(${findVisibleTerminalRecord})(${terminal}, ${JSON.stringify(text)})`)
  const { observation } = await sdk.observeStorage(runId)
  assert.equal(observation.run_id, runId)
  const historyRows = observation.policy.terminal_history_rows
  assert.ok(Number.isSafeInteger(historyRows) && historyRows > 0)
  const scrollback = await renderer.evaluate(`${terminal}.options.scrollback`)
  assert.equal(scrollback, historyRows, 'The live canvas uses the original Runtime history policy')
  const before = await view(regionId)
  // The fixture adds more than the 5,000 rows in the initial Desktop canvas.
  const initialCanvasRows = 5000
  const wheel = (current, direction) => renderer.call('Input.dispatchMouseEvent', {
    type: 'mouseWheel', x: current.box.x + 40, y: current.box.y + current.box.height / 2,
    deltaY: direction * current.box.height * 4, deltaX: 0,
  })
  const advance = async previous => waitFor('new output on the original visible Run', async () => {
    const current = await status()
    return current.latest_output_bytes > previous.latest_output_bytes && current
  })
  let selection, tail, oldest, returned, progressed, retained, pinned, hidden, resumed
  await sdk.input(runId, Uint8Array.of(1))
  try {
    tail = await waitFor('numbered history past the initial canvas', async () => {
      const current = await view(regionId)
      return current?.top === current?.base && current?.base - before.base > initialCanvasRows && current
    })
    Object.assign(receipt, { runId, pid: original.pid, regionId, historyRows, initialCanvasRows, tail })
    await measureHistoryScroll({ receipt, monitor, terminal, wheel, waitFor, read: () => view(regionId), status, advance })
    oldest = receipt.oldest
    assert.ok(receipt.steps.length > 1 && tail.top - oldest.top > initialCanvasRows)
    const attachment = await sdk.attach(runId, 0)
    try {
      const { replay, run } = attachment.snapshot
      assert.equal(run.id, runId)
      assert.equal(replay.truncated, false)
      const bytes = Buffer.concat(replay.chunks.map(chunk => chunk.data))
      assert.ok(bytes.includes('PROBE_0\r\n'), 'The first original line must still be retained')
      retained = { firstByte: replay.chunks[0].start_byte, bytes: bytes.length }
      assert.equal(retained.firstByte, 0)
    } finally { attachment.close() }
    assert.ok(await visible('PROBE_0'), 'Reach the original first line without leaving Terminal')
    const readSelection = select => renderer.evaluate(`(() => {
      const t = ${terminal}, b = t.buffer.active
      if (${select}) {
        for (let y = b.viewportY; y < b.viewportY + t.rows; y++) {
          const x = b.getLine(y)?.translateToString(true).indexOf('PROBE_0')
          if (x >= 0) { t.select(x, y, 7); break }
        }
      }
      return { text: t.getSelection(), range: t.getSelectionPosition() }
    })()`)
    selection = await readSelection(true)
    assert.equal(selection.text, 'PROBE_0')
    assert.ok(selection.range)
    pinned = await status()
    progressed = await advance(pinned)
    const stillReading = await view(regionId)
    assert.deepEqual([stillReading.top, stillReading.first], [oldest.top, oldest.first])
    assert.deepEqual(await readSelection(false), selection)
    await click(`button.workbench-tab[data-workbench-tab-id="${background.tabId}"]`)
    await waitFor('original terminal hidden', async () => await view(background.regionId) && !(await view(regionId)))
    hidden = await status()
    resumed = await advance(hidden)
    await click(`button.workbench-tab[data-workbench-tab-id="${tabId}"]`)
    returned = await waitFor('same first line and selection after returning', async () => {
      const next = await view(regionId)
      return next && next.top === oldest.top && next.first === oldest.first && next
    })
    assert.deepEqual(await readSelection(false), selection)
  } finally {
    await sdk.input(runId, Uint8Array.of(2))
  }
  // Stop the fixture's output timer, not the Run. Read its final marker before
  // placing a new input on the same authoritative byte boundary.
  for (;;) {
    const current = await view(regionId)
    if (current.top === current.base) break
    await wheel(current, 1)
    await waitFor('later terminal rows', async () => (await view(regionId))?.top > current.top)
  }
  await waitFor('final reading marker on the live screen', () => visible('READING_DONE'))
  const beforeKey = await status()
  await click(`[data-workbench-region-id="${regionId}"] .xterm-screen`)
  await renderer.call('Input.dispatchKeyEvent', { type: 'char', text: '%' })
  await waitFor('typed input echoed by the original foreground PTY', () => visible('KEY_%'))
  const echo = await assertOutput(sdk, runId, beforeKey.latest_output_bytes, Buffer.from(markerRecord(37)))
  const after = await status()
  assert.equal(after.applied_input_bytes, beforeKey.applied_input_bytes + 1)
  Object.assign(receipt, { retained, selection, returned,
    liveBytesWhilePinned: progressed.latest_output_bytes - pinned.latest_output_bytes,
    liveBytesWhileHidden: resumed.latest_output_bytes - hidden.latest_output_bytes, echo })
}

// Bound the frame sample to the climb. Selection, hiding the Region and
// returning to the tail are independent checks, outside this interval.
export async function measureHistoryScroll({ receipt, monitor, terminal, wheel, waitFor, read, status, advance }) {
  let current = receipt.tail
  receipt.steps = []
  await measureResponse(monitor, receipt, async () => {
    while (current.top > 0) {
      const from = current.top
      await wheel(current, -1)
      current = await waitFor('earlier rows in the original live terminal', async () => {
        const next = await read()
        return next && next.top < from && next
      })
      receipt.steps.push({ top: current.top, first: current.first })
      if (receipt.steps.length === 1) {
        const start = await status()
        const next = await advance(start)
        receipt.liveBytesDuringRead = next.latest_output_bytes - start.latest_output_bytes
      }
    }
    receipt.oldest = current
    await waitFor('the original oldest xterm line in a post-wheel callback', monitor.observedOldest)
  }, { terminal })
}
