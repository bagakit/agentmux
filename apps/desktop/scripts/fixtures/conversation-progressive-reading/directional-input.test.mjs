import assert from 'node:assert/strict'
import { test } from 'vitest'
import { runInNewContext } from 'node:vm'
import { patternWheelStart } from './anchor-sample.mjs'
import { continueReading, visiblePassage } from './directional-reading.mjs'
import { directionImages } from './scene.mjs'
import { adjacentOriginalReply, directionEdge, directionalPageReceipt, withDirectionWitness } from './directional-input.mjs'

const expected = { hostId: 'local', agentSessionId: 'original-session', id: 'original-view', revision: 2, readIndex: 0,
  direction: 'older', cursors: ['original-older-cursor', 'relative:original-older-cursor'] }
const gesture = { at: 20, detail: { trusted: true } }

test('the single pattern wheel waits for the original answer and an unobstructed scrollable tail', () => {
  const selector = '[data-workbench-region-id="reading-region"] .activity-feed', id = 'dense-answer-96'
  let original = null, tail = 782
  const feed = { scrollTop: 0, scrollHeight: 782, clientHeight: 782, checkVisibility: () => true,
    getBoundingClientRect: () => ({ left: 0, top: 80, width: 800, height: 782 }),
    querySelector: key => key === '[data-conversation-reading-tail]' && { getBoundingClientRect: () => ({ top: 80 + tail }) } }
  const body = { closest: () => feed, parentElement: feed }
  const document = { querySelector: key => key === selector && feed, elementFromPoint: () => body }
  const readingProof = { events: [], nativeReadingWitness: (key, visible) => key === id && visible ? original : null }
  const inspect = runInNewContext('(' + patternWheelStart + ')', { document, readingProof, getComputedStyle: () => ({ overflowY: 'auto' }) })
  assert.equal(inspect(selector, id), null)
  original = { recordId: id, windowId: 'original', cut: 'native-cut' }
  assert.equal(inspect(selector, id), null)
  Object.assign(feed, { scrollTop: 206, scrollHeight: 1004 })
  assert.equal(inspect(selector, 'other-answer'), null)
  assert.deepEqual({ ...inspect(selector, id).point }, { x: 400, y: 471 })
  tail += 80
  assert.equal(inspect(selector, id), null)
  tail -= 80
  document.elementFromPoint = () => ({ closest: () => null })
  assert.equal(inspect(selector, id), null)
  document.elementFromPoint = () => ({ ...body, scrollHeight: 400, clientHeight: 80 })
  assert.equal(inspect(selector, id), null)
})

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
  for (const incorrect of [replies(7, 9, 10), replies(8, 7, 9), replies(7, 7, 8)]) {
    assert.throws(() => adjacentOriginalReply('dense', 'older', before, incorrect), /source order/)
  }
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

test('the original tail and the retained next page both reach the upper edge through trusted wheels only', async () => {
  const height = 782, events = []
  let top = 4900, trusted = true
  const feed = {
    get scrollTop() { return top },
    set scrollTop(value) { assert.fail('A gesture cannot position the viewport at ' + value) },
    clientHeight: height,
    getBoundingClientRect: () => ({ top: 30, left: 0, height, width: 800 }),
    querySelector: selector => selector === '[data-conversation-reading-tail]'
      ? { getBoundingClientRect: () => ({ top: 30 + 4900 + height - top }) } : null
  }
  const context = { document: { querySelector: () => feed }, performance: { now: () => events.length },
    CSS: { escape: value => value }, readingProof: { nativeReadingWitness: () => null, events },
    requestAnimationFrame: callback => callback() }
  const read = code => runInNewContext(code, context)
  const ready = code => {
    const event = read(code)
    assert.ok(event, 'Missing trusted wheel')
    return event
  }
  const native = (method, { type, deltaY }) => {
    assert.equal(method, 'Input.dispatchMouseEvent')
    assert.equal(type, 'mouseWheel')
    assert.ok(deltaY < 0 && -deltaY <= height)
    events.push({ type: 'wheel', top, at: events.length, detail: { trusted, deltaY } })
    top = Math.max(0, top + deltaY)
  }
  const approach = () => continueReading({ read, ready, native }, 'dense-answer-96', [], 'older', 'older-edge')
  for (const distance of [4900, 3150]) {
    top = distance
    const result = await approach()
    assert.equal(result.prepared.top, distance)
    assert.ok(result.wheels.length > 2)
    assert.equal(result.wheels.reduce((offset, wheel) => offset + wheel.deltaY, distance), result.top)
    assert.ok(result.top > 127 && result.top <= 240)
  }
  top = 3000
  trusted = false
  await assert.rejects(approach, /Missing trusted wheel/)
})

test('every direction trial fingerprints both the physical return and the later append in the seed phase', () => {
  assert.deepEqual(directionImages('seed'), ['current', 'original-readable', 'narrow',
    'keyboard-earlier', 'touch-earlier', 'bounded-return', 'followed'])
  assert.deepEqual(directionImages('restore'), ['current', 'original-readable', 'narrow'])
})

test('a prepared answer must expose an original text fragment inside the unobstructed reading viewport', () => {
  const evaluate = runInNewContext('(' + visiblePassage + ')', { NodeFilter: { SHOW_TEXT: 4 } })
  const original = '段落 12。相邻的原文。'
  const inspect = ({ top = 30, left = 20, visible = true, text = original, occluded, rulerBottom = 20, color = 'rgb(255, 255, 255)' } = {}) => {
    const bounds = { top: 20, left: 10, right: 300, bottom: 500 }
    const rect = { top, bottom: top + 16, left, right: left + 150, width: 150, height: 16 }
    const parent = { checkVisibility: options => visible && options.checkOpacity && options.checkVisibilityCSS }
    const body = { data: text, parentElement: parent }
    const doc = {
      defaultView: { getComputedStyle: () => ({ color }) },
      createTreeWalker: root => { const nodes = [root]; return { nextNode: () => nodes.pop() } },
      createRange: () => ({ selectNodeContents: node => assert.equal(node, body),
        getBoundingClientRect: () => ({ ...rect, toJSON: () => rect }) }),
      elementFromPoint: x => x === left + rect.width * occluded ? {} : parent
    }
    const feed = { ownerDocument: doc, getBoundingClientRect: () => ({ ...bounds, toJSON: () => bounds }),
      querySelector: selector => selector === '.activity-ruler' ? { getBoundingClientRect: () => ({ bottom: rulerBottom }) } : null }
    return evaluate(feed, body, [original])?.passage ?? null
  }
  assert.equal(inspect().text, original)
  assert.equal(inspect({ top: 118, rulerBottom: 123 }), null, 'The middle is visible but the ruler clips the top of the line')
  assert.equal(inspect({ top: 123, rulerBottom: 123, color: 'rgb(0, 0, 0)' }).text, original)
  for (const mutation of [{ top: 503 }, { left: -220 }, { top: 499 }, { text: '另一段原文' },
    { visible: false }, { color: 'rgba(255, 255, 255, 0)' }, { occluded: .1 }, { occluded: .5 }, { occluded: .9 }]) {
    assert.equal(inspect(mutation), null, JSON.stringify(mutation))
  }
})
