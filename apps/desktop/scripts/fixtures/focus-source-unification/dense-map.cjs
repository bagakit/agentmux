const assert = require('node:assert/strict')
const { mode, taskLayoutControls } = require('./task-layout-controls.cjs')

// Runs in the production renderer. Pace input by rAF and sample the actual viewport transform.
// Keep elapsed times as diagnostics. The assertions below cover motion, work and final position.
async function cameraFrames(kind, drag, travel) {
  const canvas = document.querySelector('.collaboration-canvas')
  const pane = canvas.querySelector('.react-flow__pane'), viewport = canvas.querySelector('.react-flow__viewport')
  const rect = canvas.getBoundingClientRect(), svg = canvas.querySelector('.collaboration-minimap svg')
  const next = () => new Promise(resolve => requestAnimationFrame(() => resolve(performance.now())))
  const intervals = [], positions = new Set(), zooms = []
  const history = window.denseMapProof.historyReads
  let mutations = 0, mounted = 0, removed = 0, pinError = 0, pinFrames = 0
  const observer = new MutationObserver(changes => {
    for (const change of changes) {
      if (change.type === 'attributes') mutations++
      else { mounted += change.addedNodes.length; removed += change.removedNodes.length }
    }
  })
  observer.observe(viewport, { subtree:true, childList:true, attributes:true, attributeFilter:['style','d'] })
  // Two pinch samples per display frame. Normalize the platform wheel unit for the long sweep.
  const steps = 24, rate = navigator.userAgent.includes('Mac') ? .02 : .002
  const delta = travel ? Math.log2(travel.from / travel.to) / (2 * steps * rate) : 0
  let previous = await next()
  for (let i = 0; i < steps; i++) {
    const sign = i < steps / 2 ? -1 : 1
    if (drag) {
      svg.dispatchEvent(new PointerEvent('pointermove', {bubbles:true, pointerId:drag.id, buttons:1,
        clientX:drag.x + Math.min(i+1, steps-1-i) * .5, clientY:drag.y, isPrimary:true}))
    } else {
      for (let j = 0; j < 2; j++) pane.dispatchEvent(new WheelEvent('wheel', {
        bubbles:true, cancelable:true, view:window, clientX:travel?.x ?? rect.left + rect.width/2, clientY:travel?.y ?? rect.top + rect.height/2,
        ctrlKey:kind === 'zoom', deltaY:travel ? delta : kind === 'zoom' ? sign * 1.8 : 0, deltaX:kind === 'pan' ? sign * 3 : 0,
      }))
    }
    const now = await next()
    positions.add(viewport.style.transform)
    const z = new DOMMatrix(viewport.style.transform).a
    zooms.push(z)
    const pin = canvas.querySelector('.collaboration-agent__pin')
    if (pin) {
      pinFrames++
      const scale = pin.attributeStyleMap.get('transform')[0].x.value
      pinError = Math.max(pinError, Math.abs(z * scale - 1))
    }
    intervals.push(now - previous)
    previous = now
  }
  const during = { mutations, mounted, removed }
  if (!drag) {
    while (canvas.hasAttribute('data-camera-moving') && performance.now()-previous < 4000) await next()
    await next()
  }
  observer.disconnect()
  const sorted = intervals.slice().sort((a,b) => a-b)
  return { intervals, zooms, median:(sorted[11]+sorted[12])/2, p95:sorted[22], worst:sorted[23], positions:positions.size,
    ...during, pinFrames, pinError, settledMutations:mutations-during.mutations, releaseMs:drag ? null : performance.now()-previous,
    historyReads:window.denseMapProof.historyReads-history, moving:canvas.hasAttribute('data-camera-moving') }
}

