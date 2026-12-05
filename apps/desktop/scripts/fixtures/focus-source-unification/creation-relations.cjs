const assert = require('node:assert/strict')
const arrowApproach = require('./card-arrow.cjs')
const { focus, taskLayoutControls } = require('./task-layout-controls.cjs')

module.exports = async function exerciseCreationRelations({ win, read, until, settle, click, capture, result, restoreOnly }) {
  const layout = () => read('document.querySelector(' + JSON.stringify(focus) + ')?.dataset.taskLayout')
  const controls = taskLayoutControls({ read, until, click })
  const button = id => focus + ' button.focus-context[data-session-id="' + id + '"]'
  const slot = id => focus + ' [data-focus-card-key][data-focus-presentation-session="' + id + '"]'
  const tree = [['coverage', 1], ['audit', 2], ['reviews', 1]]
  const view = '.focus-project-lanes__rows'
  // The board clips links whose endpoint is outside its scrollport. Bring the
  // lower card into view before asserting both live ends of a route.
  const reveal = async id => {
    await read(`document.querySelector(${JSON.stringify(slot(id))}).scrollIntoView({ block: 'nearest' })`)
    await settle()
  }
  const scrollTop = () => read(`document.querySelector(${JSON.stringify(view)}).scrollTop = 0`)
  const descendants = () => read(`[...document.querySelectorAll(${JSON.stringify(focus + ' [data-focus-creation-depth]')})].map(node => [node.dataset.focusPresentationSession, Number(node.dataset.focusCreationDepth)])`)
  const relatedCards = () => read(`[...document.querySelectorAll(${JSON.stringify(focus + ' [data-focus-creation-related]')})].map(node => node.dataset.focusPresentationSession).sort()`)
  const expectRelatedPaint = async (selected, related) => {
    const paint = await read(`(() => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1
      const pixels = canvas.getContext('2d', { willReadFrequently: true })
      const color = value => {
        pixels.clearRect(0, 0, 1, 1)
        pixels.fillStyle = value
        pixels.fillRect(0, 0, 1, 1)
        return [...pixels.getImageData(0, 0, 1, 1).data]
      }
      return [${JSON.stringify(slot(selected))}, ${JSON.stringify(slot(related))}].map(selector => {
        const card = document.querySelector(selector), style = getComputedStyle(card)
        const base = color(style.getPropertyValue('--surface-1'))
        const fill = color(style.backgroundColor)
        return { selected: card.querySelector('button.focus-context').getAttribute('aria-pressed'),
          tint: Math.hypot(...fill.slice(0, 3).map((value, channel) => value - base[channel])),
          opacity: fill[3], outline: color(style.outlineColor)[3] }
      })
    })()`)
    const [main, neighbor] = paint
    assert.equal(main.selected, 'true')
    assert.equal(neighbor.selected, 'false', 'Relationship paint does not claim selection')
    assert.ok(neighbor.opacity === 255 && neighbor.tint > 1 && neighbor.tint < main.tint &&
      neighbor.outline > 20 && neighbor.outline < main.outline,
    'The rendered neighbor has weaker fill and outline than the selected card: ' + JSON.stringify(paint))
    return paint
  }
  const lines = () => read(`[...document.querySelectorAll('.focus-creation-line')].map(line => ({from: JSON.parse(line.dataset.focusCreationFrom)[1], to: JSON.parse(line.dataset.focusCreationTo)[1], end: Boolean(line.getAttribute('marker-end')), curve: line.getAttribute('d').includes(' C '), dash: getComputedStyle(line).strokeDasharray}))`)
  const ringCount = () => read('document.querySelectorAll(".focus-creation-ring").length')
  const hasLine = (from, to) => lines().then(edges => edges.some(edge => edge.from === from && edge.to === to))
  const routeCollisions = () => read(`(() => {
      const board = document.querySelector(${JSON.stringify(view)})
      const boxes = [...board.querySelectorAll('[data-focus-scan-card] .focus-context__copy, .focus-context-group__bucket, .focus-topic-section')].flatMap(element => {
        const label = element.closest('[data-focus-card-key]')?.dataset.focusPresentationSession ?? element.textContent.trim()
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), range = document.createRange()
        const rects = []
        while (walker.nextNode()) {
          if (!walker.currentNode.textContent.trim()) continue
          range.selectNodeContents(walker.currentNode)
          const clip = walker.currentNode.parentElement.getBoundingClientRect()
          for (const ink of range.getClientRects()) {
            const left = Math.max(clip.left, ink.left), top = Math.max(clip.top, ink.top)
            const right = Math.min(clip.right, ink.right), bottom = Math.min(clip.bottom, ink.bottom)
            if (right > left && bottom > top) rects.push({ bounds: new DOMRect(left, top, right - left, bottom - top), label })
          }
        }
        return rects
      })
      return [...document.querySelectorAll('.focus-creation-line')].flatMap(line => {
        const origin = line.ownerSVGElement.getBoundingClientRect()
        const length = line.getTotalLength()
        for (let offset = 0; offset < length; offset += 0.5) {
          const point = line.getPointAtLength(offset), x = point.x + origin.left, y = point.y + origin.top
          const hit = boxes.find(({bounds}) => x > bounds.left + 2 && x < bounds.right - 2 && y > bounds.top + 2 && y < bounds.bottom - 2)
          if (hit) return [{from: line.dataset.focusCreationFrom, to: line.dataset.focusCreationTo, card: hit.label,
            path: line.getAttribute('d'), point: [x, y], bounds: hit.bounds.toJSON()}]
        }
        return []
      })
    })()`)
  const expectReadableRoutes = async () => {
    await settle()
    assert.ok((await lines()).some(line => line.curve), 'The actual selected relationships use Bezier curves')
    const approaches = await read(`(() => {
      const rings = [...document.querySelectorAll('.focus-creation-ring')]
      const seen = new Set()
      const routes = [...document.querySelectorAll('.focus-creation-line')].map(line => {
        const length = line.getTotalLength()
        const start = line.getPointAtLength(0), after = line.getPointAtLength(.25)
        const tip = line.getPointAtLength(length), before = line.getPointAtLength(length - .25)
        const origin = line.ownerSVGElement.getBoundingClientRect()
        const scroller = line.closest('.focus-project-lanes__rows')
        const scrollbar = scroller.scrollHeight > scroller.clientHeight && scroller.offsetWidth === scroller.clientWidth ? 7 : 0
        const viewport = scroller.getBoundingClientRect(), rightEdge = viewport.left + scroller.clientWidth - scrollbar
        const onRing = (cardKey, direction, end, nearby) => {
          const matches = rings.filter(ring => ring.dataset.focusCreationRing === direction && ring.dataset.focusCreationRingCard === cardKey)
          if (matches.length !== 1) return false
          const ring = matches[0], style = getComputedStyle(ring)
          seen.add(ring)
          const badge = [...scroller.querySelectorAll('[data-focus-card-key]')].find(card => card.dataset.focusCardKey === cardKey)
            ?.querySelector('[data-focus-card-footer] [data-focus-creation-port="' + direction + '"]')?.getBoundingClientRect()
          if (!badge) return false
          const {cx, cy, r} = ring
          const x = cx.baseVal.value, y = cy.baseVal.value, radius = r.baseVal.value
          const dx = end.x - x, dy = end.y - y, outwardX = nearby.x - end.x, outwardY = nearby.y - end.y
          const radial = (dx * outwardX + dy * outwardY) / (radius * Math.hypot(outwardX, outwardY))
          return Math.abs(x + origin.left - (badge.left + badge.width / 2)) < 1 &&
            Math.abs(y + origin.top - (badge.top + badge.height / 2)) < 1 &&
            radius > Math.max(badge.width, badge.height) / 2 &&
            x + origin.left + radius + .5 <= rightEdge &&
            Math.abs(Math.hypot(dx, dy) - radius) < .5 && radial > (direction === 'incoming' ? .92 : .25) &&
            style.strokeDasharray !== 'none' && style.stroke !== 'none' && style.fill === 'none'
        }
        const curved = line.getAttribute('d').includes(' C ')
        const arrow = (${arrowApproach})(line, false)
        const clearsScrollbar = Array.from({ length: 81 }, (_, i) => line.getPointAtLength(length * i / 80).x + origin.left)
          .every(x => x < rightEdge - .5)
        return { from: line.dataset.focusCreationFrom, to: line.dataset.focusCreationTo, curved, arrow, clearsScrollbar,
          fromRing: onRing(line.dataset.focusCreationFrom, 'outgoing', start, after),
          toRing: onRing(line.dataset.focusCreationTo, 'incoming', tip, before) }
      })
      return { routes, allRingsConnected: seen.size === rings.length }
    })()`)
    result.creationApproaches ??= []
    result.creationApproaches.push(approaches.routes.map(({ arrow }) => arrow.offset))
    assert.ok(approaches.allRingsConnected && approaches.routes.length > 0 &&
      approaches.routes.every(({ curved, arrow, toRing, fromRing, clearsScrollbar }) =>
        curved && arrow.open && arrow.sameInk && arrow.width >= 7 && arrow.width <= 10 && arrow.offset < .2 && arrow.fits && arrow.clearsMarks &&
        toRing && fromRing && clearsScrollbar),
      'Each curve joins the two unique dashed rings centered on the real icons: ' + JSON.stringify(approaches))
    assert.deepEqual(await routeCollisions(), [], 'These routes have space to leave card text and headings clear')
  }
  const key = async (value, code) => {
    for (const type of ['keyDown', 'keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
      type, key: value, code: value, ...(type === 'keyDown' && value === 'Enter' ? {text:'\r'} : {}), windowsVirtualKeyCode: code, nativeVirtualKeyCode: code,
    })
    await settle()
  }
  await until('original Focus and real cards', () => read(`Boolean(window.taskLayoutProof && document.querySelector(${JSON.stringify(button('working'))}))`))
  await until('Core creation marker reaches the actual Focus cards', () =>
    read(`Boolean(document.querySelector(${JSON.stringify(slot('working') + ' .focus-creation-mark')})) || (document.querySelector(${JSON.stringify(focus)}).dataset.taskLayout === 'list' && Boolean(document.querySelector('.focus-creation-disclosure')))`))
  if (restoreOnly) {
    assert.equal(await layout(), 'list')
    assert.deepEqual(await descendants(), tree)
    assert.equal(await read('window.taskLayoutProof.restored'), true)
    result.topology = await read('window.taskLayoutProof.topology()')
    result.layout = 'list'
    await capture('restored-creation-list.png', 'A new Electron process restores the original workface and reads the same creation subtree')
    result.passed = true
    return
  }
  assert.equal(await layout(), 'cards')
  assert.deepEqual(await lines(), [])
  assert.deepEqual(await relatedCards(), [])
  assert.equal(await ringCount(), 0)
  const marks = id => read(`[...document.querySelectorAll(${JSON.stringify(slot(id) + ' .focus-creation-mark')})].map(mark => {
    const icon = mark.querySelector('svg'), art = icon.querySelector('use').getBBox()
    return { id: icon.dataset.semanticIcon, title: mark.title, ink: art.width > 0 && art.height > 0, top: mark.getBoundingClientRect().top }
  })`)
  const incomingIcon = 'object.agent-creation', outgoingIcon = 'object.agent-created-others'
  const scenarios = [['working', [outgoingIcon]], ['coverage', [outgoingIcon, incomingIcon]], ['audit', [incomingIcon]], ['reading', []]]
  for (const [id, expected] of scenarios) {
    const actual = await marks(id)
    assert.deepEqual(actual.map(mark => mark.id), expected, 'Cards identify the source port and the creation category at its target for ' + id)
    assert.ok(actual.every(mark => mark.ink), 'Each displayed direction resolves to rendered artwork')
  }
  const both = await marks('coverage')
  assert.equal(both[0].top, both[1].top, 'The direction pair fits on one line')
  assert.deepEqual(both.map(mark => mark.title), ['Created 1 Agent', 'Created by 核对发布版本与业务数据'])
  const description = await read(`document.querySelector(${JSON.stringify(button('coverage'))}).getAttribute('aria-description')`)
  assert.ok(description.includes(both.toReversed().map(mark => mark.title).join(' · ')), 'The card description exposes the creator and the descendants')
  result.creationMarks = scenarios
  await read('window.unifiedFocusProof.theme("dark")')
  await click(button('working'))
  await reveal('reviews')
  await until('selected card draws both column relationships', async () => await hasLine('working', 'coverage') && await hasLine('working', 'reviews'))
  const scrollAlignment = await read(`(() => {
    const board = document.querySelector(${JSON.stringify(view)})
    const source = document.querySelector(${JSON.stringify(slot('working') + ' [data-focus-creation-port="outgoing"]')})
    const line = document.querySelector('.focus-creation-line')
    const layer = line.ownerSVGElement, start = line.getPointAtLength(0)
    const ring = layer.querySelector('[data-focus-creation-ring="outgoing"]')
    const position = () => ({ link: layer.getBoundingClientRect().top + start.y, ring: layer.getBoundingClientRect().top + ring.cy.baseVal.value,
      badge: source.getBoundingClientRect().top })
    const before = position()
    board.scrollTop += 32
    const after = position()
    return { link: after.link - before.link, ring: after.ring - before.ring, badge: after.badge - before.badge }
  })()`)
  assert.ok(scrollAlignment.badge < -16 && Math.abs(scrollAlignment.link - scrollAlignment.badge) < 1 &&
    Math.abs(scrollAlignment.ring - scrollAlignment.badge) < 1,
    'Curve, ring, and glyph share the same scroll frame before remeasurement: ' + JSON.stringify(scrollAlignment))
  await expectReadableRoutes()
  await capture('cards-creation-scroll.png', 'The translated card and its glyph anchors stay attached while scrolled')
  await scrollTop()
  await settle()
  assert.ok((await lines()).every(line => line.from === 'working' && line.end && line.dash === 'none'))
  await until('the direct relationship to the visible Attention icon is drawn', () => hasLine('working', 'permission'))
  await expectReadableRoutes()
  assert.equal(await read(`getComputedStyle(document.querySelector('.focus-creation-connections')).pointerEvents`), 'none')
  const routeRefresh = await read(`(async () => {
    const board = document.querySelector(${JSON.stringify(view)})
    const routes = () => [...board.querySelectorAll('.focus-creation-line')].map(line => [line.dataset.focusCreationTo, line.getAttribute('d')])
    const original = routes(), frames = [], observe = IntersectionObserver.prototype.observe
    let textObservations = 0
    IntersectionObserver.prototype.observe = function (target) {
      if (this.root === board && target.matches('.focus-context__copy')) textObservations++
      return observe.call(this, target)
    }
    try {
      for (let frame = 0; frame < 6; frame++) {
        if (frame % 2 === 0) window.taskLayoutProof.refreshCreationHosts()
        await new Promise(resolve => requestAnimationFrame(resolve))
        frames.push(routes())
      }
    } finally {
      IntersectionObserver.prototype.observe = observe
    }
    return {original, frames, textObservations}
  })()`)
  assert.ok(routeRefresh.original.length > 1, 'Equivalent refresh starts with painted routes')
  assert.equal(routeRefresh.textObservations, 0, 'Equivalent relationship refreshes reuse the original scrollport observations')
  for (const frame of routeRefresh.frames) assert.deepEqual(frame, routeRefresh.original, 'Fixed layout keeps the same displayed routes')
  result.routeRefresh = routeRefresh
  result.cardOutgoing = await lines()
  await capture('cards-creation-outgoing.png', 'A selected creator has one shared outbound ring connected to the visible inbound rings')
  const renderedOutgoing = ['coverage', 'permission', 'reviews']
  if (await read(`Boolean(document.querySelector(${JSON.stringify(slot('mobile'))}))`)) renderedOutgoing.push('mobile')
  assert.deepEqual(await relatedCards(), renderedOutgoing.sort(), 'All rendered direct children are marked, excluding grandchildren and unknown owners')
  const outgoingPaint = await expectRelatedPaint('working', 'coverage')

  win.setContentSize(1920, 1080)
  await settle()
  await click(button('coverage'))
  await reveal('audit')
  await until('the selected child shows the incoming and staggered outgoing relations', async () => await hasLine('working', 'coverage') && await hasLine('coverage', 'audit'))
  await settle()
  assert.equal(await read(`(() => {
    const source = document.querySelector(${JSON.stringify(slot('coverage'))}).getBoundingClientRect()
    const target = document.querySelector(${JSON.stringify(slot('audit'))}).getBoundingClientRect()
    return Math.abs(target.x - source.x) >= 20 && target.top >= source.bottom - 4
  })()`), true, 'The Results target is staggered across a column and row')
  assert.ok(!(await lines()).some(line => line.from === 'coverage' && line.to === 'working'))
  await expectReadableRoutes()
  await capture('cards-creation-incoming.png', 'The staggered Results link follows the available gutter')
  assert.deepEqual(await relatedCards(), ['audit', 'working'], 'Selection change marks the direct creator and child and clears the previous group')
  const incomingPaint = await expectRelatedPaint('coverage', 'audit')
  result.cardIncoming = await lines()

  const edge = `[...document.querySelectorAll('.focus-creation-line')].find(line => JSON.parse(line.dataset.focusCreationFrom)[1] === 'coverage' && JSON.parse(line.dataset.focusCreationTo)[1] === 'audit')`
  const normalMotion = value => win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
    features: [{name:'prefers-reduced-motion',value}],
  })
  const pointer = async point => win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {type:'mouseMoved',...point})
  const preview = () => read(`[...document.querySelectorAll('[role=tooltip]')].find(node => node.textContent.includes(' created '))?.textContent ?? null`)
  const names = await read(`[${JSON.stringify(button('coverage'))}, ${JSON.stringify(button('audit'))}].map(selector => document.querySelector(selector).querySelector('strong').textContent)`)
  const hintText = 'Creation' + names[0] + ' created ' + names[1]
  const topology = await read('window.taskLayoutProof.topology()')
  const selection = await read('window.taskLayoutProof.selection()')
  const hoverPoint = await read(`(() => {
    const line = ${edge}, rect = line.ownerSVGElement.getBoundingClientRect(), length = line.getTotalLength()
    for (const fraction of [.5, .35, .65, .2, .8, .1, .9, .04, .96]) {
      const p = line.getPointAtLength(length * fraction), x = p.x + rect.left, y = p.y + rect.top
      const target = document.elementFromPoint(x, y)
      if (target?.closest('.focus-project-lanes__rows') && !target.closest('[data-focus-card-key], button, a, .focus-context-group__bucket, .focus-project-lanes__axis')) return {x,y}
    }
    return null
  })()`)
  assert.ok(hoverPoint, 'The displayed route exposes a real gutter point to the pointer')
  await normalMotion('no-preference')
  await pointer(hoverPoint)
  await until('Creation link hover shows both original names and direction', async () => await preview() === hintText)
  const animation = await read(`(() => {
    const pulse = (${edge}).parentElement.querySelector('.focus-creation-pulse')
    const animation = pulse?.getAnimations().find(item => item.animationName === 'focus-creation-direction')
    if (!animation) return null
    animation.pause()
    const timing = animation.effect.getTiming()
    animation.currentTime = timing.duration * .2
    const start = parseFloat(getComputedStyle(pulse).strokeDashoffset)
    animation.currentTime = timing.duration * .44
    const later = parseFloat(getComputedStyle(pulse).strokeDashoffset)
    return { iterations: timing.iterations, start, later }
  })()`)
  assert.equal(animation?.iterations, 1)
  assert.ok(animation.later < animation.start, 'The rendered pulse moves from creator toward target')
  await capture('cards-creation-hover.png', 'Pointer preview names the exact relationship and a paused pulse shows its direction')
  await pointer({x:7,y:7})
  await until('leaving the board dismisses the relation preview', async () => await preview() === null)

  win.setContentSize(1200, 1000)
  await settle()
  await reveal('audit')
  await until('resizing keeps the selected relation visible', () => hasLine('coverage', 'audit'))
  await expectReadableRoutes()
  await capture('cards-creation-reflow.png', 'Cards keep the same directed relationship after the pane narrows')
  await normalMotion('reduce')
  await read('window.unifiedFocusProof.theme("light")')
  await read(`(${edge}).parentElement.focus()`)
  await until('keyboard focus reads the same relation', async () => await preview() === hintText)
  assert.equal(await read(`(${edge}).parentElement.querySelector('.focus-creation-pulse').getAnimations().length`), 0)
  await capture('cards-creation-keyboard-reduced.png', 'Keyboard focus reads the same relation in a narrower light pane with reduced motion')
  const focusedRoute = await read(`(${edge}).getAttribute('d')`)
  await read(`window.originalFocusedCreationEdge = (${edge}).parentElement`)
  win.setContentSize(1260, 1000)
  await until('the original focused edge reroutes as the pane grows', () => read(`(${edge}).getAttribute('d') !== ${JSON.stringify(focusedRoute)}`))
  await settle()
  assert.equal(await read(`document.activeElement === window.originalFocusedCreationEdge && (${edge}).parentElement === document.activeElement && document.activeElement.dataset.preview === 'true'`), true)
  assert.equal(await preview(), hintText)
  assert.equal(await read(`(${edge}).parentElement.querySelector('.focus-creation-pulse').getAnimations().length`), 0)
  await capture('cards-creation-keyboard-reflow.png', 'The same keyboard-focused relationship stays readable when its curve moves')
  const lightPaint = await expectRelatedPaint('coverage', 'audit')
  await key('Escape', 27)
  await until('Escape dismisses the relation preview', async () => await preview() === null)
  assert.deepEqual(await read('window.taskLayoutProof.topology()'), topology)
  assert.deepEqual(await read('window.taskLayoutProof.selection()'), selection)
  result.linkReading = { hover: true, keyboard: true, keyboardReflow: true, motion: animation, reducedMotion: true, exactNames: names }
  result.routing = { staggered: true, clearedTextAndHeadings: true, reflow: true }
  win.setContentSize(1440, 900)
  await settle()

  await click(button('reading'))
  await until('unrelated card is selected', () => read(`document.querySelector(${JSON.stringify(slot('reading'))}).dataset.focusAgentSelected === 'true'`))
  assert.deepEqual(await relatedCards(), [], 'Selecting a card without relations clears every previous neighbor')
  assert.equal(await ringCount(), 0, 'Selecting a card without relations also clears the rings')
  result.relatedCards = { outgoing: renderedOutgoing, incomingAndOutgoing: ['audit', 'working'], outgoingPaint, incomingPaint, lightPaint, cleared: true }

  await controls.choose('list')
  await until('mounted compact List creation subtree', async () => await layout() === 'list' && (await descendants()).length === tree.length)
  assert.deepEqual(await relatedCards(), [])
  assert.deepEqual(await descendants(), tree)
  assert.equal(await read(`document.querySelector(${JSON.stringify(button('audit'))}).dataset.bucket`), 'results', 'The child retains its own status inside the subtree')
  assert.equal(await read(`document.querySelectorAll(${JSON.stringify(button('mobile'))}).length`), 1, 'The other project keeps one original task row')
  const reference = slot('working') + ' .focus-creation-references button'
  const labels = await read(`[...document.querySelectorAll(${JSON.stringify(reference)})].map(node => node.querySelector('small').textContent)`)
  assert.deepEqual(labels.sort(), ['Archive', 'Attention'])
  const attention = () => read(`document.querySelector(${JSON.stringify(button('permission'))})?.closest('.focus-context-group')?.dataset.bucket`)
  assert.equal(await attention(), 'attention')
  assert.equal(await read(`document.querySelector(${JSON.stringify(button('summary'))}).closest('[data-focus-card-key]').dataset.focusCreationDepth ?? null`), null)
  await scrollTop()
  await capture('list-creation-expanded.png', 'Original working and result rows form a compact subtree with a named cross-project reference')

  const toggle = slot('working') + ' .focus-creation-disclosure'
  const before = await read('window.taskLayoutProof.topology()')
  await read(`document.querySelector(${JSON.stringify(toggle)}).focus()`)
  await key('Enter', 13)
  await until('keyboard folds the original subtree', async () => (await descendants()).length === 0)
  assert.deepEqual(await descendants(), [])
  assert.equal(await attention(), 'attention', 'Folding the creator leaves a child waiting for permission in its Attention group')
  assert.equal(await read(`document.activeElement === document.querySelector(${JSON.stringify(toggle)})`), true)
  await capture('list-creation-collapsed.png', 'The keyboard disclosure folds descendants and keeps the original workface')
  await key('Enter', 13)
  await until('keyboard expands the same subtree', async () => (await descendants()).length === tree.length)
  assert.deepEqual(await descendants(), tree)
  assert.deepEqual(await read('window.taskLayoutProof.topology()'), before)

  const search = focus + ' [aria-label="Search contexts"]'
  await click(search)
  await win.webContents.debugger.sendCommand('Input.insertText', { text: '整理退款原因' })
  await until('filtered child remains an original task', () => read(`Boolean(document.querySelector(${JSON.stringify(button('audit'))})) && !document.querySelector(${JSON.stringify(button('working'))})`))
  assert.deepEqual(await descendants(), [])
  assert.match(await read(`document.querySelector(${JSON.stringify(button('audit'))}).getAttribute('aria-description')`), /Created by/)
  await read(`document.querySelector(${JSON.stringify(search)}).select()`)
  await key('Backspace', 8)
  await until('clearing the filter restores the same tree', async () => (await descendants()).length === tree.length)

  await click(search)
  await win.webContents.debugger.sendCommand('Input.insertText', { text: '核' })
  const mark = slot('audit') + ' .focus-creation-path'
  await until('nearest visible ancestor past filtered coverage', () => read(`document.querySelector(${JSON.stringify(mark)})?.textContent === '2 跳'`))
  assert.equal(await read(`!!document.querySelector(${JSON.stringify(button('coverage'))})`), false)
  await key('Tab', 9)
  await read(`document.querySelector(${JSON.stringify(mark)}).focus()`)
  await until('keyboard reads all three Agents', () => read(`document.querySelector('[role="tooltip"]')?.textContent.includes('补齐周报的渠道覆盖率')`))
  assert.ok(await read(`[...document.querySelectorAll('.focus-creation-path')].every(mark =>
    mark.getBoundingClientRect().right < mark.parentElement.querySelector('button.focus-context').getBoundingClientRect().left + 1)`),
    'Each original row starts beyond its path label')
  await capture('filtered-path-list.png', 'Filtered List keeps the two-hop distance and reads the original intermediate Agent')
  await key('Escape', 27)
  await controls.choose('cards')
  await click(button('working'))
  await reveal('audit')
  await until('two-hop creation caption', () => read(`document.querySelector('.focus-creation-hops')?.textContent === '2 跳'`))
  assert.equal(await read(`document.querySelector('${slot('audit')} [data-focus-creation-port="incoming"] svg')?.dataset.semanticIcon`), 'object.link')
  await read("document.querySelector('.focus-creation-hops').parentElement.focus()")
  await until('Cards expose the original path', () => read(`document.querySelector('[role="tooltip"]')?.textContent.includes('补齐周报的渠道覆盖率')`))
  const clearance = await read(`(() => {
    const rows = document.querySelector('.focus-project-lanes__rows')
    const cards = [...rows.querySelectorAll('.focus-context-group__cards > .focus-context-card')].filter(card => card.offsetWidth)
    return rows.getBoundingClientRect().right - Math.max(...cards.map(card => card.getBoundingClientRect().right))
  })()`)
  assert.ok(Number.isFinite(clearance) && clearance >= 8, 'The last card clears the overlay scrollbar')
  await capture('filtered-path-cards.png', 'The Cards path connects only visible endpoints and discloses its two original edges')
  await key('Escape', 27)
  await controls.choose('map')
  const bridge = '[role="button"][aria-label*="Relation path · 2 跳"]'
  const bridgeLabel = () => read(`document.querySelector(${JSON.stringify(bridge)})?.getAttribute('aria-label')`)
  await until('Map names the visible endpoints in order', async () =>
    (await bridgeLabel())?.includes('核对发布版本与业务数据 → 整理退款原因和核验材料'))
  assert.ok(!(await bridgeLabel()).includes('补齐周报的渠道覆盖率'))
  await read(`document.querySelector(${JSON.stringify(bridge)}).focus()`)
  await until('Map focus reads the intermediate Agent', () => read(`document.querySelector('[role="tooltip"]')?.textContent.includes('补齐周报的渠道覆盖率')`))
  await key('Enter', 13)
  await until('Map inspector opens the original path', () => read("document.querySelector('.collaboration-creation-path')?.textContent.includes('补齐周报的渠道覆盖率')"))
  await click('.collaboration-creation-path')
  const steps = () => read(`[...document.querySelectorAll('ol[aria-label="Path steps"] li')].map(item => item.textContent)`)
  await until('Map discloses the two original edges', async () => (await steps()).length === 2)
  assert.deepEqual(await steps(), ['核对发布版本与业务数据 → 补齐周报的渠道覆盖率 · Creation', '补齐周报的渠道覆盖率 → 整理退款原因和核验材料 · Creation'])
  assert.ok(await read(`[...document.querySelectorAll('ol[aria-label="Path steps"] .focus-relation-key')].every(key =>
    key.getBoundingClientRect().left > document.querySelector('.collaboration-creation-path').getBoundingClientRect().left + 16)`),
    'Each original step starts inside the disclosure, away from the window edge')
  const inks = await read(`Object.fromEntries([...document.querySelectorAll('[aria-label="Relation legend"] [data-kind]')].map(item =>
    [item.dataset.kind, getComputedStyle(item.querySelector('path')).stroke]))`)
  assert.deepEqual(Object.keys(inks).sort(), ['communication', 'creation', 'derivation', 'path', 'supervision'])
  assert.ok(Object.values(inks).every(ink => ink !== 'none' && ink !== 'transparent'), 'Every legend stroke resolves in the current theme')
  assert.equal(inks.path, inks.creation)
  assert.equal(new Set(Object.values(inks)).size, 4, 'Each direct relation has its own visible ink')
  await capture('filtered-path-map.png', 'Map and the inspector keep the original path through the filtered Agent')
  await controls.choose('list')
  await click(search)
  await read(`document.querySelector(${JSON.stringify(search)}).select()`)
  await key('Backspace', 8)
  await until('clearing the path query restores direct descendants', async () => (await descendants()).length === tree.length)

  const sizes = [1200, 1130, 1060, 1000, 935, 870, 820]
  for (const width of sizes) {
    win.setContentSize(width, 850); await settle()
    if (await read('document.querySelector(".global-focus-main").getBoundingClientRect().width') <= 420) break
  }
  await read('window.unifiedFocusProof.theme("light")')
  await scrollTop()
  await capture('list-creation-narrow.png', 'A narrow light split keeps the tree, names, and original workface legible')
  result.list = { folded: true, crossProject: true, keepsAttention: true, exactFilter: true, unchangedTopology: true }
  result.topology = await read('window.taskLayoutProof.topology()')
  result.layout = await read('window.taskLayoutProof.checkpoint()')
  assert.equal(result.layout, 'list')
  result.passed = true
}
