import assert from 'node:assert/strict'
import { CONVERSATION_MAX_WINDOW_RECORDS } from '@agentmux/core/conversation'
import { originalCursorForms } from './earlier-frame.mjs'

export async function exerciseDirectionalInput({ read, ready, shot, scene, phase, native }) {
  const head = `${scene}-answer-96`
  const original = await ready(`(() => {
    const settled = readingProof.directionState();
    const head = readingProof.nativeReadingWitness(${JSON.stringify(head)}, true);
    return settled && head?.windowId === settled.id && head.revision === settled.revision && head;
  })()`)
  if (phase === 'restore') return { restored: original }

  const state = () => ready('readingProof.directionState()')
  const frame = () => read('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
  const demand = async (direction, kind) => {
    const idle = await state()
    const point = await read(`readingProof.prepareDirection(${JSON.stringify(direction)},${kind === 'keyboard'})`)
    await frame()
    const before = await state()
    assert.equal(before.id, idle.id)
    assert.equal(before.navigationReadCount, idle.navigationReadCount, 'Positioning before the gesture cannot start another direction read')
    const cursor = before.navigation[direction]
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
    const eventType = kind === 'keyboard' ? 'keydown' : kind === 'touch' ? 'touchmove' : 'wheel'
    const gesture = await ready(`readingProof.events.slice(${before.eventIndex}).find(event =>
      event.type === ${JSON.stringify(eventType)} && event.detail?.trusted
      ${kind === 'keyboard' ? "&& event.detail.key === 'PageUp'" : ''})`)
    const sent = await ready(`readingProof.reads.slice(${before.readIndex}).find(read =>
      read.method === 'readAgentConversation' && !read.input.preserveCurrent &&
      ${JSON.stringify(originalCursorForms(cursor))}.includes(read.input.cursor) && read.window.id === ${JSON.stringify(before.id)})`)
    assert.ok(sent.started >= gesture.at, 'The trusted input precedes this exact adjacent-page request')
    const after = await ready(`(() => { const value = readingProof.directionState();
      return value?.id === ${JSON.stringify(before.id)} && value.revision > ${before.revision} && value;
    })()`)
    const prior = new Set(before.originals), added = after.originals.filter(id => !prior.has(id))
    assert.ok(added.length, 'A settled gesture must mount at least one additional original')
    const nearby = direction === 'older' ? [...added].reverse() : added
    const readable = await ready(`${JSON.stringify(nearby)}.map(id => readingProof.nativeReadingWitness(id, false)).find(Boolean)`)
    assert.equal(readable.windowId, before.id, 'The additional original body must be readable in the same view')
    assert.ok(after.count <= CONVERSATION_MAX_WINDOW_RECORDS, 'The accepted window remains bounded during both directions')
    return { gesture, request: { started: sent.started, windowId: sent.window.id, revision: sent.window.revision }, readable, after }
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