module.exports = async function exerciseDenseMap({win, evidence, read, until, settle, click, capture, result, restoreOnly}) {
  result.boundary = 'Production Focus, map, browser layout Worker and workbench persistence. Native observations, creation history and PTY paint use private fixture inputs.'
  const views = taskLayoutControls({read, until, click})
  const home = 'project-platform-storage-0'
  const selected = () => read(`document.querySelector('.collaboration-agent-reading code')?.textContent`)
  const focused = () => read('window.taskLayoutProof.selection()')
  const workface = id => read(`(() => {
    const pane = document.querySelector('.global-session-workspace')
    const region = pane.querySelector('[data-fixture-session="${id}"]')
    const text = region?.querySelector('textarea')
    return text?.getBoundingClientRect().width && text.checkVisibility() && !pane.inert
      ? {tab:region.dataset.ownerTab, region:region.dataset.ownerRegion, draft:text.value} : null
  })()`)
  const camera = () => read(`(() => {
    const {a:zoom,e:x,f:y} = new DOMMatrix(getComputedStyle(document.querySelector('.react-flow__viewport')).transform)
    return { zoom, x, y }
  })()`)
  const probe = async (label, kind, drag, travel) => {
    const before = await camera()
    const args = JSON.stringify([kind, drag, travel])
    const stats = await read('(' + cameraFrames.toString() + ')(...' + args + ')')
    result.cameraFrames ??= {}
    result.cameraFrames[label] = stats
    assert.ok(stats.positions >= 8 && !stats.historyReads && (drag || !stats.moving), JSON.stringify(stats))
    const after = await camera()
    if (travel) assert.ok(Math.abs(after.zoom - travel.to) < .0001, JSON.stringify({label,before,after}))
    else assert.ok(Math.abs(before.zoom - after.zoom) < .0001 && Math.hypot(before.x-after.x, before.y-after.y) < 1,
      JSON.stringify({label,before,after}))
  }
  const frame = async (name, label) => {
    await settle()
    await views.checked('map')
    assert.equal(await read('document.documentElement.scrollWidth > innerWidth + 1'), false)
    await capture('dense-' + name + '.png', label)
    Object.assign(result.frames.at(-1), { camera: await camera(), selection: await focused(), agent: await selected(),
      width: await read('document.querySelector(".collaboration-canvas").clientWidth') })
  }
  const mouse = (type, point) => win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
    type, ...point, button:'left', buttons:type === 'mouseReleased' ? 0 : 1, clickCount:1,
  })
  const activate = async (tier, exactId) => {
    const target = await read(`(() => {
      const canvas = document.querySelector('.collaboration-canvas').getBoundingClientRect()
      for (const node of document.querySelectorAll('.collaboration-agent--${tier}')) {
        const button = node.querySelector('[data-map-layer]:not([inert]) button')
        if (!button) continue
        const [,id] = JSON.parse(node.dataset.collaborationAgent)
        const exact = ${JSON.stringify(exactId)}
        if (exact ? id !== exact : id === '${home}' || !id.startsWith('project-platform-storage-')) continue
        const box = button.getBoundingClientRect(), x = box.x + box.width / 2, y = box.y + box.height / 2
        if (box.left < canvas.left || box.right > canvas.right || box.top < canvas.top || box.bottom > canvas.bottom) continue
        if (button.contains(document.elementFromPoint(x, y))) return {id, point:{x,y}}
      }
    })()`)
    assert.ok(target, 'A directly clickable ' + tier + ' Agent ' + (exactId ?? ''))
    const before = await camera()
    await mouse('mousePressed', target.point)
    await mouse('mouseReleased', target.point)
    await until('the exact clicked node in map details', async () => await selected() === target.id)
    await settle()
    assert.deepEqual(await camera(), before, 'Selecting an Agent preserves the camera')
    return target.id
  }
  const checkCard = async (id, centered = true) => {
    const card = await read(`(() => {
      const node = document.querySelector('.collaboration-agent__body[data-selected=true]')
      const canvas = document.querySelector('.collaboration-canvas').getBoundingClientRect()
      const button = node?.querySelector('button.focus-context')
      const title = button?.querySelector('strong')
      const bounds = node?.getBoundingClientRect(), text = title?.getBoundingClientRect()
      if (!text?.width || !text.height || !title.checkVisibility({opacityProperty:true})) return null
      return {id:JSON.parse(node.closest('.collaboration-agent').dataset.collaborationAgent)[1],
        centered:Math.abs(bounds.left + bounds.right - canvas.left - canvas.right) < 4 && Math.abs(bounds.top + bounds.bottom - canvas.top - canvas.bottom) < 4,
        readable:button.contains(document.elementFromPoint(text.x + text.width/2, text.y + text.height/2))}
    })()`)
    assert.deepEqual(card, {id, centered, readable:true}, 'The selected Agent presents an unobstructed card')
  }
  const expand = async value => {
    await click(value ? '[aria-label="Expand map"]' : '[aria-label="Restore Focus workspace"]')
    await until('the original Focus split or expanded map', () => read(`(() => {
      const pane = document.querySelector('.global-session-workspace')
      const width = document.querySelector('.collaboration-canvas')?.clientWidth
      return ${value} ? pane.hidden && pane.inert && width > innerWidth - 150 : !pane.hidden && !pane.inert && width < innerWidth / 2
    })()`))
    await settle()
  }
  await until('the original Focus surface', () => read(`Boolean(window.taskLayoutProof && document.querySelector(${JSON.stringify(mode('map'))}))`))
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]})
  if (!restoreOnly) {
    await views.checked('cards')
    const card = '.global-focus-main button.focus-context[data-session-id="' + home + '"]'
    await read(`document.querySelector('${card}').scrollIntoView({block: 'center', behavior: 'instant'})`)
    await settle()
    await click(card)
    await until('original draft visible', async () => Boolean((await workface(home))?.draft))
    await read('window.unifiedFocusProof.theme("dark")')
    await views.choose('map')
  }
  await until('layout Worker completes', () => read('Boolean(window.denseMapProof.layouts.at(-1)?.complete && document.querySelector(".collaboration-agent"))'))
  result.layoutJobs = await read('window.denseMapProof.layouts')
  const job = result.layoutJobs.at(-1)
  assert.ok(job.subjects > 250 && job.agents >= job.subjects && job.areas >= 10 && job.nested >= 8 && job.creations >= 240, JSON.stringify(job))
  await until('original selection and visible unsent draft', async () => await selected() === home && Boolean((await workface(home))?.draft))
  const original = await focused(), face = await workface(home)
  if (restoreOnly) {
    assert.equal(await read('window.taskLayoutProof.restored'), true)
    await read('window.unifiedFocusProof.theme("light")')
    await frame('restored', 'Original Map, workface and draft in a second private Electron process')
    const input = 'input[aria-label="Search contexts"]'
    await click(input)
    await win.webContents.debugger.sendCommand('Input.insertText', { text: '发布回归' })
    await until('multiple named matches', () => read('document.querySelectorAll(".collaboration-map__results [role=option]").length >= 3'))
    await settle()
    const before = await camera(), reads = await read('window.denseMapProof.historyReads')
    const down = async () => {
      for (const type of ['rawKeyDown', 'keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',
        { type, key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 })
    }
    await down()
    await until('first keyboard result', () => read(`document.querySelector('.collaboration-map__results [aria-selected="true"]')?.getAttribute('aria-posinset') === '1'`))
    for (const position of [3, 1]) {
      const option = '.collaboration-map__results [aria-posinset="' + position + '"]'
      const point = await read(`(() => {
        const box = document.querySelector('${option}').getBoundingClientRect()
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      })()`)
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
      await until('pointer highlights result ' + position, () => read(`document.querySelector('${option}:hover')?.ariaSelected === 'true'`))
    }
    await down()
    await until('the second matching Agent is visibly highlighted', () => read(`(() => {
      const active = document.getElementById(document.querySelector('${input}').getAttribute('aria-activedescendant'))
      return active?.ariaSelected === 'true' && active.getAttribute('aria-posinset') === '2' && active.checkVisibility({ visibilityProperty: true })
    })()`))
    await frame('search', 'The keyboard highlight moves past the hovered result without moving the camera or changing the workface')
    result.search = await read(`({
      active: document.querySelector('.collaboration-map__results [aria-selected="true"]')?.textContent,
      warnings: Array.from(document.querySelectorAll('.collaboration-canvas [role="status"] details p'), node => node.textContent)
    })`)
    const appearance = () => read(`(() => {
      const field = document.querySelector('${input}')
      const options = [...document.querySelectorAll('.collaboration-map__results [role=option]')].slice(0,3)
      return { theme: document.documentElement.dataset.appearance, focused: document.activeElement === field,
        options: options.map(node => ({ selected: field.getAttribute('aria-activedescendant') === node.id && node.ariaSelected === 'true',
          hover: node.matches(':hover'), fill: getComputedStyle(node).backgroundColor, shadow: getComputedStyle(node).boxShadow,
          weight: Number(getComputedStyle(node.querySelector('span')).fontWeight) })) }
    })()`)
    result.search.wide = await appearance()
    assert.ok(result.search.wide.options[0].hover, 'The pointer remains over the first result after keyboard navigation')
    assert.equal(new Set(result.search.wide.options.map(row => row.fill)).size, 3, 'Hover, keyboard selection and idle have distinct fills')
    assert.deepEqual(result.search.warnings, [], 'Matching Agents retain their original paths after filtering')
    assert.deepEqual(await camera(), before)
    assert.equal(await read('window.denseMapProof.historyReads'), reads)
    assert.deepEqual(await focused(), original)
    assert.deepEqual(await workface(home), face)
    await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4 })
    await read('window.unifiedFocusProof.theme("dark")')
    win.setContentSize(980, 680)
    await frame('search-narrow', 'Dark narrow search retains the active result and the original input focus')
    result.search.narrow = await appearance()
    assert.deepEqual([result.search.wide.theme, result.search.narrow.theme], ['light', 'dark'])
    for (const state of [result.search.wide, result.search.narrow]) {
      const [, current, idle] = state.options
      assert.ok(state.focused && current.selected, 'The combobox keeps focus and identifies the active result')
      assert.notEqual(current.fill, idle.fill, 'The active result has its own surface')
      assert.equal(current.shadow, idle.shadow, 'Selection adds no inset decoration')
      assert.ok(current.weight > idle.weight, 'The active name remains distinct without color')
    }
    assert.deepEqual(await focused(), original)
    assert.deepEqual(await workface(home), face)
  } else {
    result.issues = await read(`(() => {
      const issue = document.querySelector('.collaboration-area-issues')
      return { folded: !issue.open, summary: issue.querySelector('summary').textContent,
        groups: [...issue.querySelectorAll('p strong')].map(group => group.textContent.split(' · ')) }
    })()`)
    assert.ok(result.issues.folded && result.issues.groups.length === 1 && result.issues.groups[0].length === 8, 'Eight unconfirmed areas share one collapsed explanation')
    await frame('split', 'Original workface beside the selected Agent and its relationships')
    await checkCard(home)
    await probe('splitZoom', 'zoom')
    await probe('splitPan', 'pan')
    await checkCard(home)
    const peer = await activate('active')
    await until('the clicked Agent owns the right pane', async () => (await focused())?.regionId === 'region-' + peer && (await workface(peer))?.tab === 'tab-' + peer)
    await frame('switched', 'A direct click changes the right pane and keeps the map in place')
    const switched = await focused()
    await expand(true)
    await activate('active', home)
    assert.deepEqual(await focused(), switched, 'A full map click does not change the workface')
    await expand(false)
    await activate('active', home)
    await until('original pane visible again', async () => Boolean(await workface(home)))
    assert.deepEqual(await focused(), original)
    assert.deepEqual(await workface(home), face)
    await expand(true)
    const closed = await activate('closed')
    assert.deepEqual(await focused(), original)
    await frame('compact', 'A retained closed Agent selected in the expanded map')
    await checkCard(closed, false)
    const clearOf = (target, selector) => read(`(() => {
      const a = document.querySelector(${JSON.stringify(target)}).getBoundingClientRect()
      return [...document.querySelectorAll(${JSON.stringify(selector)})].every(node => {
        const b = node.getBoundingClientRect()
        return a.right <= b.left || a.left >= b.right || a.top >= b.bottom || a.bottom <= b.top
      })
    })()`)
    assert.ok(await clearOf('.collaboration-agent__body[data-selected]', '.collaboration-minimap'), 'Navigator avoids the selected card')
    assert.ok(await read("document.querySelector('.collaboration-agent__reading-state')?.textContent.includes('Closed')"))
    await click('[aria-label="Overview"]')
    await frame('overview', 'Full map with nested projects and all retained identities')
    assert.ok(await clearOf('.collaboration-agent__pin', '.collaboration-area__overview-label'), 'Region names avoid the pinned identifier')
    result.tiers = await read(`Object.fromEntries(['active','idle','unknown','closed'].map(tier =>
      [tier,document.querySelectorAll('.collaboration-agent button[data-tier="' + tier + '"]').length]))`)
    assert.ok(Object.values(result.tiers).every(count => count > 0), JSON.stringify(result.tiers))
    const overview = await camera()
    assert.ok(await read(`(() => {
      const canvas = document.querySelector('.collaboration-canvas')
      return window.denseMapProof.inside(${JSON.stringify(overview)}, canvas.clientWidth, canvas.clientHeight)
    })()`), 'Overview fits every original Agent center inside the canvas')
    await probe('overviewZoom', 'zoom')
    const pinch = result.cameraFrames.overviewZoom
    assert.ok(pinch.pinFrames === pinch.intervals.length && pinch.pinError < .001, 'Pinned name keeps its screen size throughout the pinch')
    assert.ok(pinch.mutations < job.agents * pinch.intervals.length, 'A distant pinch must not rewrite the whole world per frame')
    await probe('overviewPan', 'pan')
    const pivot = await read(`(() => {
      const box = document.querySelector('.collaboration-agent__body[data-selected]').getBoundingClientRect()
      return { x:box.left+box.width/2, y:box.top+box.height/2 }
    })()`)
    // Capture an actual moving overview separately so screenshot work does not affect timings.
    const pinchBy = factor => read(`(() => {
      const deltaY = -Math.log2(${factor}) / (navigator.userAgent.includes('Mac') ? .02 : .002)
      document.querySelector('.react-flow__pane').dispatchEvent(new WheelEvent('wheel', {
        bubbles:true, cancelable:true, view:window, clientX:${pivot.x}, clientY:${pivot.y}, ctrlKey:true, deltaY
      }))
    })()`)
    await pinchBy(1.35)
    await settle()
    assert.ok(await read('document.querySelector(".collaboration-canvas").hasAttribute("data-camera-moving")'))
    const pinchImage = await win.webContents.capturePage()
    await require('node:fs/promises').writeFile(require('node:path').join(evidence,'dense-pinch.png'), pinchImage.toPNG())
    result.frames.push({file:'dense-pinch.png', label:'Live overview pinch centered on the selected name', viewport:await read('innerWidth'), camera:await camera()})
    await pinchBy(1/1.35)
    await until('pinch rest', () => read('!document.querySelector(".collaboration-canvas").hasAttribute("data-camera-moving")'))
    await probe('toCard', 'zoom', null, {...pivot, from:overview.zoom, to:.85})
    await checkCard(closed, false)
    await probe('toWorld', 'zoom', null, {...pivot, from:.85, to:overview.zoom})
    const returned = await camera()
    assert.ok(Math.hypot(returned.x-overview.x,returned.y-overview.y) < 1 && await selected() === closed)
    await click('[aria-label="Zoom in"]')
    await settle()
    assert.ok((await camera()).zoom > overview.zoom)
    await click('[aria-label="Locate selected Agent"]')
    await settle()
    assert.ok((await camera()).zoom >= 0.8)
    assert.equal(await selected(), closed)
    await read('window.unifiedFocusProof.theme("light")')
    await frame('located', 'The same closed Agent and nearby active cards after zoom and Locate')
    await checkCard(closed)
    await expand(false)
    win.setContentSize(980,880)
    await settle()
    await click('[aria-label="Locate selected Agent"]')
    await frame('narrow', 'The retained closed Agent remains legible in a narrow light split')
    await checkCard(closed)
    assert.deepEqual(await workface(home), face)
    win.setContentSize(1440,900)
    await settle()
    await expand(true)
    result.historyBefore = await read('window.denseMapProof.historyReads')
    const toggle = '[aria-label="Toggle minimap"]'
    await click(toggle)
    await until('minimap hidden', () => read('!document.querySelector(".collaboration-minimap svg")'))
    await click(toggle)
    await until('minimap restored', () => read('!!document.querySelector(".collaboration-minimap svg")'))
    const start = await read(`(() => {
      const rect = document.querySelector('.collaboration-minimap__window').getBoundingClientRect()
      return {x:rect.x + rect.width/2, y:rect.y + rect.height/2}
    })()`)
    const from = await camera()
    await read('document.addEventListener("pointerdown", e => { window.denseMapProof.dragId = e.pointerId }, {capture:true, once:true})')
    await mouse('mousePressed', start)
    await probe('minimap', 'minimap', {...start, id:await read('window.denseMapProof.dragId')})
    await mouse('mouseMoved', {x:start.x + 4, y:start.y})
    const released = await read('performance.now()')
    await mouse('mouseReleased', {x:start.x + 4, y:start.y})
    await settle()
    result.cameraFrames.minimap.releaseMs = await read('performance.now()') - released
    assert.equal(await read('document.querySelector(".collaboration-canvas").hasAttribute("data-camera-moving")'), false)
    const dragged = await camera()
    assert.ok(dragged.x < from.x && dragged.zoom === from.zoom, 'Dragging the minimap viewport pans the original map to the right')
    const point = await read(`(() => {
      const svg = document.querySelector('.collaboration-minimap svg')
      const p = window.denseMapProof.center('project-client-desktop-5')
      const {x,y} = new DOMPoint(p.x,p.y).matrixTransform(svg.querySelector('g').getScreenCTM())
      return {x,y,hit:svg.contains(document.elementFromPoint(x,y))}
    })()`)
    assert.ok(point.hit, 'Original minimap lands on a visible different project')
    const {x,y} = point
    await mouse('mousePressed', {x,y})
    await mouse('mouseReleased', {x,y})
    await settle()
    const after = await camera()
    assert.equal(after.zoom, dragged.zoom)
    assert.ok(Math.hypot(dragged.x - after.x, dragged.y - after.y) > 300)
    result.minimap = { from, dragged, after }
    assert.equal(await selected(), closed)
    assert.deepEqual(await focused(), original)
    assert.deepEqual(await read('window.denseMapProof.layouts'), result.layoutJobs, 'Navigation never re-lays out the world')
    await frame('minimap', 'Minimap navigation moves the camera to a different project and preserves selection')
    result.historyAfter = await read('window.denseMapProof.historyReads')
    assert.ok(result.historyBefore > 0)
    assert.equal(result.historyAfter, result.historyBefore, 'Minimap navigation does not reload the history catalogue')
    const idle = await activate('idle', 'project-client-desktop-5')
    assert.deepEqual(await focused(), original, 'Selecting an idle Agent on the full map keeps the original split workface')
    await click('[aria-label="Locate selected Agent"]')
    await frame('idle', 'An idle compact mark opens its original card at reading scale')
    await checkCard(idle)
    // Sample a real camera move as well as the reduced-motion end states.
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{name:'prefers-reduced-motion',value:'no-preference'}] })
    await until('motion enabled', () => read('document.querySelector(".collaboration-canvas")?.dataset.motion === "on"'))
    const startZoom = await camera()
    await read(`document.querySelector('[aria-label="Zoom in"]').click()`)
    await until('moving viewport', async () => (await camera()).zoom > startZoom.zoom + .01)
    const middle = await camera(), image = await win.webContents.capturePage()
    await until('motion settled', () => read('!document.querySelector(".collaboration-canvas")?.hasAttribute("data-camera-moving")'))
    const endZoom = await camera()
    assert.ok(middle.zoom > startZoom.zoom && middle.zoom < endZoom.zoom)
    const file = 'dense-zoom.png'
    await require('node:fs/promises').writeFile(require('node:path').join(evidence, file), image.toPNG())
    result.frames.push({file, label:'Continuous zoom toward the inspected idle card', viewport:await read('innerWidth'), startZoom, camera:middle, endZoom})
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{name:'prefers-reduced-motion',value:'reduce'}] })
    await expand(false)
    win.setContentSize(980,880)
    await settle()
    await click('[aria-label="Locate selected Agent"]')
    await settle()
    await checkCard(idle)
    assert.deepEqual(await workface(home), face)
    assert.deepEqual(await focused(), original)
    await click('.collaboration-area-issues summary')
    await until('one expandable area warning with the original refresh action', () =>
      read('Boolean(document.querySelector(".collaboration-area-issues[open] button")?.checkVisibility())'))
    assert.equal(await read('window.taskLayoutProof.checkpointView()'), 'map')
  }
  result.selection = await focused()
  result.topology = await read('window.taskLayoutProof.topology()')
  result.layout = 'map'
  result.passed = true
}
