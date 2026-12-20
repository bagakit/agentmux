const assert = require('node:assert/strict')

// A busy workface requests main-thread frames even when the pen is composited.
// Keep the callbacks empty so they cannot invalidate any other elements.
async function samplePens() {
  const pens = [...document.querySelectorAll('.semantic-icon-work-pen')]
  const active = pens.map(pen => pen.getAnimations().find(a => a.animationName === 'semantic-icon-work-pen' && a.playState === 'running')).filter(Boolean)
  const frames = async n => { while (n--) await new Promise(requestAnimationFrame) }
  const pose = () => active.map(a => getComputedStyle(a.effect.target).transform)
  for (const animation of active) animation.currentTime = 320
  await frames(3)
  const before = pose()
  performance.mark('style-start')
  await frames(24)
  performance.mark('style-end')
  const after = pose()
  return {
    active: active.length, moved: before.filter((matrix, i) => matrix !== after[i]).length,
    main: active.filter(a => a.effect.target.closest('.global-focus-main')).length,
    timeline: active.filter(a => a.effect.target.closest('.agent-avatar')).length,
    cards: document.querySelectorAll('.global-focus-main [data-focus-presentation-session]').length
  }
}

// Positional rules from unrelated surfaces can invalidate the previous last
// child's entire subtree. Keep setup outside the measured insertion/removal.
function sampleOverlay() {
  const panel = document.createElement('div')
  const list = document.createElement('div')
  const layer = document.createElement('div')
  panel.style.cssText = 'position:fixed;inset:0;visibility:hidden'
  const count = document.querySelectorAll('.global-focus-main [data-focus-presentation-session]').length
  for (let i = 0; i < count; i++) list.append(document.createElement('span'))
  panel.append(list)
  document.body.append(panel)
  void panel.offsetHeight
  performance.mark('style-start')
  panel.append(layer)
  void panel.offsetHeight
  layer.remove()
  void panel.offsetHeight
  performance.mark('style-end')
  panel.remove()
  return { count }
}

// Rewrite the allocator's inputs without moving a single card. A style
// update proportional to the group size here is pure inheritance cost.
function sampleGroupPlacement() {
  const group = document.querySelector('.focus-project-lanes__groups > .focus-context-group[data-bucket="idle"]')
  const grid = group.querySelector('.focus-context-group__cards')
  const geometry = () => [group.offsetLeft, group.offsetWidth, grid.offsetHeight, getComputedStyle(grid).gridTemplateColumns]
  const columns = Number(group.style.getPropertyValue('--focus-card-columns'))
  const before = geometry()
  const original = group.style.cssText
  performance.mark('style-start')
  for (const [key, zero] of [['--focus-group-offset', '0px'], ['--focus-group-width', '0px'], ['--focus-card-columns', '0']]) {
    const value = group.style.getPropertyValue(key)
    group.style.setProperty(key, 'calc(' + value + ' + ' + zero + ')')
  }
  const after = geometry()
  performance.mark('style-end')
  group.style.cssText = original
  return { cards: grid.childElementCount, columns, before, after }
}

async function sampleSelection() {
  const main = document.querySelector('.global-focus-main')
  const rows = main.querySelector('.focus-project-lanes__rows')
  const input = rows.querySelector('.focus-derive-selection input')
  const state = () => ({ selected: input.checked, bar: !!main.querySelector('.focus-batch'), padding: getComputedStyle(rows).paddingBottom })
  const before = state()
  const toggle = async () => {
    input.click()
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    return state()
  }
  performance.mark('style-start')
  const selected = await toggle()
  const cleared = await toggle()
  performance.mark('style-end')
  return { before, selected, cleared }
}

function sampleReader() {
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;visibility:hidden'
  document.body.append(host)
  void host.offsetHeight
  performance.mark('style-start')
  const unmount = window.mountIdleReader(host)
  void host.offsetHeight
  const mounted = !!host.querySelector('.reading-find__content p')
  unmount()
  void host.offsetHeight
  performance.mark('style-end')
  const removed = !host.childElementCount
  host.remove()
  return { mounted, removed }
}

