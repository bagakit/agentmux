import assert from 'node:assert/strict'

// These functions run in the original Renderer. A mounted answer, a placeholder
// and the bounding box of a multi-screen article are insufficient evidence.
export function visibleRangeRect(viewport, parent, range) {
  const doc = viewport.ownerDocument
  const bounds = viewport.getBoundingClientRect()
  const top = Math.max(bounds.top, viewport.querySelector('.activity-ruler')?.getBoundingClientRect().bottom ?? bounds.top)
  const rect = range.getBoundingClientRect()
  if (!(rect.width > 0 && rect.height > 0 && rect.top >= top && rect.bottom <= bounds.bottom &&
    rect.left >= bounds.left && rect.right <= bounds.right)) return null
  if (!parent?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null
  const style = doc.defaultView.getComputedStyle(parent)
  if ([style.color, style.webkitTextFillColor].some(value => value === 'transparent' || /^rgba\([^)]*, 0\)$/.test(value))) return null
  const y = (rect.top + rect.bottom) / 2
  return [.1, .5, .9].every(fraction => doc.elementFromPoint(rect.left + rect.width * fraction, y) === parent) ? rect : null
}

function findVisiblePassage(textRect, viewport, body, passages) {
  const doc = viewport.ownerDocument
  const texts = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const text = node.data.trim()
    if (!passages.includes(text)) continue
    const range = doc.createRange()
    range.selectNodeContents(node)
    const rect = textRect(viewport, node.parentElement, range)
    if (rect) return { range, passage: { text, rect: rect.toJSON(), viewport: viewport.getBoundingClientRect().toJSON() } }
  }
  return null
}

export const visiblePassage = `(${findVisiblePassage}).bind(null, ${visibleRangeRect})`

function inspectDirection(recordId, passages, visiblePassage) {
  const startedAt = performance.now()
  const feed = document.querySelector('[data-workbench-region-id="reading-region"] .activity-feed')
  const row = feed.querySelector('[data-native-record-id="' + CSS.escape(recordId) + '"]')
  const bounds = feed.getBoundingClientRect()
  const tail = feed.querySelector('[data-conversation-reading-tail]').getBoundingClientRect()
  const witness = readingProof.nativeReadingWitness(recordId, true)
  const visible = witness && visiblePassage(feed, row.querySelector('.log-turn__body'), passages)
  return { startedAt, top: feed.scrollTop, height: feed.clientHeight, tail: tail.top - bounds.top - feed.clientHeight,
    point: { x: bounds.left + bounds.width * .44, y: bounds.top + bounds.height * .50 },
    eventIndex: readingProof.events.length,
    readable: visible && { ...witness, ...visible.passage } }
}

function passageExpression(id, passages) {
  return `(${inspectDirection})(${JSON.stringify(id)},${JSON.stringify(passages)},${visiblePassage})`
}

export function currentBodyExpression(id, passages) {
  return `(() => {
    const settled = readingProof.directionState();
    if (!settled || settled.navigation.newer) return null;
    const { readable, tail } = ${passageExpression(id, passages)};
    return readable?.windowId === settled.id && readable.revision === settled.revision && tail <= 1 && readable;
  })()`
}

// Only Chromium input can move the reader from a prepared page to its
// adjacent answer. Stop on actual text, never on page or layout completion.
export async function continueReading({ read, ready, native }, id, passages, direction, goal = 'passage') {
  const wheels = []
  const inspect = passageExpression(id, passages)
  const prepared = await read(inspect)
  let observed = prepared
  // Leave room for the measured gesture and the wheel delta projected by
  // the reader when Chromium has already scrolled the compositor.
  const approach = goal === 'newer-edge' || goal === 'older-edge'
  const remaining = () => direction === 'older' ? observed.top : observed.tail
  const pending = () => approach ? remaining() > 240 : !observed.readable || goal === 'tail' && observed.tail > 1
  for (let i = 0; pending(); i++) {
    assert.ok(i < (goal === 'passage' ? 12 : 240), `Did not reach ${direction} ${id}: ${JSON.stringify(observed)}`)
    const distance = approach ? Math.min((remaining() - (direction === 'older' ? 180 : 0)) * .4, observed.height * .75)
      : observed.height * (goal === 'tail' ? .8 : .35)
    const deltaY = (direction === 'older' ? -1 : 1) * Math.floor(distance)
    await native('Input.dispatchMouseEvent', { type: 'mouseWheel', ...observed.point, deltaX: 0, deltaY })
    const wheel = await ready(`readingProof.events.slice(${observed.eventIndex}).find(event =>
      event.type==='wheel' && event.detail.trusted && Math.sign(event.detail.deltaY)===${Math.sign(deltaY)})`,
    `Trusted ${direction} wheel in the original feed for ${id}`)
    wheels.push({ at: wheel.at, top: wheel.top, deltaY: wheel.detail.deltaY })
    observed = await read(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(${inspect}))))`)
  }
  return { prepared, startedAt: prepared.startedAt, wheels, readable: observed.readable, top: observed.top, tail: observed.tail }
}
