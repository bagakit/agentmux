import assert from 'node:assert/strict'
import { CONVERSATION_MAX_WINDOW_RECORDS } from '@agentmux/core/conversation'
import { originalCursorForms } from './earlier-frame.mjs'

// Evaluated in the fixture Renderer against its original transport ledger.
export function directionalPageReceipt(reads, expected, gesture, adoptionAt) {
  if (gesture.detail?.trusted !== true || !Number.isFinite(gesture.at)) return null
  const original = reads.slice(expected.readIndex).filter(read => read.method === 'readAgentConversation' &&
    read.input.hostId === expected.hostId && read.input.agentSessionId === expected.agentSessionId &&
    read.window.id === expected.id && read.window.revision > expected.revision)
  const requests = original.filter(read => expected.cursors.includes(read.input.cursor))
  if (requests.length !== 1) return null
  const request = requests[0]
  const complete = original.find(read => read.window.complete && read.window.revision === request.window.revision &&
    read.ended >= request.ended && read.input.preserveCurrent === request.input.preserveCurrent)
  if (!complete) return null
  if (request.input.preserveCurrent) {
    // The explicit Earlier handler can start a preserve request between capture
    // and the bubbled acknowledgement, or adopt one that was already running.
    if (expected.direction !== 'older' || !Number.isFinite(adoptionAt) || request.started > adoptionAt ||
      adoptionAt < gesture.at || complete.ended < adoptionAt) return null
  } else if (request.started < gesture.at) return null
  return { started: request.started, completedAt: complete.ended, windowId: complete.window.id,
    revision: complete.window.revision, adopted: request.input.preserveCurrent === true && request.started < gesture.at }
}

// Dense and longbody seed one original answer per consecutive turn.
export function adjacentOriginalReply(scene, direction, before, after) {
  assert.ok(before.length, 'The original reading window must contain a seeded reply')
  const prefix = `${scene}-answer-`
  const turns = before.map(id => Number(id.slice(prefix.length)))
  const next = direction === 'older' ? Math.min(...turns) - 1 : Math.max(...turns) + 1
  const expected = prefix + next
  assert.ok(after.includes(expected), `The ${direction} page must include the adjacent original ${expected}`)
  return expected
}

// Real viewport edges of the existing reader and its retained navigation markers.
export function directionEdge(viewport, direction) {
  if (!viewport?.clientHeight) return null
  const bounds = viewport.getBoundingClientRect()
  const boundary = viewport.querySelector(direction === 'older' ? '.activity-feed__reading' : '[data-conversation-reading-tail]')?.getBoundingClientRect()
  if (!boundary) return null
  const distance = direction === 'older' ? bounds.top - boundary.bottom : boundary.top - bounds.top - viewport.clientHeight
  return { top: viewport.scrollTop, height: viewport.clientHeight, distance, near: distance <= Math.max(80, viewport.clientHeight * 2) }
}

export async function withDirectionWitness(dispatch, observed, finish) {
  let gesture, witness
  try {
    await dispatch()
    gesture = await observed()
  } finally { witness = await finish() }
  return { gesture, witness }
}

