import assert from 'node:assert/strict'
import { test } from 'vitest'
import { runInNewContext } from 'node:vm'
import { adjacentOriginalReply, directionEdge, directionalPageReceipt, withDirectionWitness } from './directional-input.mjs'

const expected = { hostId: 'local', agentSessionId: 'original-session', id: 'original-view', revision: 2, readIndex: 0,
  direction: 'older', cursors: ['original-older-cursor', 'relative:original-older-cursor'] }
const gesture = { at: 20, detail: { trusted: true } }
function page({ cursor = 'relative:original-older-cursor', preserveCurrent, started = 21, ended = 29,
  id = expected.id, revision = 3, complete = true, agentSessionId = expected.agentSessionId } = {}) {
  return { method: 'readAgentConversation', input: { hostId: expected.hostId, agentSessionId, cursor, preserveCurrent },
    started, ended, window: { id, revision, complete } }
}

test('a normal gesture uses the original adjacent cursor after the trusted input', () => {
  assert.deepEqual(directionalPageReceipt([page()], expected, gesture, null),
    { started: 21, completedAt: 29, windowId: expected.id, revision: 3, adopted: false })
  assert.equal(directionalPageReceipt([page({ started: 19 })], expected, gesture, 21), null)
  assert.equal(directionalPageReceipt([page()], expected, { ...gesture, detail: { trusted: false } }, 21), null)
})

test('an acknowledged Earlier can adopt the in-flight preserve page across its wire continuation', () => {
  const first = page({ preserveCurrent: true, started: 19, complete: false })
  const last = page({ preserveCurrent: true, cursor: 'signed-wire-continuation', started: 30, ended: 37 })
  // This is the same closure-free matcher the real fixture evaluates in its Renderer.
  const evaluate = runInNewContext('(' + directionalPageReceipt + ')')
  const receipt = evaluate([first, last], expected, gesture, 21)
  assert.deepEqual({ ...receipt }, { started: 19, completedAt: 37, windowId: expected.id, revision: 3, adopted: true })
  assert.equal(evaluate([first], expected, gesture, 21), null)
  assert.equal(evaluate([first, last], expected, gesture, null), null)
  assert.equal(evaluate([first, last], expected, gesture, 38), null)
  assert.equal(evaluate([first, last], { ...expected, direction: 'newer' }, gesture, 21), null)
  assert.equal(evaluate([first, last, page()], expected, gesture, 21), null)
})

test('Earlier can start its own preserved page during the trusted gesture', () => {
  const ready = page({ preserveCurrent: true, started: 21 })
  assert.deepEqual(directionalPageReceipt([ready], expected, gesture, 22),
    { started: 21, completedAt: 29, windowId: expected.id, revision: 3, adopted: false })
  assert.equal(directionalPageReceipt([ready], expected, gesture, 20), null)
  assert.equal(directionalPageReceipt([ready], expected, gesture, null), null)
})

test('a different source address, cursor or accepted window cannot provide a direction receipt', () => {
  for (const wrong of [page({ agentSessionId: 'other-session' }), page({ cursor: 'other-cursor' }),
    page({ id: 'replacement-view' }), page({ revision: expected.revision })]) {
    assert.equal(directionalPageReceipt([wrong], expected, gesture, null), null)
  }
  const first = page({ preserveCurrent: true, complete: false, started: 19 })
  const different = page({ cursor: 'other-completion', preserveCurrent: true, revision: 4 })
  assert.equal(directionalPageReceipt([first, different], expected, gesture, 21), null)
})

test('each direction exposes its adjacent original when one gesture admits several pages', () => {
  const replies = (...turns) => turns.map(turn => 'dense-answer-' + turn)
  const before = replies(8, 9, 10)
  assert.equal(adjacentOriginalReply('dense', 'older', before, replies(4, 5, 6, 7, 8, 9)), 'dense-answer-7')
  assert.equal(adjacentOriginalReply('dense', 'newer', before, replies(9, 10, 11, 12, 13)), 'dense-answer-11')
  for (const [direction, skipped, wrongSide] of [['older', 6, 11], ['newer', 12, 7]]) {
    assert.throws(() => adjacentOriginalReply('dense', direction, before, replies(skipped, 8, 9, 10)), /adjacent original/)
    assert.throws(() => adjacentOriginalReply('dense', direction, before, replies(8, 9, 10, wrongSide)), /adjacent original/)
  }
})

test('the edge witness measures the viewport at the trusted input, including a moved longbody anchor', () => {
  const viewportTop = 120, height = 782
  const viewport = (top, tail) => ({ scrollTop: top, clientHeight: height, getBoundingClientRect: () => ({ top: viewportTop }),
    querySelector: selector => ({ getBoundingClientRect: () => selector === '.activity-feed__reading'
      ? { bottom: viewportTop - top } : { top: viewportTop + tail - top } }) })
  const evaluate = runInNewContext('(' + directionEdge + ')')
  assert.equal(evaluate(viewport(160, 14542), 'older').near, true)
  assert.equal(evaluate(viewport(4400, 20254), 'older').near, false)
  assert.equal(evaluate(viewport(17000, 20254), 'newer').near, false)
  assert.equal(evaluate(viewport(19300, 20254), 'newer').near, true)
})

test('the trusted wheel may reach the Renderer after CDP acknowledges the dispatch', async () => {
  let listening = true, edge = null
  let delivered
  const arrival = new Promise(resolve => { delivered = resolve })
  const event = { type: 'wheel', at: 20, detail: { trusted: true, deltaY: 350 } }
  const { gesture, witness } = await withDirectionWitness(async () => {
    setImmediate(() => {
      if (listening) edge = { near: true, top: 7306 }
      delivered(event)
    })
  }, () => {
    assert.equal(listening, true, 'The capture remains installed until the Renderer observes the actual event')
    return arrival
  }, () => {
    listening = false
    return edge
  })
  assert.equal(gesture, event)
  assert.deepEqual(witness, { near: true, top: 7306 })
  assert.equal(listening, false)
})