async function measure(win, read, sample = samplePens) {
  const events = [], debug = win.webContents.debugger
  let complete
  const done = new Promise(resolve => { complete = resolve })
  const listener = (_, method, params) => {
    if (method === 'Tracing.dataCollected') events.push(...params.value)
    if (method === 'Tracing.tracingComplete') complete(params)
  }
  debug.on('message', listener)
  try {
    await debug.sendCommand('Tracing.start', { categories: '-*,devtools.timeline,blink.user_timing,disabled-by-default-devtools.timeline.invalidationTracking' })
    const scene = await read('(' + sample.toString() + ')()')
    await debug.sendCommand('Tracing.end')
    assert.equal((await done).dataLossOccurred, false)
    const renderer = events.filter(e => e.pid === win.webContents.getOSProcessId())
    const start = renderer.find(e => e.name === 'style-start'), end = renderer.find(e => e.name === 'style-end')
    assert.ok(start && end && end.ts > start.ts && start.tid === end.tid)
    const frames = renderer.filter(e => e.tid === start.tid && e.ts >= start.ts && e.ts < end.ts)
    const updates = frames.filter(e => e.name === 'UpdateLayoutTree' && e.ph === 'X')
    const invalidations = frames.filter(e => e.name === 'StyleRecalcInvalidationTracking' && e.args.data.reason === 'Animation')
    const invalidated = frames.filter(e => e.name === 'StyleInvalidatorInvalidationTracking')
    return { ...scene, elements: updates.map(e => e.args.elementCount), styleUs: updates.reduce((total, e) => total + e.dur, 0),
      invalidated: invalidated.length,
      boardInvalidations: invalidated.filter(e => e.args.data.nodeName?.includes('global-focus-main') &&
        e.args.data.reason === 'Invalidation set invalidates subtree').length,
      penInvalidations: invalidations.filter(e => e.args.data.nodeName?.includes('semantic-icon-work-pen')).length,
      layouts: frames.filter(e => e.name === 'Layout').length }
  } finally { debug.off('message', listener) }
}

function typicalElements(row) {
  // The transform should restyle only moving carriers in a typical frame.
  const counts = [...row.elements].sort((a, b) => a - b)
  return counts[Math.floor(counts.length / 2)]
}

function timelineMarks() {
  const viewport = document.querySelector('.recent-focus__viewport').getBoundingClientRect()
  const marks = [...document.querySelectorAll('.recent-focus__track .agent-avatar__status--working')]
  const visible = [], moving = []
  for (const mark of marks) {
    const id = mark.closest('.recent-focus__track').dataset.focusTimelineId
    const box = mark.getBoundingClientRect()
    if (box.bottom >= viewport.top && box.top <= viewport.bottom) visible.push(id)
    if (mark.getAnimations({ subtree: true }).some(a => a.animationName === 'semantic-icon-work-pen' && a.playState === 'running')) moving.push(id)
  }
  const rows = document.querySelector('.focus-project-lanes__rows').getBoundingClientRect()
  const cards = [...document.querySelectorAll('.global-focus-main [data-focus-presentation-session]')]
  const movingCards = [], visibleCards = []
  for (const card of cards) {
    const marker = card.querySelector('[data-focus-state-icon="working"]')
    if (!marker) continue
    const box = marker.getBoundingClientRect()
    if (box.height && box.bottom >= rows.top && box.top <= rows.bottom) visibleCards.push(card.dataset.focusPresentationSession)
    if (marker.getAnimations({ subtree: true }).some(a => a.animationName === 'semantic-icon-work-pen' && a.playState === 'running')) movingCards.push(card.dataset.focusPresentationSession)
  }
  return { total: marks.length, visible, moving, cards: cards.length, visibleCards, movingCards }
}

