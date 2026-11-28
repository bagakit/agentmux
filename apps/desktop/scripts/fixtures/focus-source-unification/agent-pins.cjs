const assert = require('node:assert/strict')
const { focus, taskLayoutControls } = require('./task-layout-controls.cjs')

const pinned = focus + ' section[data-focus-pin-group]'
const cardButton = 'button.focus-context[data-session-id]'
const ordinary = 'section[data-bucket] .focus-context-group__cards ' + cardButton
const task = id => focus + ` ${ordinary}[data-session-id=${JSON.stringify(id)}]`
const projectTask = (project, id) => focus + ` [data-project-group-key='${JSON.stringify(['local', project])}'] ${ordinary}[data-session-id=${JSON.stringify(id)}]`
const workface = '.global-session-workspace'
const menuItem = '.focus-context-menu [role="menuitem"]'
const pinModes = { unpinned: 'Unpinned', both: 'Pinned and in list', 'pinned-only': 'Pinned only' }
const modeGroup = '.focus-context-menu [role="group"][aria-label="Pin mode"]'
const modeChoice = mode => modeGroup + ` [role="menuitemradio"][aria-label=${JSON.stringify(pinModes[mode])}]`
const search = focus + ' input[aria-label="Search contexts"]'
const exactPins = [
  JSON.stringify(['host', 'local', 'working']),
  JSON.stringify(['runtime', 'original-other-runtime', 'working']),
  JSON.stringify(['host', 'local', 'interrupted']),
]

// Runs in Chromium. Text ranges follow the original Agent's copy through both layouts.
function measureCard(button, name, recap) {
  const card = button.closest('.focus-context-card[data-focus-agent-pin]'), group = card.closest('[data-focus-pin-group]'), list = card.closest('.focus-context-group__cards')
  const project = group.closest('[data-lane-id]')
  const box = node => {
    if (!node?.getClientRects().length) return null
    const {left, right, top, bottom, width, height} = node.getBoundingClientRect()
    return {left, right, top, bottom, width, height}
  }
  function visibleText(root, expected) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const text = walker.currentNode
      if (text.textContent.trim() !== expected || getComputedStyle(text.parentElement).visibility !== 'visible') continue
      const range = document.createRange()
      range.selectNodeContents(text)
      const lines = Array.from(range.getClientRects()).filter(rect => rect.width && rect.height)
      if (!lines.length) continue
      // A single baseline can have several Range rectangles (fallback glyphs or an ellipsis).
      const baselines = []
      for (const rect of lines) {
        const middle = rect.top + rect.height / 2
        if (!baselines.some(interval => middle >= interval.top && middle <= interval.bottom)) baselines.push(rect)
      }
      const line = lines[0]
      let left = Math.max(line.left, button.getBoundingClientRect().left)
      let right = Math.min(line.right, button.getBoundingClientRect().right)
      for (let node = text.parentElement; node && root.contains(node); node = node.parentElement) {
        if (getComputedStyle(node).overflowX === 'visible') continue
        const rect = node.getBoundingClientRect()
        left = Math.max(left, rect.left)
        right = Math.min(right, rect.right)
      }
      range.setEnd(text, Math.min(4, text.length))
      return {lines: baselines.length, visibleWidth: right - left, prefixWidth: range.getBoundingClientRect().width,
        top: line.top, bottom: line.bottom}
    }
    return null
  }
  const header = Array.from(group.querySelectorAll('header, h1, h2, h3, h4, h5, h6, [role="heading"]'))
    .find(node => /Pinned/.test(node.innerText) && box(node)?.height > 0)
  const device = card.querySelector('[data-focus-device]')
  const peer = project.querySelector('section[data-bucket] :is(header,h2,h3,h4,[role="heading"])')
  const siblings = Array.from(group.querySelectorAll('[data-focus-agent-pin]'), pin => ({
    key: pin.dataset.focusAgentPin, mode: pin.dataset.pinMode, sameList: pin.parentElement === list, ...box(pin),
  }))
  const remove = card.querySelector('button[aria-label^="Unpin "]')
  const mark = card.querySelector('[data-focus-state-icon]')
  const removeRect = box(remove)
  const target = removeRect && document.elementFromPoint(removeRect.left + removeRect.width / 2, removeRect.top + removeRect.height / 2)
  return {native: button.hasAttribute('data-focus-scan-card') && !button.matches('.focus-context--list') &&
      Boolean(button.querySelector('.focus-context__identity strong') && button.querySelector('.focus-context__scan-meta') &&
        button.querySelector('.focus-context__recap') && card.querySelector('[data-focus-card-footer]')),
    host: card.dataset.focusAgentHost, session: card.dataset.focusAgentSession, presentation: card.dataset.focusPresentationSession,
    removeHit: remove?.contains(target), box: box(card), open: box(button), remove: box(remove), group: box(group), heading: header?.innerText,
    headingBox: box(header), peer: box(peer), list: box(list), siblings, title: visibleText(button, name),
    recap: visibleText(button, recap), state: mark?.dataset.focusStateIcon, stateBox: box(mark),
    text: button.innerText.trim(), ports: [...card.querySelectorAll('[data-focus-creation-port]')].map(port => ({direction: port.dataset.focusCreationPort, box: box(port)})),
    interruption: box(card.querySelector('.focus-context__recovery-route')), device: device && {id: device.dataset.focusDevice, label: device.title, box: box(device)},
    description: [button.getAttribute('aria-label'), button.getAttribute('aria-description')].filter(Boolean).join(' · ')}
}