export async function exerciseDirectionalInput({ read, ready, shot, scene, phase, native }) {
  const head = `${scene}-answer-96`
  const original = await ready(`(() => {
    const settled = readingProof.directionState();
    const head = readingProof.nativeReadingWitness(${JSON.stringify(head)}, true);
    return settled && head?.windowId === settled.id && head.revision === settled.revision && head;
  })()`)
  await shot('original-readable')
  if (phase === 'restore') return { restored: original }

  const agentSessionId = await read('readingProof.ids.sessionId')
  const state = () => ready('readingProof.directionState()')
  const demand = async (direction, kind) => {
    const idle = await state()
    const eventType = kind === 'keyboard' ? 'keydown' : kind === 'touch' ? 'touchmove' : 'wheel'
    const { before, point } = await ready(`(async () => {
      const positioned = readingProof.directionState();
      const feed = document.querySelector('[data-workbench-region-id="reading-region"] .activity-feed');
      if (!positioned || !feed) return null;
      const geometry = ${directionEdge};
      const direction = ${JSON.stringify(direction)};
      const point = readingProof.prepareDirection(direction, ${kind === 'keyboard'});
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const before = readingProof.directionState();
      const edge = geometry(feed, direction);
      if (before?.id !== positioned.id || before.revision !== positioned.revision ||
        !edge?.near || Math.abs(edge.top - point.top) > 1 ||
        (${kind === 'keyboard'} && !feed.contains(document.activeElement))) return null;

      const listener = new AbortController();
      const original = readingProof.consumer();
      let gesture = null, actualEdge = null, acceptedAt = null;
      const target = event => event.isTrusted && feed.contains(event.target) ${kind === 'keyboard' ? "&& event.key === 'PageUp'" : ''};
      document.addEventListener(${JSON.stringify(eventType)}, event => {
        if (gesture || !target(event)) return;
        gesture = { type: event.type, at: performance.now(), detail: { trusted: event.isTrusted,
          ...(event instanceof KeyboardEvent ? { key: event.key } : {}), ...(event instanceof WheelEvent ? { deltaY: event.deltaY } : {}) } };
        actualEdge = { ...geometry(feed, direction), focused: feed.contains(document.activeElement) };
      }, { signal: listener.signal, capture: true, passive: true });
      // The document's bubble phase follows the original reader's React handler.
      document.addEventListener(${JSON.stringify(eventType)}, event => {
        if (direction !== 'older' || acceptedAt !== null || !target(event)) return;
        const active = readingProof.consumer();
        if (!active?.matchesExpectedRun || active.consumerId !== original?.consumerId ||
          active.accepted?.id !== before.id || !active.directionalReadPending) return;
        acceptedAt = performance.now();
      }, { signal: listener.signal, passive: true });
      readingProof.directionGesture = () => gesture;
      readingProof.endDirectionWitness = () => {
        listener.abort(); delete readingProof.endDirectionWitness; delete readingProof.directionGesture;
        return { actualEdge, acceptedAt };
      };
      return { before, point };
    })()`)
    const cursor = before.navigation[direction]
    const { gesture, witness } = await withDirectionWitness(async () => {
      assert.equal(before.id, idle.id)
      assert.equal(before.navigationReadCount, idle.navigationReadCount, 'Positioning before the gesture cannot start another direction read')
      assert.ok(cursor, `The exact original view exposes a ${direction} cursor before ${kind}`)
      if (kind === 'keyboard') {
        const key = { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 }
        await native('Input.dispatchKeyEvent', { type: 'keyDown', ...key })
        await native('Input.dispatchKeyEvent', { type: 'keyUp', ...key })
      } else if (kind === 'touch') {
        await native('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: point.x, y: point.startY, id: 1 }] })
        for (let move = 1; move <= 6; move++) {
          await native('Input.dispatchTouchEvent', { type: 'touchMove',
            touchPoints: [{ x: point.x, y: point.startY + (point.endY - point.startY) * move / 6, id: 1 }] })
        }
        await native('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      } else {
        await native('Input.dispatchMouseEvent', { type: 'mouseWheel', x: point.x, y: point.startY,
          deltaY: direction === 'older' ? -350 : 350, deltaX: 0 })
      }
    }, () => ready('readingProof.directionGesture()'), () => read('readingProof.endDirectionWitness()'))
    assert.ok(witness.actualEdge?.near && (kind !== 'keyboard' || witness.actualEdge.focused),
      `The trusted ${kind} must reach the actual ${direction} edge and original keyboard focus: ${JSON.stringify(witness.actualEdge)}`)
    const expected = { hostId: 'local', agentSessionId, direction, readIndex: before.readIndex, id: before.id,
      revision: before.revision, cursors: originalCursorForms(cursor) }
    const page = await ready(`(${directionalPageReceipt})(readingProof.reads, ${JSON.stringify(expected)}, ${JSON.stringify(gesture)}, ${JSON.stringify(witness.acceptedAt)})`)
    const after = await ready(`(() => { const value = readingProof.directionState();
      return value?.id === ${JSON.stringify(before.id)} && value.revision >= ${page.revision} && value;
    })()`)
    const adjacent = adjacentOriginalReply(scene, direction, before.originals, after.originals)
    const readable = await ready(`readingProof.nativeReadingWitness(${JSON.stringify(adjacent)}, false)`)
    assert.equal(readable.windowId, before.id, 'The adjacent original body must be readable in the same view')
    assert.equal(readable.cut, original.cut, 'The adjacent reply must belong to the original native cut')
    assert.ok(readable.revision >= page.revision, 'The exposed original is from the accepted direction page or its continuation')
    assert.ok(after.count <= CONVERSATION_MAX_WINDOW_RECORDS, 'The accepted window remains bounded during both directions')
    return { gesture, edge: witness.actualEdge, request: page, readable, after }
  }

  const keyboard = await demand('older', 'keyboard')
  await shot('keyboard-earlier')
  await native('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
  let touch
  try { touch = await demand('older', 'touch') }
  finally { await native('Emulation.setTouchEmulationEnabled', { enabled: false }) }
  await shot('touch-earlier')
  if (scene !== 'dense') return { original, keyboard, touch }

  const older = [], newer = []
  let current = touch.after
  while (current.originals.includes(head) && older.length < 24) {
    const advanced = await demand('older', 'wheel')
    current = advanced.after
    older.push(advanced)
  }
  assert.ok(!current.originals.includes(head) && current.navigation.newer, 'Real earlier navigation evicts the original current tail and publishes its return cursor')
  assert.equal(current.count, CONVERSATION_MAX_WINDOW_RECORDS)
  const evicted = current
  while (current.navigation.newer && newer.length < 24) {
    const advanced = await demand('newer', 'wheel')
    current = advanced.after
    newer.push(advanced)
  }
  const restored = await ready(`readingProof.nativeReadingWitness(${JSON.stringify(head)}, false)`)
  assert.equal(restored.windowId, original.windowId)
  assert.equal(restored.cut, original.cut, 'Returning through adjacent newer pages preserves the original native cut')
  assert.equal(current.navigation.newer, null)
  const positions = current.originals.map(id => Number(id.split('-').at(-1)))
  assert.deepEqual(positions, Array.from({ length: positions.length }, (_, offset) => positions[0] + offset))
  assert.equal(positions.at(-1), 96)
  await shot('bounded-return')
  return { original, keyboard, touch, older, evicted, newer, restored }
}
