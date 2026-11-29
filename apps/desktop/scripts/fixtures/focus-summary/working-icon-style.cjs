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
  performance.mark('pens-start')
  await frames(24)
  performance.mark('pens-end')
  const after = pose()
  return {
    active: active.length, moved: before.filter((matrix, i) => matrix !== after[i]).length,
    main: active.filter(a => a.effect.target.closest('.global-focus-main')).length,
    timeline: active.filter(a => a.effect.target.closest('.agent-avatar')).length,
    cards: document.querySelectorAll('.global-focus-main [data-focus-presentation-session]').length
  }
}

async function measure(win, read) {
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
    const scene = await read('(' + samplePens.toString() + ')()')
    await debug.sendCommand('Tracing.end')
    assert.equal((await done).dataLossOccurred, false)
    const renderer = events.filter(e => e.pid === win.webContents.getOSProcessId())
    const start = renderer.find(e => e.name === 'pens-start'), end = renderer.find(e => e.name === 'pens-end')
    assert.ok(start && end && end.ts > start.ts && start.tid === end.tid)
    const frames = renderer.filter(e => e.tid === start.tid && e.ts >= start.ts && e.ts < end.ts)
    const updates = frames.filter(e => e.name === 'UpdateLayoutTree' && e.ph === 'X')
    const invalidations = frames.filter(e => e.name === 'StyleRecalcInvalidationTracking' && e.args.data.reason === 'Animation')
    return { ...scene, elements: updates.map(e => e.args.elementCount), styleUs: updates.reduce((total, e) => total + e.dur, 0),
      penInvalidations: invalidations.filter(e => e.args.data.nodeName?.includes('semantic-icon-work-pen')).length,
      layouts: frames.filter(e => e.name === 'Layout').length }
  } finally { debug.off('message', listener) }
}

function typicalElements(row) {
  // The transform should restyle only moving carriers in a typical frame.
  const counts = [...row.elements].sort((a, b) => a - b)
  return counts[Math.floor(counts.length / 2)]
}

exports.verifyWorkingIcon = async function ({ win, read, until, stable, shot, result }) {
  const count = 8
  const visible = '.global-focus-main .semantic-icon-work-pen'
  result.work = {}
  for (const size of [count, 650]) {
    await read(`window.cardInteractionScene.titleLayout(${size}, 2, ${count})`)
    await until('eight visible working cards', () => read(`document.querySelectorAll('${visible}').length === ${count}`))
    await stable()
    result.work[size] = await measure(win, read)
  }
  await shot('working.png', 'Visible Working cards during motion')
  // Restore the former production rule against the same mounted drawing.
  await read(`window.oldRule = document.createElement('style'); oldRule.textContent = '.semantic-icon-work-pen > svg {animation-play-state: inherit}'; document.head.append(oldRule)`)
  await shot('inherited.png', 'Working cards with the original inherited play state')
  result.work.inherited = await measure(win, read)
  await read('oldRule.remove()')
  result.work.restored = await measure(win, read)
  for (const row of Object.values(result.work)) {
    assert.equal(row.main, count)
    assert.equal(row.active, result.work[count].active, 'Same mounted animation population including timeline and companion row')
    assert.equal(row.moved, row.active)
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
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await stable()
  assert.equal(await read(`[...document.querySelectorAll('${visible}')].filter(pen => getComputedStyle(pen).animationName === 'none').length`), count)
  await shot('reduced.png', 'Same working cards with reduced motion')
}
