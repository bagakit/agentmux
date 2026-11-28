const assert = require('node:assert/strict')
const { focus } = require('./task-layout-controls.cjs')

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
    return {
      from: JSON.parse(path.dataset.focusMessageFrom)[1], to: JSON.parse(path.dataset.focusMessageTo)[1],
      reverse: path.hasAttribute('marker-start'), forward: path.hasAttribute('marker-end'), dash: style.strokeDasharray,
      label: edge.getAttribute('aria-label'), creation: !!document.querySelector('[data-focus-creation-from]'),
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
  assert.match(edge.label, /核对发布版本与业务数据 → 补齐周报的渠道覆盖率 · 2 observed messages/)
  assert.match(edge.label, /补齐周报的渠道覆盖率 → 核对发布版本与业务数据 · 1 observed message/)
  const reads = await read('window.cardRelationsProof.reads()')
  assert.deepEqual(reads, [{ hostId: 'local', agentSessionId: 'working', options: { latest: true, limit: 50 } }])
  assert.ok(await read('window.cardRelationsProof.coordinatorReads()') <= 1, 'An original Runtime witness avoids repeated Coordinator lookups')
  await capture('focus-card-relations-dark.png', 'Wide dark Focus Cards with one message edge sharing its endpoints with a creation edge')
  await read(`document.querySelector(${JSON.stringify(message)}).focus()`)
  await until('keyboard exposes message direction and counts', () =>
    read(`[...document.querySelectorAll('[role=tooltip]')].some(node => node.textContent.includes('2 observed messages'))`))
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
  await capture('focus-card-relations-narrow-light.png', 'Narrow light Focus Cards retain independent creation and communication lines')
  await read(`document.querySelector(${JSON.stringify(goal('coverage'))}).focus()`)
  const second = await expectMenu(['coverage-data'])
  assert.ok(second.paneWidth < first.paneWidth && second.paneWidth <= 440, 'The actual split Focus pane has room for the Ticket preview at narrow density')
  await capture('focus-tickets-keyboard-narrow-light.png', 'Keyboard opens the second Agent’s one Ticket and the same full DAG in the narrow pane')
  assert.deepEqual(await read('window.taskLayoutProof.topology()'), before)
  result.relations = { counts, edge, first, second, reads: await read('window.cardRelationsProof.reads()'),
    coordinatorReads: await read('window.cardRelationsProof.coordinatorReads()'), preservedTopologyAndDrafts: true }
  result.passed = true
}