module.exports = async function exerciseAgentPins({ win, read, until, settle, click, capture, result, restoreOnly, spacingOnly }) {
  const renderer = win.webContents.debugger
  const layouts = taskLayoutControls({ read, until, click })
  const query = selector => `document.querySelector(${JSON.stringify(selector)})`
  const shortcut = key => pinned + ` .focus-context-card[data-focus-agent-pin=${JSON.stringify(key)}] ${cardButton}`
  const pinEntries = () => read(`Array.from(document.querySelectorAll(${JSON.stringify(pinned + ' [data-focus-agent-pin]')})).map(entry => {
    const open = entry.querySelector(${JSON.stringify(cardButton)})
    const name = open?.querySelector('strong')?.textContent ?? entry.querySelector('button[aria-label^="Unpin "]')?.getAttribute('aria-label').slice(6).split(' from ')[0]
    return {name, detail: entry.innerText, actionable: Boolean(open),
      scope: entry.closest('[data-focus-pin-group]').dataset.focusPinGroup, inGroup: Boolean(entry.closest('.focus-project-lanes__track'))}
  })`)
  const workfaceDraft = () => read(`${query(workface + ' [data-owner-tab="ordinary-tab"][data-owner-region="ordinary-region"] textarea')}?.value`)
  const selected = () => read('window.agentPinsProof.selection()')
  const graph = () => read('window.agentPinsProof.readGraph()')
  const rowCount = () => read(`document.querySelectorAll(${JSON.stringify(focus + ' ' + ordinary)}).length`)
  const shown = selector => read(`Boolean(${query(selector)}?.getClientRects().length)`)
  const key = async (value, code, virtualKeyCode, modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp']) await renderer.sendCommand('Input.dispatchKeyEvent', {
      type, key: value, code, modifiers, windowsVirtualKeyCode: virtualKeyCode, nativeVirtualKeyCode: virtualKeyCode,
      ...(type === 'keyDown' && value === 'Enter' ? {text: '\r'} : {}),
    })
    await settle()
  }
  const frame = async (file, caption) => {
    if (/^(priority-(cards|list)|connected-)/.test(file)) {
      const point = await read(`(() => {
        const rect = ${query(workface + ' textarea')}.getBoundingClientRect()
        return {x:rect.x + rect.width / 2, y:rect.y + rect.height / 2}
      })()`)
      await renderer.sendCommand('Input.dispatchMouseEvent', {type:'mouseMoved', ...point})
      if (await shown('.focus-chat-mote-menu[data-state="open"]')) await key('Escape', 'Escape', 27)
      await until('the workface and Pinned group are clear of unrelated menus', () => read(`![...document.querySelectorAll('[role=menu]')].some(node => node.getClientRects().length)`))
    }
    assert.ok(await read('document.documentElement.scrollWidth <= innerWidth + 1'), 'Pinned layout fits the actual window')
    await capture(file + '.png', caption)
  }
  const placementMarks = new Map()
  async function assertPlacementMark(control, mode) {
    const geometry = await read(`(() => {
      const element = ${control}
      const owner = element.querySelector('button[aria-label^="Unpin "]') ?? element
      const svg = owner.querySelector('[data-focus-pin-mark]')
      if (!svg?.getClientRects().length) return null
      const href = svg.querySelector('use')?.getAttribute('href')
      const symbol = href?.startsWith('#') && svg.ownerDocument.getElementById(href.slice(1))
      if (!symbol) return null
      return {name: svg.dataset.semanticIcon, drawing: Array.from(symbol.querySelectorAll('path, circle, polyline, polygon, line, rect, ellipse'), node =>
        [node.localName, ...Array.from(node.attributes, attr => [attr.name, attr.value])])}
    })()`)
    assert.ok(geometry?.drawing.length, `Visible placement mark for ${mode}`)
    assert.equal(geometry.name, mode === 'both' ? 'action.pin' : 'object.focus-pinned-only')
    if (placementMarks.has(mode)) assert.deepEqual(geometry.drawing, placementMarks.get(mode), `Same ${mode} shape in menu, settings and row`)
    else placementMarks.set(mode, geometry.drawing)
    if (placementMarks.size === 2) assert.notDeepEqual(placementMarks.get('both'), placementMarks.get('pinned-only'), 'Each pin placement uses a distinct silhouette')
  }
  async function taskMenu(row, keyboard = false) {
    if (keyboard) {
      await read(`${query(row)}.focus()`)
      await key('F10', 'F10', 121, 8)
    } else {
      const point = await read(`(() => {
        const button = ${query(row)}
        button.scrollIntoView({block:'nearest'})
        const rect = button.getBoundingClientRect()
        const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
        return {x, y, hit: button.contains(document.elementFromPoint(x, y))}
      })()`)
      assert.ok(point.hit, 'The original Agent receives the right click')
      for (const type of ['mousePressed', 'mouseReleased']) await renderer.sendCommand('Input.dispatchMouseEvent', {type, x:point.x, y:point.y, button:'right', clickCount:1})
    }
    await until('the Agent shows the pin choices in its first menu', () => shown(modeGroup))
    const choices = await read(`[...${query(modeGroup)}.querySelectorAll('[role="menuitemradio"]')].map(item => {
      const rect = item.getBoundingClientRect(), icon = item.querySelector('svg'), style = getComputedStyle(item)
      const canvas = document.createElement('canvas').getContext('2d')
      canvas.fillStyle = style.backgroundColor
      canvas.fillRect(0, 0, 1, 1)
      return { fillAlpha:canvas.getImageData(0, 0, 1, 1).data[3], shadow:style.boxShadow, name:item.getAttribute('aria-label'), checked:item.getAttribute('aria-checked'), x:rect.x, y:rect.y, right:rect.right,
        artwork: Boolean(icon?.getBoundingClientRect().width && icon.querySelector('use')?.getBBox().width) }
    })`)
    assert.deepEqual(choices.map(item => item.name), Object.values(pinModes), 'All three named modes appear in the original Agent menu')
    assert.ok(choices.every((item, index) => item.artwork && Math.abs(item.y - choices[0].y) <= 1 &&
      (!index || item.x >= choices[index - 1].right - 1)), 'Each mode has a painted icon in the same horizontal row')
    const checked = choices.filter(choice => choice.checked === 'true')
    assert.equal(checked.length, 1, 'The menu marks exactly one current placement')
    assert.ok(checked[0].fillAlpha > 0 && /0px 0px 0px 1px inset/.test(checked[0].shadow) &&
      choices.filter(choice => choice.checked === 'false').every(choice => choice.shadow !== checked[0].shadow),
      `The current mode has a painted fill and an even selection outline: ${JSON.stringify(choices)}`)
    await assertPlacementMark(query(modeChoice('both')), 'both')
    await assertPlacementMark(query(modeChoice('pinned-only')), 'pinned-only')
    return Object.keys(pinModes).find(mode => pinModes[mode] === checked[0].name)
  }
  let newPinDefault = 'both'
  result.pinMenu = []
  async function choosePin(next, keyboard = false, {activate = 'Enter', screenshot} = {}) {
    const choice = modeChoice(next)
    const checked = await read(`${query(modeGroup)}.querySelector('[aria-checked="true"]').getAttribute('aria-label')`)
    const hint = pinModes[next] + (checked === pinModes.unpinned && next === newPinDefault ? ' (Default)' : '')
    if (keyboard) {
      const focused = () => read(`${query(modeGroup)}?.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null`)
      const menuSize = await read(`${query('.focus-context-menu')}.querySelectorAll('[role^="menuitem"]').length`)
      for (let index = 0; !await focused() && index <= menuSize; index++) await key('ArrowDown', 'ArrowDown', 40)
      assert.equal(await focused(), checked === pinModes.unpinned ? pinModes[newPinDefault] : checked,
        'Entering the mode row focuses the current placement or the configured new-pin default')
      const names = Object.values(pinModes)
      const initial = names.indexOf(await focused()), target = names.indexOf(pinModes[next])
      assert.ok(initial >= 0, 'Down-arrow navigation reaches the mode row from the keyboard-opened Agent menu')
      for (let index = initial; index !== target; index += Math.sign(target - initial)) {
        const right = index < target
        await key(right ? 'ArrowRight' : 'ArrowLeft', right ? 'ArrowRight' : 'ArrowLeft', right ? 39 : 37)
        assert.equal(await focused(), names[index + (right ? 1 : -1)], 'Horizontal arrows focus the adjacent named icon')
      }
    } else {
      const point = await read(`(() => { const item = ${query(choice)}; item.scrollIntoView({block:'nearest'}); const box = item.getBoundingClientRect(); return {x:box.x + box.width / 2, y:box.y + box.height / 2} })()`)
      await renderer.sendCommand('Input.dispatchMouseEvent', {type:'mouseMoved', ...point})
    }
    await until('pointer or keyboard exposes the pin mode’s explanation', () => read(`(() => {
      const item = ${query(choice)}, label = ${query(modeGroup)}.querySelector('.workbench-menu-row__label-text')
      const tooltip = document.getElementById(item.getAttribute('aria-describedby'))
      return label?.textContent === 'Pin mode' && tooltip?.textContent === ${JSON.stringify(hint)} &&
        getComputedStyle(tooltip).visibility === 'visible' && tooltip.getBoundingClientRect().width > 0
    })()`))
    if (screenshot) await frame(screenshot, `The ${keyboard ? 'keyboard-focused' : 'hovered'} mode displays its explanation in the horizontal Agent menu`)
    if (keyboard) await key(...(activate === 'Space' ? [' ', 'Space', 32] : ['Enter', 'Enter', 13]))
    else await click(choice)
    await until('selecting the pin mode closes the original menu', () => read(`!${query('.focus-context-menu')}`))
    result.pinMenu.push({from:checked, to:pinModes[next], input:keyboard ? activate : 'pointer', hint})
  }
  async function pinMode(row, { current, next, keyboard = false, screenshot, activate }) {
    assert.equal(await taskMenu(row, keyboard), current)
    await choosePin(next, keyboard, {activate, screenshot})
  }
  async function chooseRename() {
    await read(`Array.from(document.querySelectorAll(${JSON.stringify(menuItem)})).find(item => item.textContent.trim() === 'Rename Agent').dataset.agentPinsFixtureAction = ''`)
    await click('[data-agent-pins-fixture-action]')
  }
  async function changeDefaultToOnly() {
    const settings = 'button[aria-label="Settings"]'
    await click(settings)
    const input = 'input[aria-label="Search settings"]'
    await until('the actual Settings search opens', () => shown(input))
    await read(`${query(input)}.focus()`)
    await renderer.sendCommand('Input.insertText', {text: 'Default Agent pin placement'})
    const target = '[data-settings-search-result="focus:default-agent-pin-mode"]'
    await until('the Focus settings field is discoverable', () => shown(target))
    await click(target)
    const field = '[data-settings-pane="focus"]:not([hidden]) [data-settings-field="default-agent-pin-mode"]'
    await until('the actual Focus settings field is visible', () => shown(field))
    const radio = value => field + ` input[value="${value}"]`
    for (const mode of ['both', 'pinned-only']) await assertPlacementMark(`${query(radio(mode))}.closest('label')`, mode)
    assert.ok(await read(`${query(radio('both'))}.checked`), 'New installations start with both placements')
    await click(field + ' label:has(input[value="pinned-only"])')
    await frame('new-pin-default-light', 'Focus settings show the selected default and explain when it applies')
    const save = '[data-settings-pane="focus"] [data-settings-save-bar] button'
    await click(save)
    await until('the Focus settings owner acknowledges the change', () => read(`${query(save)}.disabled && ${query(save)}.parentElement.textContent.includes('Changes saved')`))
    await click(settings)
    await until('Settings returns to the same Focus board', () => shown(search))
    newPinDefault = 'pinned-only'
  }

  async function pinControl(name, control, keyboard = false) {
    const selector = await read(`(() => {
      const entry = Array.from(document.querySelectorAll(${JSON.stringify(pinned + ' [data-focus-agent-pin]')}))
        .find(item => item.querySelector('button[aria-label^="Unpin "]')?.getAttribute('aria-label').startsWith(${JSON.stringify('Unpin ' + name + ' from ')}))
      const button = entry?.querySelector(${JSON.stringify(control)})
      if (!button) return null
      button.dataset.agentPinsFixtureControl = ''
      return '[data-agent-pins-fixture-control]'
    })()`)
    assert.ok(selector, `The original shortcut exposes ${control}`)
    if (keyboard) {
      await read(`${query(selector)}.focus()`)
      await key('Enter', 'Enter', 13)
    } else await click(selector)
    await read(`${query(selector)}?.removeAttribute('data-agent-pins-fixture-control')`)
  }
  async function filter(text) {
    await read(`${query(search)}.focus(); ${query(search)}.select()`)
    if (text) await renderer.sendCommand('Input.insertText', { text })
    else await key('Backspace', 'Backspace', 8)
    await settle()
  }

  async function assertSearchOption(selector) {
    await key('ArrowDown', 'ArrowDown', 40)
    await until('keyboard search resolves one exact visible presentation', () => read(`(() => {
      const id = ${query(search)}.getAttribute('aria-activedescendant')
      if (!id) return false
      const matches = document.querySelectorAll('#' + CSS.escape(id))
      return matches.length === 1 && matches[0] === ${query(selector)} && matches[0].dataset.searchActive === 'true'
    })()`))
  }

  async function assertLocalReveal(selector) {
    const expected = {hostId: 'local', agentSessionId: 'working', presentationSessionId: 'working'}
    await read("window.agentPinsProof.reveal('local', 'working')")
    await until('the Desktop observes the single original visible Agent after reveal', async () => {
      const {pending, observation} = await read('window.agentPinsProof.revealObservation()')
      return pending === false && observation?.state === 'visible' && observation.hostId === expected.hostId &&
        observation.agentSessionId === expected.agentSessionId && observation.presentationSessionId === expected.presentationSessionId
    })
    assert.ok(await read(`${query(selector)}.closest('[data-focus-agent-selected="true"]') !== null`))
    await read('window.agentPinsProof.clearReveal()')
    await settle()
  }

  await until('the local and Source Agents are visible', () => read(`window.agentPinsProof && !!${query(task('working'))} && Array.from(document.querySelectorAll(${JSON.stringify(focus + ' strong')})).some(name => name.textContent === window.unifiedFocusProof.foreignName)`))
  const { localName, foreignName } = await read('({localName:window.unifiedFocusProof.localName, foreignName:window.unifiedFocusProof.foreignName})')
  const archiveTask = projectTask('original-archive', 'interrupted')
  const siblingTask = projectTask('ordinary-analysis', 'interrupted')
  const otherProjectName = await read(`${query(siblingTask)}?.querySelector('strong')?.textContent`)
  assert.ok(otherProjectName)
  const names = [localName, foreignName, otherProjectName]
  const foreignTask = task(await read("JSON.stringify(['source-agent', window.unifiedFocusProof.foreignRuntime, 'working'])"))
  const [localPin, sourcePin, archivePin] = exactPins.map(shortcut)
  const [foreignReply, foreignInput, localReply] = await read('[window.unifiedFocusProof.foreignReply, window.unifiedFocusProof.foreignInput, window.unifiedFocusProof.localReply]')
  const archiveReply = '原始分析内容与恢复位置仍然保留。'
  function originalCard(button) {
    const slot = button.closest('[data-focus-card-key]')
    const header = button.querySelector('.focus-context__identity')
    const detail = button.querySelector('.focus-context__detail')
    const metrics = node => {
      const css = getComputedStyle(node)
      return [css.fontSize, css.lineHeight]
    }
    return {session:button.dataset.sessionId, state:button.dataset.state, bucket:button.dataset.bucket,
      name:header.querySelector('strong').textContent, stateIcon:slot.querySelector('[data-focus-state-icon]').dataset.focusStateIcon,
      recap:detail.querySelector('.focus-context__recap').textContent, titleStyle:metrics(header.querySelector('strong')), recapStyle:metrics(detail),
      replyLines:getComputedStyle(detail.querySelector('.markdown-excerpt')).webkitLineClamp,
      footer:Boolean(slot.querySelector('[data-focus-card-footer]'))}
  }
  async function pinnedCard(selector, name, recap, mode = 'pinned-only') {
    const button = query(selector)
    await read(`${button}.closest('[data-focus-agent-pin]').scrollIntoView({block:'center'})`)
    if (mode === 'pinned-only') await until('the pinned card renders its original recap', () => read(`${button}.innerText.includes(${JSON.stringify(recap)})`))
    const facts = await read(`(${measureCard})(${button}, ${JSON.stringify(name)}, ${JSON.stringify(recap)})`)
    assert.match(facts.heading ?? '', /^Pinned\s*\d+$/, 'Pinned has its own visible section heading and count')
    assert.equal(Number(facts.heading.match(/\d+/)[0]), facts.siblings.length, 'Pinned counts the cards in this group')
    assert.ok(facts.headingBox.bottom <= facts.list.top + 1, 'The Pinned heading sits above its cards')
    assert.ok(facts.siblings.every(item => item.sameList), 'Both placements share the same card list')
    assert.ok(facts.remove?.width && facts.remove.height && facts.removeHit && facts.remove.right <= facts.box.right + 1,
      `The separate unpin button receives its center hit inside the card: ${JSON.stringify(facts)}`)
    assert.ok(facts.stateBox?.width > 0 && facts.stateBox.height > 0, 'The card retains its state mark')
    assert.ok(facts.title?.visibleWidth >= facts.title?.prefixWidth && facts.title.prefixWidth > 0, 'The original Agent name is legible')
    if (mode === 'both') {
      assert.equal(facts.text, name, 'An ordinary pin shows only its name as visible text')
      assert.equal(facts.recap, null, 'The ordinary pin does not repeat its Agent’s recap')
      assert.ok(facts.description.includes(name) && !facts.description.includes(recap), 'The compact accessible name identifies the Agent without repeating its reply')
      assert.equal(facts.title.lines, 1)
      const midline = (facts.title.top + facts.title.bottom) / 2
      const boxes = [facts.stateBox, facts.remove, ...facts.ports.map(port => port.box)]
      assert.ok(boxes.every(box => box?.width && box.height && Math.abs(box.top + box.height / 2 - midline) <= 4),
        `State, name, creation endpoints and Unpin occupy a single line: ${JSON.stringify(facts)}`)
      assert.ok(facts.box.height <= Math.max(facts.remove.height, facts.title.bottom - facts.title.top) + 14,
        `The entire ordinary pin fits its single line, including in a mixed-height grid: ${facts.box.height}`)
      return facts
    }
    assert.ok(facts.native, 'Pin Only renders the original scan card, metadata, recap and footer')
    assert.ok(facts.recap?.visibleWidth >= facts.recap?.prefixWidth && facts.recap.prefixWidth > 0,
      `The original recap remains legible: ${JSON.stringify(facts.recap)}`)
    assert.ok(facts.recap.top > facts.title.top + 4, 'The original recap sits below the card title')
    assert.ok(facts.recap.bottom <= facts.box.bottom + 1, 'The recap fits within the card')
    return facts
  }
  function measureStatusFooter(button) {
    const slot = button.closest('[data-focus-card-key]')
    const header = button.querySelector('.focus-context__identity')
    const footer = slot.querySelector('[data-focus-card-footer]')
    const trigger = slot.querySelector('.focus-goal__trigger')
    const box = node => {
      if (!node?.getClientRects().length) return null
      const {x, y, width, height} = node.getBoundingClientRect()
      const origin = slot.getBoundingClientRect()
      return {left:x-origin.x, top:y-origin.y, width, height, right:x+width-origin.x, bottom:y+height-origin.y}
    }
    const time = header?.querySelector('time')
    const title = header?.querySelector('strong')
    const goalHit = trigger && (() => {
      const rect = trigger.getBoundingClientRect()
      return trigger.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
    })()
    return {
      card: box(slot), header: box(header), title: box(title), titleText: title?.textContent,
      clock: box(time), clockText: time?.textContent, clockDatum: time?.dateTime, ageLabel: time?.title,
      detail: box(button.querySelector('.focus-context__detail')), recap: button.querySelector('.focus-context__recap')?.textContent,
      footer: box(footer), state: box(footer?.querySelector('[data-focus-state-icon]')),
      headerState: Boolean(header?.querySelector('[data-focus-state-icon]')),
      trigger: box(trigger), goalCount: trigger?.querySelector('.focus-goal__count')?.textContent,
      goalInFooter: Boolean(footer?.contains(trigger)), goalHit, goalInsideOpen: Boolean(button.contains(trigger)),
      creation: box(footer?.querySelector('[data-focus-creation-port]')),
      pin: box(footer?.querySelector('button[aria-label^="Unpin "]')),
    }
  }
  async function assertStatusFooter(selector, kind, viewport, theme) {
    const button = query(selector)
    await read(`window.unifiedFocusProof.theme(${JSON.stringify(theme)}); window.agentPinsProof.setFooterGoals(false); ${button}.scrollIntoView({block:'center'})`)
    await until('the same original example has its long name and original recap', () =>
      read(`${button}.querySelector('strong')?.textContent.endsWith('异常指标') && ${button}.innerText.includes(window.unifiedFocusProof.localReply)`))
    await until('the real history reader supplies the original creation endpoint', () =>
      read(`Boolean(${button}.closest('[data-focus-card-key]').querySelector('[data-focus-creation-port="incoming"]'))`))
    await settle()
    const sample = () => read(`(${measureStatusFooter})(${button})`)
    const without = await sample()
    await read('window.agentPinsProof.setFooterGoals(true)')
    await until('the production card reflects three exact confirmed Goal relations', () => read(`${button}.closest('[data-focus-card-key]').querySelector('.focus-goal__count')?.textContent === '3'`))
    await settle()
    const withGoals = await sample()
    assert.equal(without.trigger, null, 'The card reserves no empty action without Goals')
    for (const part of ['title', 'clock', 'detail']) assert.deepEqual(withGoals[part], without[part],
      `Adding three Goals cannot take any ${part} width or move its position`)
    assert.ok(withGoals.title?.width > 0 && withGoals.title.right <= withGoals.clock?.left &&
      withGoals.clock?.width > 0 && withGoals.clockDatum && withGoals.ageLabel.includes('Last activity'),
    `The title and original activity clock are legible on their own line: ${JSON.stringify(withGoals)}`)
    assert.equal(withGoals.clockDatum, without.clockDatum)
    assert.equal(withGoals.recap, without.recap)
    assert.ok(withGoals.detail?.height > 0 && withGoals.detail.bottom <= withGoals.footer?.top + 1, 'The original reply remains above the existing status line')
    assert.equal(withGoals.headerState, false, 'The header has no competing state mark')
    assert.ok(withGoals.goalInFooter && withGoals.goalHit && !withGoals.goalInsideOpen, 'The Goal action has a separate visible hit area in the footer')
    assert.ok(withGoals.state?.width > 0 && withGoals.state.right <= withGoals.trigger.left,
      'Status precedes actions on the bottom line')
    assert.ok(withGoals.creation?.width > 0 && withGoals.creation.left >= withGoals.trigger.right,
      `The original creation endpoint remains after the Goal control: ${JSON.stringify(withGoals)}`)
    if (kind === 'pin-only') assert.ok(withGoals.pin?.width > 0 && withGoals.pin.left >= withGoals.trigger.right,
      'Pin Only keeps its independent Pin action on the same footer')
    await frame(`status-footer-${kind}-${viewport}-${theme}`, 'The original title, clock, recap and status line with three Goals')
    result.statusFooter.push({kind, viewport, theme, without, withGoals})
  }
  async function assertMixedPriority(size) {
    const card = await pinnedCard(sourcePin, foreignName, foreignReply)
    assert.deepEqual(card.siblings.map(item => item.key), [exactPins[1], exactPins[0]], 'Priority cards precede ordinary pins')
    assert.equal(card.device?.id, 'analysis-device', 'The original Source execution device remains identifiable')
    assert.ok(card.device.box?.width > 0)
    assert.match(card.device.label, /Analysis workstation.*Connection unconfirmed/, 'The original device name and connection remain discoverable')
    const [priority, ordinary] = card.siblings
    assert.deepEqual([priority.mode, ordinary.mode], ['pinned-only', 'both'])
    const local = await pinnedCard(localPin, localName, localReply, 'both')
    assert.deepEqual(local.ports.map(mark => mark.direction), ['incoming'], 'The compact shortcut shows its original creation direction')
    assert.ok(local.box.height < card.box.height, 'Ordinary pins reserve less vertical space than a full Pin Only card')
    assert.equal(local.session, 'working')
    assert.equal(local.host, 'local')
    assert.notEqual(local.presentation, card.presentation, 'Source and local same-SID cards retain their own presentation')
    assert.ok(ordinary.width < priority.width, 'The short local pin occupies less width than the full Source card')
    assert.ok(card.peer?.height > 0 && card.headingBox.top < card.peer.top &&
      Math.abs(card.headingBox.left - card.peer.left) <= 12, 'Pinned precedes the task buckets at the same indentation')
    const spacing = size === 'wide' ? ordinary.left - priority.right : ordinary.top - priority.bottom
    if (size === 'wide') {
      assert.ok(Math.abs(priority.top - ordinary.top) <= 2,
        `Two pin placements fit side by side on a wide project: ${JSON.stringify(card.siblings)}`)
    } else {
      assert.ok(Math.abs(ordinary.left - priority.left) <= 2,
        `Narrow projects wrap the entire next pin: ${JSON.stringify(card.siblings)}`)
    }
    assert.ok(Math.abs(spacing - 6) < .5, `Actual ${size} Pinned spacing is ${spacing}px, expected 6px`)
    await read(`${query(sourcePin)}.closest('[data-focus-pin-group]').scrollIntoView({block:'nearest'})`)
    return {...card, shortcut: local, spacing}
  }
  // Compare painted SVG ring centers with the two *specific* interactive copies.
  async function measureConnection(from, to) {
    return read(`(() => {
      const endpoints = [${query(from)}, ${query(to)}].map((button, index) => {
        const slot = button.closest('[data-focus-card-key]')
        const direction = index === 0 ? 'outgoing' : 'incoming'
        const key = slot.dataset.focusCardKey
        const mark = slot.querySelector('[data-focus-creation-port="' + direction + '"]')
        const ring = document.querySelector('[data-focus-creation-ring-card=' + CSS.escape(key) + '][data-focus-creation-ring="' + direction + '"]')
        const badge = mark?.getBoundingClientRect(), svg = ring?.ownerSVGElement.getBoundingClientRect()
        const distance = badge && svg ? Math.hypot(badge.x + badge.width / 2 - svg.x - ring.cx.baseVal.value,
          badge.y + badge.height / 2 - svg.y - ring.cy.baseVal.value) : null
        return {key, direction, pin: slot.dataset.pinMode ?? null, mark: badge?.toJSON(), distance}
      })
      const lines = [...document.querySelectorAll('.focus-creation-line')].filter(line => line.dataset.focusCreationFrom === endpoints[0].key &&
        line.dataset.focusCreationTo === endpoints[1].key && line.getTotalLength() > 0)
      return {endpoints, lines: lines.length}
    })()`)
  }
  async function assertConnection(layout, placement, local) {
    let facts
    try {
      await until('one painted relationship connects the selected visible card and original Source', async () => {
        facts = await measureConnection(sourcePin, local)
        return facts.lines === 1 && facts.endpoints.every(end => end.distance !== null && end.distance <= 1)
      })
    } catch (error) {
      throw new Error(`${error.message} (${layout}, ${placement}): ${JSON.stringify(facts)}`)
    }
    result.pinConnections.push({layout, placement, ...facts})
    await frame(`connected-${layout}-${placement}`, `The Source creator connects to the selected ${placement} copy of its local child in ${layout}`)
  }
  const assertFinalPlacements = async () => {
    await originalPins()
    assert.ok(await shown(task('working')), 'The existing local pin stays in both places')
    assert.equal(await shown(foreignTask), false, 'The Source Agent appears only in its explicitly selected placement')
    assert.equal(await shown(archiveTask), false, 'The archived project keeps its explicit only placement')
    assert.ok(await shown(siblingTask), 'The same Agent in the other group keeps its original list row')
    for (const [entry, mode] of [[localPin, 'both'], [sourcePin, 'pinned-only'], [archivePin, 'pinned-only']]) {
      await assertPlacementMark(`${query(entry)}.closest('[data-focus-agent-pin]')`, mode)
    }
    return { local: 'both', source: 'pinned-only', archive: 'pinned-only', siblingListed: true }
  }
  const originalPins = async () => {
    await until('all original group pin shortcuts are usable', async () => {
      const entries = await pinEntries()
      return entries.length === names.length && entries.every(entry => entry.actionable && names.includes(entry.name))
    })
    const entries = await pinEntries()
    assert.ok(entries.every(entry => entry.inGroup && entry.scope.startsWith('focus:agents:')), 'Every pin is inside a confirmed group')
    assert.equal(new Set(entries.map(entry => entry.scope)).size, 2, 'Independent groups keep separate pin scopes')
    assert.ok(entries.some(entry => entry.name === otherProjectName && entry.scope === 'focus:agents:' + JSON.stringify(['local', 'original-archive'])))
  }
  const checkpoint = async (onlyKeys = []) => {
    const saved = await read('window.agentPinsProof.checkpoint()')
    assert.equal(Object.keys(saved).length, 2)
    assert.ok(!Object.hasOwn(saved, 'focus:agents'))
    assert.deepEqual(Object.values(saved).flat().sort(), exactPins.map(key => onlyKeys.includes(key) ? 'pinned-only:' + key : key).sort())
    return saved
  }
  assert.equal(await read('window.agentPinsProof.restored'), restoreOnly)
  if (restoreOnly) {
    result.placements = await assertFinalPlacements()
    result.priority = await assertMixedPriority()
    result.pins = await checkpoint(exactPins.slice(1))
    result.topology = await graph()
    result.layout = await read(`${query(focus)}.dataset.taskLayout`)
    assert.equal(result.layout, 'list')
    await frame('restored-pins', 'Restart restores three original pins, two placements and the other project’s ordinary row')
    result.passed = true
    return
  }

  if (spacingOnly) {
    assert.deepEqual(await pinEntries(), [])
    const initial = await read('window.unifiedFocusProof.facts()')
    await click(task('working'))
    await until('the same original workface is open', async () => await workfaceDraft() === initial.drafts.working)
    await pinMode(task('working'), {current:'unpinned', next:'both'})
    await pinMode(foreignTask, {current:'unpinned', next:'pinned-only'})
    result.pinConnections = []
    result.spacing = {}
    for (const [layout, theme] of [['cards', 'dark'], ['list', 'light']]) {
      win.setContentSize(1760, 900)
      await settle()
      if (layout === 'list') await layouts.choose(layout)
      await read(`window.unifiedFocusProof.theme(${JSON.stringify(theme)})`)
      const wide = await assertMixedPriority('wide')
      await frame(`pin-spacing-${layout}-wide`, 'Full Pin Only and ordinary Pin share one horizontal gap')
      await click(localPin)
      await assertConnection(layout, 'pinned', localPin)
      win.setContentSize(360, 810)
      await settle()
      const narrow = await assertMixedPriority('narrow')
      await frame(`pin-spacing-${layout}-narrow`, 'Pinned rows wrap with the same gap and preserve both card forms')
      result.spacing[layout] = { row: narrow.spacing, column: wide.spacing }
    }
    win.setContentSize(1760, 900)
    await settle()
    await layouts.choose('cards')
    await read('window.unifiedFocusProof.theme("dark")')
    for (const id of ['pin-audit', 'pin-rollout', 'pin-coverage', 'pin-charts', 'pin-weekly']) {
      await pinMode(task(id), {current:'unpinned', next:'pinned-only'})
    }
    await read(`${query(sourcePin)}.closest('[data-focus-pin-group]').scrollIntoView({block:'start'})`)
    await settle()
    const columns = await read(`(() => {
      const group = ${query(sourcePin)}.closest('[data-focus-pin-group]')
      const project = group.closest('.focus-project-lanes__track')
      const grid = project.querySelector('.focus-project-lanes__groups')
      const rects = elements => Array.from(elements, node => {
        const {x, y, width} = node.getBoundingClientRect()
        return {x, y, width}
      })
      return {pins:rects(group.querySelectorAll('[data-pin-mode="pinned-only"]')), ordinary:rects(grid.querySelectorAll('[data-focus-card-key]'))}
    })()`)
    assert.equal(columns.pins.length, 6)
    const nearly = (a, b) => Math.abs(a - b) < .5
    const [first, second, third, fourth] = columns.pins
    assert.ok(nearly(first.y, second.y) && nearly(first.y, third.y) && fourth.y > first.y,
      `Six wide full Pins occupy two rows of three: ${JSON.stringify(columns.pins)}`)
    assert.ok(columns.pins.every((card, index) => nearly(card.x, first.x + index % 3 * (first.width + 6)) && nearly(card.width, first.width)),
      `Full Pins use one grid pitch across rows: ${JSON.stringify(columns.pins)}`)
    assert.ok(columns.ordinary.length >= 3 && new Set(columns.ordinary.map(card => Math.round(card.x))).size >= 2 &&
      columns.ordinary.every(card => nearly(card.width, first.width) && [first, second, third].some(pin => nearly(pin.x, card.x))),
      `Ordinary Cards align to the same Pin columns: ${JSON.stringify(columns)}`)
    result.columns = columns
    await frame('pin-aligned-three-columns', 'Six complete Pins share two rows and three tracks with ordinary Cards')
    assert.equal(await workfaceDraft(), initial.drafts.working)
    assert.deepEqual((await read('window.unifiedFocusProof.facts()')).runs, initial.runs)
    result.passed = true
    return
  }

  assert.deepEqual(await pinEntries(), [])
  await read('window.agentPinsProof.rememberReadingPin()')
  await until('the original saved pin finds its only confirmed group', async () => (await pinEntries()).length === 1)
  assert.ok((await pinEntries())[0].inGroup)
  assert.ok(await shown(task('reading')), 'An originally stored bare pin also keeps its ordinary row')
  assert.equal(await taskMenu(task('reading'), true), 'both')
  await choosePin('unpinned')
  await until('removing the original preference leaves no hidden global shortcut', async () => (await pinEntries()).length === 0)
  assert.deepEqual(await read('window.agentPinsProof.checkpoint()'), {})
  const originalFacts = await read('window.unifiedFocusProof.facts()')
  await click(task('working'))
  await until('original local workface with its draft', async () => await workfaceDraft() === originalFacts.drafts.working)
  const localSelection = await selected()
  const originalRowCount = await rowCount()
  assert.equal(await taskMenu(task('working')), 'unpinned')
  await frame('pin-menu-cards', 'The original Cards menu exposes the specific Agent pin action')
  await choosePin('both')
  await until('the newly pinned local Agent appears', async () => (await pinEntries()).length === 1)
  assert.equal(await read(`${query(localPin)}.closest('[data-focus-agent-pin]').dataset.pinMode`), 'both',
    'Choosing the ordinary pin icon renders the exact both placement')
  await until('the ordinary task keeps the local response', () => read(`${query(task('working'))}.innerText.includes(window.unifiedFocusProof.localReply)`))
  await pinnedCard(localPin, localName, localReply, 'both')
  const originalCardFacts = await read(`(${originalCard})(${query(task('working'))})`)
  assert.deepEqual(await selected(), localSelection, 'Pinning does not select a new workface')
  assert.equal(await rowCount(), originalRowCount, 'Pinning leaves the original Task rows intact')

  result.statusFooter = []
  await read('window.agentPinsProof.useLongName(true)')
  win.setContentSize(1440, 900)
  await settle()
  const localTask = task('working')
  await assertStatusFooter(localTask, 'ordinary', 'wide', 'dark')
  const goalMenu = '.focus-goal__menu'
  const goalControl = focus + ' [data-focus-agent-selected="true"] .focus-goal__trigger'
  await click(goalControl)
  await until('pointer reaches the original three-Goal menu without opening the task', () => read(
    `${query(goalMenu)}?.querySelectorAll('[data-goal-id]').length === 3`))
  assert.deepEqual(await selected(), localSelection)
  await key('Escape', 'Escape', 27)
  await read(`${query(localTask)}.focus()`)
  await key('Tab', 'Tab', 9)
  await until('Tab reaches the same three-Goal menu from the original card', () => read(
    `${query(goalMenu)}?.querySelectorAll('[data-goal-id]').length === 3 && (${query(goalMenu)}.contains(document.activeElement) || document.activeElement === ${query(goalControl)})`))
  await frame('status-footer-keyboard', 'Keyboard focus opens the original three related Goals without selecting a new task')
  await key('Escape', 'Escape', 27)
  await until('Escape returns focus to that Goal button', () => read(`!${query(goalMenu)} && document.activeElement === ${query(goalControl)}`))
  assert.equal(await workfaceDraft(), originalFacts.drafts.working)
  result.statusFooterMenu = {pointer: true, keyboard: true, goals: 3, focusReturned: true}
  await pinMode(localPin, {current:'both', next:'pinned-only', keyboard:true})
  await until('the original local card moves to Pin Only', () => shown(localPin))
  win.setContentSize(440, 810)
  await settle()
  await assertStatusFooter(localPin, 'pin-only', 'narrow', 'light')
  await pinMode(localPin, {current:'pinned-only', next:'both', keyboard:true})
  await read('window.agentPinsProof.setFooterGoals(false); window.agentPinsProof.useLongName(false)')
  win.setContentSize(1100, 850)
  await settle()

  await layouts.choose('list')
  assert.equal(await taskMenu(foreignTask, true), 'unpinned', 'A same-SID Agent on another Runtime remains independently pinnable')
  await choosePin('both')
  assert.equal(await taskMenu(archiveTask, true), 'unpinned')
  await choosePin('both')
  await originalPins()
  assert.equal(await taskMenu(localPin), 'both')
  assert.ok(await read(`${query('.focus-context-menu')}.textContent.includes(window.unifiedFocusProof.localName)`))
  await frame('pinned-local-menu', 'Right click opens the original Agent menu from the pinned shortcut')
  await key('Escape', 'Escape', 27)
  assert.ok(await read(`document.activeElement === ${query(localPin)}`), 'Closing the pointer menu restores the pinned shortcut')
  assert.equal(await taskMenu(localPin, true), 'both')
  await chooseRename()
  const editor = pinned + ' input[aria-label^="Rename Agent"]'
  await until('the pinned Agent opens the shared original name editor', () => read(`document.activeElement === ${query(editor)} && ${query(editor)}?.value === window.unifiedFocusProof.localName`))
  assert.equal(await read(`${query(editor)}.closest('[data-focus-agent-pin]').innerText.includes(window.unifiedFocusProof.localReply)`), false,
    'Renaming a compact pin keeps the original response in the ordinary task')
  await frame('pinned-agent-rename', 'The ordinary pin edits the original name in place')
  await key('Escape', 'Escape', 27)
  assert.ok(await read(`document.activeElement === ${query(localPin)}`), 'Cancelling rename restores the pinned shortcut')
  assert.equal(await taskMenu(sourcePin, true), 'both')
  assert.ok(await read(`${query('.focus-context-menu')}.textContent.includes(window.unifiedFocusProof.foreignName)`))
  await frame('pinned-source-menu', 'The pinned Source Agent opens its own shared menu by keyboard')
  await key('Escape', 'Escape', 27)
  assert.ok(await read(`document.activeElement === ${query(sourcePin)}`), 'Closing the keyboard menu restores the exact Source shortcut')
  assert.equal(await taskMenu(projectTask('ordinary-analysis', 'interrupted'), true), 'unpinned', 'The same Agent in another original group is not pinned there')
  await key('Escape', 'Escape', 27)
  assert.equal(await rowCount(), originalRowCount, 'Two shortcuts preserve the same Task rows')
  assert.deepEqual(await selected(), localSelection)
  await frame('both-pins-list', 'Two exact identities in one group and a retained task in another group have independent shortcuts')

  await filter(foreignName)
  await until('the filter narrows the pin list to the original Source task', async () => {
    const entries = await pinEntries()
    return entries.length === 1 && entries[0].name === foreignName
  })
  await assertSearchOption(foreignTask)
  await frame('pins-filtered', 'One keyboard result selects the ordinary Source card while its pin remains visible')
  await checkpoint()
  await filter('')
  await originalPins()
  await assertLocalReveal(task('working'))
  await read(`${query(localPin)}.focus()`)
  await key(' ', 'Space', 32)
  const localReader = query('.agent-information-reader')
  await until('Space reads the compact shortcut’s full original response', () => read(`${localReader}?.innerText.includes(window.unifiedFocusProof.localReply)`))
  await key('Escape', 'Escape', 27)
  await until('closing the reader returns focus to the compact shortcut', () => read(`document.activeElement === ${query(localPin)} && !${localReader}`))
  const beforeSameChoice = await checkpoint()
  await pinMode(localPin, {current:'both', next:'both', keyboard:true})
  assert.deepEqual(await checkpoint(), beforeSameChoice, 'Choosing the current mode keeps pin order and placements')
  await pinMode(localPin, {current:'both', next:'pinned-only', keyboard:true})
  assert.equal(await shown(task('working')), false, 'A local pin-only reveal must use the original pinned card')
  assert.deepEqual(await read(`(${originalCard})(${query(localPin)})`), originalCardFacts,
    'Pin Only restores the ordinary Working card’s original content, typography, footer and reply preference')
  await assertLocalReveal(localPin)
  await pinMode(localPin, {current:'pinned-only', next:'both', keyboard:true})
  await until('the original row returns after verifying its pin-only reveal', () => shown(task('working')))

  await pinControl(foreignName, cardButton)
  const exactSourceRegions = ['source-region-3', 'source-region-5'].map(regionId =>
    JSON.stringify(['original-local-runtime', 'original-project-space', 'source-tab-3', regionId]))
  const shownSourceRegions = () => read(`Array.from(document.querySelectorAll(${JSON.stringify(workface + ' [data-source-region]')})).map(region => region.dataset.sourceRegion).sort()`)
  await until('Source pin opens both original Regions in its original mixed Tab', async () =>
    JSON.stringify(await shownSourceRegions()) === JSON.stringify(exactSourceRegions))
  await frame('pin-source-workface', 'The Source shortcut opens its original mixed workface')
  await pinControl(localName, cardButton)
  await until('local pin returns to the original local Region and unsent draft', async () => await workfaceDraft() === originalFacts.drafts.working)
  assert.deepEqual(await selected(), localSelection)
  result.navigation = {sourceTab: 'source-tab-3', sourceRegions: exactSourceRegions, localTab: 'ordinary-tab', localRegion: 'ordinary-region', originalDraft: true}

  assert.equal(await taskMenu(task('reading'), true), 'unpinned')
  await choosePin('both')
  await until('a new group pin appears before its observation goes away', async () => (await pinEntries()).length === names.length + 1)
  const savedBeforeLoss = await read('window.agentPinsProof.checkpoint()')
  await read('window.agentPinsProof.observeReading(false)')
  await originalPins()
  assert.deepEqual(await read('window.agentPinsProof.checkpoint()'), savedBeforeLoss,
    'An observation gap hides the shortcut without changing the exact saved preference')
  await read('window.agentPinsProof.observeReading(true)')
  await until('the same pin returns when its original Agent is observed', async () => (await pinEntries()).length === names.length + 1)
  await frame('pin-before-close', 'The original group counts the Agent before it closes')
  await read('window.agentPinsProof.closeReading()')
  await until('the original Agent close leaves no pin shortcut or unavailable placeholder', async () =>
    !(await shown(task('reading'))) && (await pinEntries()).length === names.length)
  assert.equal(await workfaceDraft(), originalFacts.drafts.working)
  await frame('pin-after-close', 'The closed Agent has no shortcut or unavailable placeholder')
  await read('window.agentPinsProof.observeReading(true)')
  await until('the fixture restores the exact Session for the remaining scenes', async () => (await pinEntries()).length === names.length + 1)
  assert.equal(await taskMenu(task('reading'), true), 'both')
  await choosePin('unpinned')
  await originalPins()
  win.setContentSize(1100, 850)
  await settle()
  assert.equal(await taskMenu(sourcePin, true), 'both')
  await choosePin('unpinned')
  await until('the exact Source preference is removed by its menu', async () => {
    const entries = await pinEntries()
    return entries.length === 2 && entries.some(entry => entry.name === localName) && entries.some(entry => entry.name === otherProjectName)
  })
  assert.equal(await taskMenu(foreignTask, true), 'unpinned')
  await choosePin('both')
  await originalPins()
  await frame('pins-restored-filter', 'Restored shortcuts preserve their ordering and the original local workface')

  const after = await read('window.unifiedFocusProof.facts()')
  assert.deepEqual(after.runs, originalFacts.runs)
  assert.deepEqual(after.drafts, originalFacts.drafts)
  assert.deepEqual(await selected(), localSelection)
  assert.equal(await rowCount(), originalRowCount)
  await layouts.choose('cards')
  await read('window.unifiedFocusProof.theme("dark")')
  await pinMode(archiveTask, {current:'both', next:'pinned-only', screenshot:'pin-type-pointer-dark'})
  await until('Cards suppresses only the ordinary Archive row', async () => !await shown(archiveTask) && await shown(archivePin) && await shown(siblingTask))
  await assertPlacementMark(`${query(archivePin)}.closest('[data-focus-agent-pin]')`, 'pinned-only')
  win.setContentSize(1760, 900)
  await settle()
  const interrupted = await pinnedCard(archivePin, otherProjectName, archiveReply)
  assert.ok(interrupted.interruption?.width > 0, 'The interrupted card exposes its recovery action in the original footer')
  assert.match(interrupted.description, /interrupted/i, 'The card identifies the original interruption')
  assert.match(interrupted.description, /cause unknown/i, 'The card exposes the original unconfirmed cause')
  await frame('only-cards-dark', 'The Archive pin carries its state while the same Agent retains its ordinary row in the other project')
  win.setContentSize(440, 810)
  await settle()
  await read(`${query(archivePin)}.scrollIntoView({block:'nearest'}); ${query(archivePin)}.focus()`)
  const narrowInterrupted = await pinnedCard(archivePin, otherProjectName, archiveReply)
  assert.equal(narrowInterrupted.state, interrupted.state)
  assert.equal(narrowInterrupted.description, interrupted.description)
  await frame('only-cards-narrow-dark', 'A narrow pane keeps the original interrupted Agent, its state and its removal action together')
  await key(' ', 'Space', 32)
  const archiveReader = '.agent-information-reader'
  await until('Space reads the interrupted Agent’s original recap', () => read(`${query(archiveReader)}?.innerText.includes(${JSON.stringify(archiveReply)})`))
  await click(archiveReader + ' .agent-information-reader__status')
  await until('Status and source reports the full original interruption', () => read(`/cause unknown/i.test(${query(archiveReader)}?.innerText)`))
  await frame('priority-archive-reader-dark', 'The original interrupted Agent’s full cause is available in Status and source')
  await key('Escape', 'Escape', 27)
  await until('Escape returns from Status and source to the original reading', () => read(`${query(archiveReader)}?.innerText.includes(${JSON.stringify(archiveReply)})`))
  await key('Escape', 'Escape', 27)
  await until('closing the interrupted Agent returns focus to its card', () => read(`document.activeElement === ${query(archivePin)} && !${query(archiveReader)}`))
  await layouts.choose('list')
  await read('window.unifiedFocusProof.theme("light")')
  const listInterruptedNarrow = await pinnedCard(archivePin, otherProjectName, archiveReply)
  await frame('only-list-narrow-light', 'The original Agent card shows recovery, recap and Unpin in narrow List mode')
  win.setContentSize(1760, 900)
  await settle()
  const listInterruptedWide = await pinnedCard(archivePin, otherProjectName, archiveReply)
  await frame('only-list-wide-light', 'The same Agent card and original recap remain in wide List mode')
  win.setContentSize(1100, 850)
  await settle()
  assert.equal(await shown(archiveTask), false, 'Compact list honors the same placement')
  await read('window.unifiedFocusProof.theme("light")')
  await pinMode(archivePin, {current:'pinned-only', next:'both', keyboard:true, screenshot:'pin-type-keyboard-light'})
  await until('switching back restores its original ordinary row', () => shown(archiveTask))
  await pinMode(sourcePin, {current:'both', next:'pinned-only', keyboard:true})
  result.priority = {layouts: {}, interrupted: {cards: {wide: interrupted, narrow: narrowInterrupted}, list: {wide: listInterruptedWide, narrow: listInterruptedNarrow}}}
  result.pinConnections = []
  for (const [layout, theme] of [['list', 'light'], ['cards', 'dark']]) {
    win.setContentSize(1760, 900)
    await settle()
    if (layout === 'cards') await layouts.choose(layout)
    await read(`window.unifiedFocusProof.theme(${JSON.stringify(theme)})`)
    const wide = await assertMixedPriority('wide')
    await frame(`priority-${layout}-wide-${theme}`, 'Pinned groups the original Source and local Agent cards under the same heading')
    await click(localPin)
    await assertConnection(layout, 'pinned', localPin)
    const localTask = task('working')
    await read(`${query(localTask)}.focus()`)
    await key('Enter', 'Enter', 13)
    await assertConnection(layout, 'ordinary', localTask)
    win.setContentSize(360, 810)
    await settle()
    const narrow = await assertMixedPriority('narrow')
    assert.ok(wide.group.width >= 600 && narrow.group.width <= 360, 'The actual project surface is measured in wide and narrow layouts')
    await frame(`priority-${layout}-narrow-${theme}`, 'The narrow Pinned section stacks the Source recap and the single-line local shortcut')
    win.setContentSize(1100, 850)
    await settle()
    await read(`${query(sourcePin)}.focus()`)
    await key(' ', 'Space', 32)
    const reader = query('.agent-information-reader')
    await until('Space reads the exact Source in the shared reader', () => read(`${reader}?.innerText.includes(window.unifiedFocusProof.foreignReply) && ${reader}.innerText.includes(window.unifiedFocusProof.foreignInput)`))
    assert.deepEqual(await selected(), localSelection, 'Reading the priority pin preserves the original workface')
    if (layout === 'cards') await frame('priority-source-reader-dark', 'Space reads the exact Source response and input while the local draft stays open')
    await key('Escape', 'Escape', 27)
    await until('closing Quick Look restores the exact pinned card', () => read(`document.activeElement === ${query(sourcePin)} && !${reader}`))
    await key('Enter', 'Enter', 13)
    await until('Enter on the pinned card opens its original mixed Source Tab', async () => JSON.stringify(await shownSourceRegions()) === JSON.stringify(exactSourceRegions))
    assert.equal(await taskMenu(sourcePin, layout === 'list'), 'pinned-only')
    assert.ok(await read(`${query('.focus-context-menu')}.innerText.includes(window.unifiedFocusProof.foreignName)`))
    await key('Escape', 'Escape', 27)
    await pinControl(localName, cardButton)
    await until('the original local draft returns from the priority Source', async () => await workfaceDraft() === originalFacts.drafts.working)
    result.priority.layouts[layout] = {wide, narrow, read: {name: foreignName, reply: foreignReply, input: foreignInput}, opened: exactSourceRegions}
  }
  for (const width of ['narrow', 'wide']) assert.ok(Math.abs(result.priority.layouts.cards[width].box.width - result.priority.layouts.list[width].box.width) <= 1, 'Both layouts give the same width to the priority pin')
  await layouts.choose('list')
  await read('window.unifiedFocusProof.theme("light")')
  await filter(foreignName)
  await until('only the matching Source shortcut remains', async () => (await pinEntries()).length === 1 && await shown(sourcePin) && !await shown(foreignTask))
  await assertSearchOption(sourcePin)
  assert.ok(await read(`(() => {
    const button = ${query(sourcePin)}, entry = button.closest('[data-focus-agent-pin]'), list = entry.closest('.focus-context-group__cards').getBoundingClientRect()
    return [button, entry.querySelector('button[aria-label^="Unpin "]')].every(control => {
      const rect = control.getBoundingClientRect()
      return rect.top >= list.top - 1 && rect.bottom <= list.bottom + 1 && rect.height > 0
    })
  })()`), 'The filtered pin displays the complete keyboard target and its separate removal control')
  await frame('only-search-keyboard-light', 'Keyboard search selects the visible original Source shortcut without a duplicate row')
  await key('Enter', 'Enter', 13)
  await until('search opens the original Source Regions', async () => JSON.stringify(await shownSourceRegions()) === JSON.stringify(exactSourceRegions))
  await filter('')
  await pinControl(localName, cardButton)
  await until('the original local workface returns from the searched Source', async () => await workfaceDraft() === originalFacts.drafts.working)
  assert.equal(await taskMenu(sourcePin, true), 'pinned-only')
  await choosePin('unpinned')
  await until('unpin restores the original Source row', async () => !await shown(sourcePin) && await shown(foreignTask))
  await pinMode(archivePin, {current:'both', next:'pinned-only', keyboard:true})
  await changeDefaultToOnly()
  assert.ok(await shown(task('working')), 'Changing the default keeps the previous both placement')
  assert.equal(await shown(archiveTask), false, 'Changing the default keeps the previous only placement')
  assert.equal(await taskMenu(foreignTask, true), 'unpinned')
  await choosePin('both', true)
  await until('the explicit both choice overrides the new-pin default', async () => await shown(sourcePin) && await shown(foreignTask))
  await pinMode(sourcePin, {current:'both', next:'unpinned', keyboard:true})
  await until('the original Source task remains available', async () => !await shown(sourcePin) && await shown(foreignTask))
  await pinMode(foreignTask, {current:'unpinned', next:'pinned-only', keyboard:true, activate:'Space'})
  await until('the disappearing menu trigger hands focus to the pinned Source', () => read(`document.activeElement === ${query(sourcePin)}`))
  result.placements = await assertFinalPlacements()
  await frame('placements-after-settings-light', 'The newly chosen Source placement and both older project choices remain visible')
  await read(`${query(sourcePin)}.focus()`)
  await key('Tab', 'Tab', 9)
  assert.ok(await read(`document.activeElement === ${query(sourcePin)}.closest('[data-focus-agent-pin]').querySelector('button[aria-label^="Unpin "]')`))
  assert.ok(await read(`Boolean(document.activeElement.querySelector('[data-semantic-icon="action.unpin"]').getClientRects().length)`))
  assert.equal(await read(`document.activeElement.getAttribute('aria-description')`), 'Pinned only')
  await frame('unpin-keyboard-light', 'Keyboard focus exposes the removal action on the same original Source pin')

  result.pins = await checkpoint(exactPins.slice(1))
  result.topology = await graph()
  result.pinVisibility = { closeRemovesShortcut: true, retainedDuringObservationGap: true, reobserved: true, retainedOriginalDraft: true }
  result.filtered = { retainedOriginalPreferences: true, restoredExactShortcuts: true }
  result.layout = 'list'
  result.passed = true
}