exports.verifyWorkingIcon = async function ({ win, read, until, stable, shot, result }) {
  const count = 8
  const visible = '.global-focus-main .semantic-icon-work-pen'
  result.work = {}
  result.overlay = {}
  result.readers = {}
  for (const size of [count, 650]) {
    await read(`window.cardInteractionScene.titleLayout(${size}, 2, ${count})`)
    await until('eight visible working cards', () => read(`document.querySelectorAll('${visible}').length === ${count}`))
    await stable()
    result.work[size] = await measure(win, read)
    const overlay = await measure(win, read, sampleOverlay)
    assert.equal(overlay.count, size)
    assert.ok(overlay.elements.length && overlay.elements.every(Number.isFinite))
    result.overlay[size] = overlay.elements
    const reader = await measure(win, read, sampleReader)
    assert.ok(reader.mounted && reader.removed && reader.elements.length && reader.elements.every(Number.isFinite))
    result.readers[size] = reader.elements
  }
  const group = await measure(win, read, sampleGroupPlacement)
  result.group = group
  assert.ok(group.cards >= 600 && group.columns > 1)
  assert.equal(group.before[3].split(' ').length, group.columns)
  assert.deepEqual(group.after, group.before)
  assert.equal(group.layouts, 0)
  assert.ok(group.elements.length && group.elements.every(Number.isFinite))
  assert.ok(group.elements.reduce((sum, n) => sum + n, 0) < group.cards, 'Equivalent placement must not restyle every card')
  const selection = await measure(win, read, sampleSelection)
  result.selection = selection
  assert.ok(!selection.before.selected && !selection.before.bar)
  assert.ok(selection.selected.selected && selection.selected.bar)
  assert.ok(parseFloat(selection.selected.padding) > parseFloat(selection.before.padding))
  assert.deepEqual(selection.cleared, selection.before)
  assert.ok(selection.elements.length && selection.styleUs > 0 && selection.invalidated > 0)
  assert.equal(selection.boardInvalidations, 0, 'Showing or clearing the selection bar must not invalidate the whole board')
  assert.deepEqual(result.overlay[650], result.overlay[count], 'Moving a sibling must not restyle retained cards')
  assert.deepEqual(result.readers[650], result.readers[count], 'Mounting a reader must not restyle retained cards')
  await shot('working.png', 'Visible Working cards during motion')
  // Restore the former production rule against the same mounted drawing.
  await read(`window.oldRule = document.createElement('style'); oldRule.textContent = '.semantic-icon-work-pen > svg {animation-play-state: inherit}'; document.head.append(oldRule)`)
  await shot('inherited.png', 'Working cards with the original inherited play state')
  result.work.inherited = await measure(win, read)
  await read('oldRule.remove()')
  result.work.restored = await measure(win, read)
  for (const row of Object.values(result.work)) {
    assert.equal(row.main, count)
    assert.equal(row.active, count + 1, 'Only the visible Working cards and companion card animate')
    assert.equal(row.moved, row.active)
    assert.equal(row.layouts, 0, 'Moving the pen must not cause layout within the stable frame sample')
    assert.ok(row.penInvalidations >= row.active * 16 && row.elements.length >= 16 && row.styleUs > 0)
  }
  assert.equal(result.work[count].cards, count)
  assert.equal(result.work[650].cards, 650)
  for (const row of [result.work[count], result.work[650], result.work.restored])
    assert.equal(typicalElements(row), row.active, 'Only moving pens need style updates')
  assert.ok(typicalElements(result.work.inherited) > result.work.inherited.active, 'Restoring SVG inheritance must also restyle static drawings')
  await read('window.cardInteractionScene.showFocus(false)')
  await until('hidden Focus stops working pens', () => read(`!document.querySelector('${visible}')`))
  await read('window.cardInteractionScene.showFocus(true)')
  await until('working pens resume', () => read(`document.querySelectorAll('${visible}').length === ${count}`))
  const marks = () => read('(' + timelineMarks.toString() + ')()')
  await stable()
  result.timeline = [await marks()]
  await read("window.cardInteractionScene.theme('light'); window.cardInteractionScene.titleLayout(96, 2, 96)")
  await until('many working timeline identities', async () => (await marks()).total === 96)
  for (const toEnd of [false, true, false]) {
    await read(`{const views = document.querySelectorAll('.recent-focus__viewport, .focus-project-lanes__rows'); for (const view of views) view.scrollTop = ${toEnd ? 'view.scrollHeight' : 0}}`)
    await stable()
    result.timeline.push(await marks())
  }
  const [few, many, end, back] = result.timeline
  for (const row of result.timeline) {
    assert.ok(row.visible.length > 0 && row.visible.length < row.total)
    assert.deepEqual(row.moving, [], 'Timeline avatars use the static working glyph')
    assert.ok(row.visibleCards.length > 0 && row.visibleCards.length < row.cards)
    assert.deepEqual(row.movingCards, row.visibleCards, 'Only intersecting working cards animate')
  }
  assert.equal(many.visible.length, few.visible.length)
  assert.ok(!many.visible.some(id => end.visible.includes(id)))
  assert.equal(many.cards, 96)
  assert.ok(!many.movingCards.some(id => end.movingCards.includes(id)))
  assert.deepEqual(back, many)
  await shot('timeline.png', 'Working cards and visible timeline avatars')
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await stable()
  assert.deepEqual((await marks()).moving, [])
  assert.ok(await read(`document.querySelectorAll('${visible}').length > 0 && [...document.querySelectorAll('${visible}')].every(pen => getComputedStyle(pen).animationName === 'none')`))
  await shot('reduced.png', 'Same working cards with reduced motion')
}
