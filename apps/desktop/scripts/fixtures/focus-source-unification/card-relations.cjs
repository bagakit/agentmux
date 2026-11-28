const assert = require('node:assert/strict')
const { focus, taskLayoutControls } = require('./task-layout-controls.cjs')

module.exports = async function exerciseCardRelations({ win, read, until, settle, click, capture, result }) {
  const card = id => `${focus} button.focus-context[data-session-id="${id}"]`
  const goal = id => `${focus} [data-focus-presentation-session="${id}"] .focus-goal__trigger`
  const menu = '.focus-goal__menu'
  const message = '[data-focus-message-edge]'
  const hover = async selector => {
    const point = await read(`(() => {
      const node = document.querySelector(${JSON.stringify(selector)})
      node.scrollIntoView({block:'nearest',inline:'nearest'})
      const rect = node.getBoundingClientRect()
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
      return {x, y, hit: node.contains(document.elementFromPoint(x, y))}
    })()`)
    assert.equal(point.hit, true, 'Ticket count has a real pointer target')
    await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y })
  }
  const inspectMenu = () => read(`(() => {
    const node = document.querySelector(${JSON.stringify(menu)})
    return node ? {
      title: node.querySelector('[data-goal-id] strong').textContent,
      tickets: [...node.querySelectorAll('[data-focus-ticket-id]')].map(item => item.dataset.focusTicketId),
      highlights: [...node.querySelectorAll('[data-ticket-highlight]')].map(item => item.nextElementSibling.dataset.ticketNode),
      nodes: [...node.querySelectorAll('[data-ticket-node]')].map(item => item.dataset.ticketNode),
      layoutFit: node.getBoundingClientRect().right < innerWidth + 1 && node.scrollWidth <= node.clientWidth + 1,
      paneWidth: document.querySelector('.focus-project-lanes__rows').clientWidth,
    } : null
  })()`)
  const inspectMessage = () => read(`(() => {
    const edge = document.querySelector(${JSON.stringify(message)})
    if (!edge) return null
    const path = edge.querySelector('[data-focus-message-from]'), style = getComputedStyle(path)
    const terminal = edge.querySelector('.focus-message-terminal')
    const spanData = terminal?.getAttribute('d')?.split(' M ').map((part, index) => index ? 'M ' + part : part) ?? []
    const sameDirection = spanData.map((data, index) => {
      const span = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      span.setAttribute('d', data)
      const length = path.getTotalLength(), endpoint = index ? 0 : length
      const tip = path.getPointAtLength(endpoint), near = path.getPointAtLength(index ? .5 : length - .5)
      const origin = span.getPointAtLength(0), along = span.getPointAtLength(.5)
      return Math.hypot(tip.x - origin.x, tip.y - origin.y) < .1 &&
        (near.x - tip.x) * (along.x - origin.x) + (near.y - tip.y) * (along.y - origin.y) > .24
    })
    const marker = document.getElementById(path.getAttribute('marker-end').slice(5, -1))
    const markerWidth = marker.markerWidth.baseVal.value
    const length = path.getTotalLength()
    const svgBox = path.ownerSVGElement.getBoundingClientRect()
    const placements = [...document.querySelectorAll('[data-focus-card-key]')]
    const approach = spanData.map((_, index) => {
      const point = offset => path.getPointAtLength(index ? offset : length - offset)
      const tip = point(0), near = point(.5)
      const heading = Math.atan2(near.y - tip.y, near.x - tip.x)
      const offset = Math.max(...Array.from({length:markerWidth}, (_, sample) => {
        const center = point(sample + 1)
        return Math.abs((center.x - tip.x) * Math.sin(heading) - (center.y - tip.y) * Math.cos(heading))
      }))
      const half = marker.markerHeight.baseVal.value / 2
      const tailX = tip.x + markerWidth * Math.cos(heading), tailY = tip.y + markerWidth * Math.sin(heading)
      const dx = Math.abs(half * Math.sin(heading)), dy = Math.abs(half * Math.cos(heading))
      const state = placements.find(card => card.dataset.focusCardKey === (index ? path.dataset.focusMessageFrom : path.dataset.focusMessageTo))
        ?.querySelector('.focus-state-mark svg')?.getBoundingClientRect()
      const clearsState = Boolean(state && (state.right <= svgBox.x + Math.min(tip.x, tailX - dx) ||
        state.left >= svgBox.x + Math.max(tip.x, tailX + dx) || state.bottom <= svgBox.y + Math.min(tip.y, tailY - dy) ||
        state.top >= svgBox.y + Math.max(tip.y, tailY + dy)))
      return {offset, clearsState}
    })
    return {
      from: JSON.parse(path.dataset.focusMessageFrom)[1], to: JSON.parse(path.dataset.focusMessageTo)[1],
      reverse: path.hasAttribute('marker-start'), forward: path.hasAttribute('marker-end'), dash: style.strokeDasharray,
      continuous: terminal && getComputedStyle(terminal).strokeDasharray === 'none', sameDirection,
      markerWidth, approach,
      label: edge.getAttribute('aria-label'), creation: !!document.querySelector('[data-focus-creation-from]'),
    }
  })()`)
  const gutters = () => read(`(() => {
    const board = document.querySelector('.focus-project-lanes__rows')
    const lanes = [...board.querySelectorAll('.focus-project-lanes__groups')]
    const rows = [], columns = [], groups = [], headings = [], positions = []
    const measure = (elements, rowGaps, columnGaps) => {
      const boxes = [...elements].map(element => element.getBoundingClientRect()).filter(box => box.width && box.height)
      for (const [index, a] of boxes.entries()) for (const b of boxes.slice(index + 1)) {
        if (Math.abs(a.top - b.top) < 1) columnGaps.push(Math.max(b.left - a.right, a.left - b.right))
        if (Math.abs(a.left - b.left) < 1) rowGaps.push(Math.max(b.top - a.bottom, a.top - b.bottom))
      }
    }
    for (const lane of lanes) {
      measure(lane.children, [], groups)
      for (const group of lane.children) {
        const header = group.querySelector(':scope > .focus-context-group__header')?.getBoundingClientRect()
        const first = group.querySelector('[data-focus-card-key]')?.getBoundingClientRect()
        if (header?.height && first?.height) headings.push({bucket: group.dataset.bucket,
          gap: first.top - header.bottom, budget: first.top - header.top})
      }
      for (const grid of lane.querySelectorAll('.focus-context-group__cards')) {
        const cards = [...grid.children].filter(element => element.hasAttribute('data-focus-card-key'))
        measure(cards, rows, columns)
        positions.push(...cards.map(card => {
          const {x,y,width,height} = card.getBoundingClientRect()
          return [card.dataset.focusCardKey,x,y,width,height]
        }))
      }
    }
    const minimum = values => values.length ? Math.min(...values) : null
    return { row: minimum(rows), column: minimum(columns), group: minimum(groups), headings, positions }
  })()`)
  const expectGutters = ({ row, column, group, headings }) => {
    for (const [label, gap] of Object.entries({row, column, group})) {
      if (gap !== null) assert.ok(Math.abs(gap - 6) < .5, 'Actual Cards ' + label + ' gap is ' + gap + 'px, expected 6px')
    }
    assert.ok(['attention', 'working', 'results', 'idle'].every(bucket => headings.some(heading => heading.bucket === bucket)),
      'The exercised Cards show all four original status headings')
    assert.ok(headings.every(({gap, budget}) => Math.abs(gap - 4) < .5 && Math.abs(budget - 24) < .5),
      `Status headers leave a 4px strip within their 24px budget: ${JSON.stringify(headings)}`)
  }
  const expectDirectionalInk = edge => {
    assert.ok(edge.continuous, 'Paint a solid terminal over the dashed relationship')
    assert.deepEqual(edge.sameDirection, edge.reverse ? [true, true] : [true], 'The painted terminals share both the tip and direction of their original arrow')
    assert.ok(edge.markerWidth >= 7 && edge.markerWidth <= 10, 'Arrow uses a readable but compact native size')
    assert.ok(edge.approach.every(({offset}) => offset < .2),
      `The painted route stays in the direction of the whole arrow: ${JSON.stringify(edge.approach)}`)
    assert.ok(edge.approach.every(({clearsState}) => clearsState), 'Arrow paint clears the status glyphs on both original cards')
  }
  const measureInteraction = extra => read(`(async () => {
    const board = document.querySelector('.focus-project-lanes__rows')
    const edge = document.querySelector('[data-focus-message-from]')
    const layer = edge.ownerSVGElement
    const initialScroll = board.scrollTop
    const extraNodes = document.createElement('div')
    extraNodes.style.cssText = 'position:absolute;top:2200px;width:80%;height:240px;pointer-events:none'
    for (let index = 0; index < ${extra}; index++) {
      const row = document.createElement('div')
      row.className = 'focus-context__copy'
      row.textContent = 'Offscreen geometry fixture'
      extraNodes.appendChild(row)
    }
    if (${extra}) board.appendChild(extraNodes)
    const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    await settle(); await settle()
    const getRect = Element.prototype.getBoundingClientRect
    const hit = SVGGeometryElement.prototype.isPointInStroke
    let measuredOffscreen = 0, measured = 0, exactHits = 0
    Element.prototype.getBoundingClientRect = function () {
      if (extraNodes.contains(this)) measuredOffscreen++
      if (board.contains(this)) measured++
      return getRect.call(this)
    }
    SVGGeometryElement.prototype.isPointInStroke = function (point) {
      if (layer.contains(this)) exactHits++
      return hit.call(this, point)
    }
    const baseline = window.__focusRouteCalls ?? 0
    const gaps = []
    let previous
    const path = edge.getAttribute('d')
    try {
      for (let frame = 0; frame < 18; frame++) {
        await new Promise(resolve => requestAnimationFrame(time => {
          if (previous !== undefined) gaps.push(time - previous)
          previous = time
          if (frame % 3 === 0) board.scrollTop = initialScroll + (frame % 2 ? 3 : 0)
          const rect = getRect.call(board)
          board.dispatchEvent(new PointerEvent('pointermove', {pointerType:'mouse', clientX:rect.left + 2, clientY:rect.top + 2, bubbles:true}))
          resolve()
        }))
      }
      await settle()
      const sorted = gaps.sort((a, b) => a - b)
      return { extra: ${extra}, measuredOffscreen, measured, exactHits, routes: (window.__focusRouteCalls ?? 0) - baseline,
        visiblePaths: layer.querySelectorAll('.focus-creation-line').length, samePath: path === edge.getAttribute('d'),
        p95MS: sorted[Math.floor(sorted.length * .95)] }
    } finally {
      Element.prototype.getBoundingClientRect = getRect
      SVGGeometryElement.prototype.isPointInStroke = hit
      extraNodes.remove()
      board.scrollTop = initialScroll
      await settle()
    }
  })()`)
  const expectMenu = async ticketIds => {
    await until('the Focus Goal hover shows its original Ticket and DAG', async () =>
      (await inspectMenu())?.tickets.length === ticketIds.length)
    const proof = await inspectMenu()
    assert.equal(proof.title, '完成发布质量核验与业务数据复查')
    assert.deepEqual(proof.tickets, ticketIds)
    assert.deepEqual(proof.highlights, ticketIds)
    assert.deepEqual(proof.nodes, ['brief', 'release-data', 'coverage-data', 'outliers', 'result'])
    assert.equal(proof.layoutFit, true)
    return proof
  }

  await until('actual Focus Cards expose ticket counts', () =>
    read(`Boolean(window.cardRelationsProof && document.querySelector(${JSON.stringify(goal('working'))}))`))
  const counts = await read(`[${JSON.stringify(goal('working'))}, ${JSON.stringify(goal('coverage'))}]
    .map(selector => document.querySelector(selector).getAttribute('aria-label'))`)
  assert.match(counts[0], /2 current Tickets/)
  assert.match(counts[1], /1 current Ticket/)
  assert.deepEqual(await read('window.cardRelationsProof.reads()'), [], 'Unselected cards do not read message events')
  assert.equal(await read('window.cardRelationsProof.coordinatorReads()'), 0, 'Unselected cards do not ask for Runtime provenance')
  const before = await read('window.taskLayoutProof.topology()')
  await read('window.unifiedFocusProof.theme("dark")')
  await click(card('working'))
  await until('created and messaged relations coexist', async () => {
    const edge = await inspectMessage()
    return edge?.creation === true
  })
  const edge = await inspectMessage()
  assert.equal(edge.from, 'working')
  assert.equal(edge.to, 'coverage')
  assert.equal(edge.forward, true)
  assert.equal(edge.reverse, true, 'The actual message path paints a return arrow for the observed incoming direction')
  assert.notEqual(edge.dash, 'none')
  expectDirectionalInk(edge)
  assert.match(edge.label, /核对发布版本与业务数据 → 补齐周报的渠道覆盖率 · 2 observed messages/)
  assert.match(edge.label, /补齐周报的渠道覆盖率 → 核对发布版本与业务数据 · 1 observed message/)
  const reads = await read('window.cardRelationsProof.reads()')
  assert.deepEqual(reads, [{ hostId: 'local', agentSessionId: 'working', options: { latest: true, limit: 50 } }])
  assert.ok(await read('window.cardRelationsProof.coordinatorReads()') <= 1, 'An original Runtime witness avoids repeated Coordinator lookups')
  const wideGutters = await gutters()
  expectGutters(wideGutters)
  assert.ok(wideGutters.row && wideGutters.column, 'Wide Cards exercise real neighboring rows and columns')
  const normalCost = await measureInteraction(0), extraCost = await measureInteraction(240)
  result.relationCost = [normalCost, extraCost]
  assert.equal(extraCost.measuredOffscreen, 0, 'Scrolling and pointer hit tests do not measure offscreen text')
  assert.equal(extraCost.visiblePaths, normalCost.visiblePaths)
  assert.equal(normalCost.routes, 0, 'A short scroll translates intact routes when their original geometry is unchanged')
  assert.equal(extraCost.measured, normalCost.measured, 'Distant text adds no main-thread geometry measurements')
  assert.deepEqual([extraCost.exactHits, extraCost.routes], [normalCost.exactHits, normalCost.routes],
    'The same visible interaction does no extra exact hit tests or routing with unrelated scene growth')
  assert.ok(normalCost.samePath && extraCost.samePath)
  result.horizontalLanes = await read(`(() => {
    const source = document.querySelector(${JSON.stringify(card('working'))}).closest('[data-focus-card-key]').getBoundingClientRect()
    const below = document.querySelector(${JSON.stringify(card('rollout'))}).closest('[data-focus-card-key]').getBoundingClientRect()
    const paths = [...document.querySelectorAll('[data-focus-creation-from]')].filter(path =>
      JSON.parse(path.dataset.focusCreationFrom)[1] === 'working' &&
      ['coverage', 'reviews'].includes(JSON.parse(path.dataset.focusCreationTo)[1]))
    return [.2, .5, .8].map(fraction => {
      const x = source.left + source.width * fraction
      const centers = paths.map(path => {
        const origin = path.ownerSVGElement.getBoundingClientRect()
        const length = path.getTotalLength()
        for (let offset = 0; offset < length; offset += 1) {
          const point = path.getPointAtLength(offset)
          const y = point.y + origin.y
          if (Math.abs(point.x + origin.x - x) <= .75 && y > source.bottom && y < below.top) return y
        }
        return null
      })
      return {x, centers}
    })
  })()`)
  assert.ok(result.horizontalLanes.every(({centers}) => centers.length === 2 && centers.every(y => y !== null) &&
    Math.abs(centers[0] - centers[1]) >= 2),
    `Both rendered creation lines have distinct routes along the horizontal card gutter: ${JSON.stringify(result.horizontalLanes)}`)
  await capture('focus-card-relations-dark.png', 'Wide dark Focus Cards with one message edge sharing its endpoints with a creation edge')
  await read(`document.querySelector(${JSON.stringify(message)}).focus()`)
  await until('keyboard exposes message direction and counts', () =>
    read(`[...document.querySelectorAll('[role=tooltip]')].some(node => node.textContent.includes('2 observed messages'))`))
  await until('keyboard message hint reveals both original terminals', () => read(`(() => {
    const hint = [...document.querySelectorAll('[role=tooltip]')].find(node => node.textContent.includes('2 observed messages'))
    if (!hint || getComputedStyle(hint).visibility !== 'visible') return false
    const box = hint.getBoundingClientRect(), path = document.querySelector('[data-focus-message-from]')
    const host = path.ownerSVGElement.getBoundingClientRect(), length = path.getTotalLength()
    return [0, length].every(at => {
      const point = path.getPointAtLength(at), x = point.x + host.x, y = point.y + host.y, pad = 9
      return x + pad < box.left || x - pad > box.right || y + pad < box.top || y - pad > box.bottom
    })
  })()`))
  assert.deepEqual((await gutters()).positions, wideGutters.positions, 'Keyboard reading leaves original card positions fixed')
  await capture('focus-message-keyboard-dark.png', 'Keyboard preview shows per-direction counts for the original message participants')
  await read(`(() => {
    const observer = new MutationObserver(() => {
      const menu = document.querySelector(${JSON.stringify(menu)})
      if (!menu) return
      observer.disconnect()
      requestAnimationFrame(() => {
        const motion = menu.getAnimations().find(animation => animation.animationName === 'menu-in')
        if (!motion) return
        motion.pause()
        motion.currentTime = motion.effect.getTiming().duration * .35
        window.focusTicketOpening = motion
      })
    })
    observer.observe(document.body, {childList:true,subtree:true})
  })()`)
  await hover(goal('working'))
  const first = await expectMenu(['release-data', 'outliers'])
  await until('the real Ticket preview entry animation is paused mid-flight', () =>
    read('window.focusTicketOpening?.playState === "paused"'))
  await capture('focus-tickets-opening-dark.png', 'The real Ticket pointer disclosure at an intermediate opening frame')
  await read('window.focusTicketOpening.finish(); delete window.focusTicketOpening')
  await capture('focus-tickets-hover-dark.png', 'Hover opens the selected Agent’s two Ticket titles and their locations in the full Goal DAG')
  await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await until('Escape closes the focused Ticket preview', () => read(`!document.querySelector(${JSON.stringify(menu)})`))

  win.setContentSize(1080, 900)
  await settle()
  await read('window.unifiedFocusProof.theme("light")')
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await click(card('coverage'))
  await until('selection change reverses the message edge scope', async () => (await inspectMessage())?.from === 'coverage')
  const narrowEdge = await inspectMessage()
  expectDirectionalInk(narrowEdge)
  const narrowGutters = await gutters()
  expectGutters(narrowGutters)
  assert.ok(narrowGutters.row && narrowGutters.column, 'Narrow Cards exercise real neighboring rows and columns')
  result.gutters = { wide: { row: wideGutters.row, column: wideGutters.column, group: wideGutters.group },
    narrow: { row: narrowGutters.row, column: narrowGutters.column, group: narrowGutters.group } }
  result.statusHeadings = { wide: wideGutters.headings, narrow: narrowGutters.headings }
  await capture('focus-card-relations-narrow-light.png', 'Narrow light Focus Cards retain independent creation and communication lines')
  await read(`document.querySelector(${JSON.stringify(goal('coverage'))}).focus()`)
  const second = await expectMenu(['coverage-data'])
  assert.ok(second.paneWidth < first.paneWidth && second.paneWidth <= 440, 'The actual split Focus pane has room for the Ticket preview at narrow density')
  await capture('focus-tickets-keyboard-narrow-light.png', 'Keyboard opens the second Agent’s one Ticket and the same full DAG in the narrow pane')
  await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await until('keyboard preview closes before switching to List', () => read(`!document.querySelector(${JSON.stringify(menu)})`))
  await taskLayoutControls({ read, until, click }).choose('list')
  await read('window.cardRelationsProof.withIncompletePlan()')
  await until('List exposes the partial Ticket count', () =>
    read(`document.querySelector(${JSON.stringify(goal('working'))})?.textContent.includes('2+')`))
  await settle()
  const listUnits = await read(`[${JSON.stringify(goal('working'))}, ${JSON.stringify(goal('coverage'))}].map(selector => {
    const button = document.querySelector(selector)
    const mark = button.querySelector('[data-semantic-icon="object.goal-ticket"]')
    const row = button.closest('[data-focus-card-key]')
    const title = row.querySelector('.focus-context--list').getBoundingClientRect()
    const box = button.getBoundingClientRect()
    return { label: button.getAttribute('aria-label'), value: button.textContent,
      ink: mark?.getBBox().width, fits: title.right <= box.left && box.right <= row.getBoundingClientRect().right,
      hit: button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)) }
  })`)
  for (const [index, unit] of listUnits.entries()) {
    assert.equal(unit.value, `2·${2 - index}+`)
    assert.ok(unit.ink > 0 && unit.fits && unit.hit, JSON.stringify(unit))
    assert.match(unit.label, /total unconfirmed/)
  }
  result.listUnits = listUnits
  await capture('focus-ticket-list-light.png', 'Narrow List with separate Goal and partially confirmed Ticket counts')
  assert.deepEqual(await read('window.taskLayoutProof.topology()'), before)
  result.relations = { counts, edge, narrowEdge, first, second, reads: await read('window.cardRelationsProof.reads()'),
    coordinatorReads: await read('window.cardRelationsProof.coordinatorReads()'), preservedTopologyAndDrafts: true }
  result.passed = true
}
