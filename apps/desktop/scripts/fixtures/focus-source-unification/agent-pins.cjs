const assert = require('node:assert/strict')
const { focus, taskLayoutControls } = require('./task-layout-controls.cjs')

const pinned = focus + ' section[data-focus-pin-group]'
const ordinary = '.focus-context-group__cards button.focus-context[data-session-id]'
const task = id => focus + ` ${ordinary}[data-session-id=${JSON.stringify(id)}]`
const projectTask = (project, id) => focus + ` [data-project-group-key='${JSON.stringify(['local', project])}'] ${ordinary}[data-session-id=${JSON.stringify(id)}]`
const workface = '.global-session-workspace'
const menuItem = '.focus-context-menu [role="menuitem"]'
const search = focus + ' input[aria-label="Search contexts"]'
const exactPins = [
  JSON.stringify(['host', 'local', 'working']),
  JSON.stringify(['runtime', 'original-other-runtime', 'working']),
  JSON.stringify(['host', 'local', 'interrupted']),
]

// Runs in Chromium. Text ranges follow the original Agent's copy through both layouts.
function measureCard(button, name, recap) {
  const card = button.closest('li'), group = card.closest('[data-focus-pin-group]'), list = card.closest('ul')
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
  const device = button.querySelector('[data-focus-device]')
  const peer = project.querySelector('section[data-bucket] :is(header,h2,h3,h4,[role="heading"])')
  const siblings = Array.from(group.querySelectorAll('li[data-focus-agent-pin]'), pin => ({
    key: pin.dataset.focusAgentPin, sameList: pin.closest('ul') === list, ...box(pin),
    openText: pin.querySelector('button[aria-label^="Open "]')?.innerText,
  }))
  const remove = card.querySelector('button[aria-label^="Unpin "]')
  const mark = button.querySelector('[data-focus-state-icon]')
  return {box: box(card), open: box(button), remove: box(remove), group: box(group), heading: header?.innerText,
    headingBox: box(header), peer: box(peer), list: box(list), siblings, title: visibleText(button, name),
    recap: visibleText(button, recap), state: mark?.dataset.focusStateIcon, stateBox: box(mark),
    interruption: visibleText(button, 'Interrupted'), device: device && {id: device.dataset.focusDevice, label: device.title, box: box(device)},
    description: [button.getAttribute('aria-label'), button.getAttribute('aria-description')].filter(Boolean).join(' · ')}
}

module.exports = async function exerciseAgentPins({ win, read, until, settle, click, capture, result, restoreOnly }) {
  const renderer = win.webContents.debugger
  const layouts = taskLayoutControls({ read, until, click })
  const query = selector => `document.querySelector(${JSON.stringify(selector)})`
  const shortcut = key => pinned + ` li[data-focus-agent-pin=${JSON.stringify(key)}] button[aria-label^="Open "]`
  const pinEntries = () => read(`Array.from(document.querySelectorAll(${JSON.stringify(pinned + ' [data-focus-agent-pin]')})).map(entry => {
    const open = entry.querySelector('button[aria-label^="Open "]') ?? entry.firstElementChild
    const name = open.getAttribute('aria-label')?.slice(5).split(' · ')[0] ?? open.title
    return {name, detail: open.innerText, actionable: open.tagName === 'BUTTON',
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
    await until(`the real Agent menu offers its group pin action from ${row}`, () => read(`Array.from(document.querySelectorAll(${JSON.stringify(menuItem)})).some(item => /^(Pin in|Unpin from) group$/.test(item.textContent.trim()))`))
    return read(`Array.from(document.querySelectorAll(${JSON.stringify(menuItem)})).find(item => /^(Pin in|Unpin from) group$/.test(item.textContent.trim())).textContent.trim()`)
  }
  async function chooseMenuAction(action) {
    const target = await read(`(() => {
      const item = Array.from(document.querySelectorAll(${JSON.stringify(menuItem)})).find(item => ${action ? `item.textContent.trim() === ${JSON.stringify(action)}` : '/^(Pin in|Unpin from) group$/.test(item.textContent.trim())'})
      item.dataset.agentPinsFixtureAction = ''
      return '[data-agent-pins-fixture-action]'
    })()`)
    await click(target)
    await until('the Agent action closes its menu', () => read(`!${query(target)}`))
  }
  async function pinMode(row, { current, next, keyboard = false, screenshot }) {
    assert.equal(await taskMenu(row, keyboard), 'Unpin from group')
    const trigger = `${menuItem}[aria-haspopup="menu"]`
    const find = (selector, label) => `Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(item => item.textContent.trim() === ${JSON.stringify(label)})`
    const target = find(trigger, 'Pin type')
    if (keyboard) {
      await settle()
      await read(`${target}.focus()`)
      assert.ok(await read(`document.activeElement === ${target}`), 'The Pin type trigger holds keyboard focus')
      await key('ArrowRight', 'ArrowRight', 39)
    } else {
      const point = await read(`(() => {const item = ${target}; item.scrollIntoView({block:'nearest'}); const r = item.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}})()`)
      await renderer.sendCommand('Input.dispatchMouseEvent', {type: 'mouseMoved', ...point})
    }
    const item = '[role="menuitemradio"]'
    await until('both exclusive Pin type choices are available', () => read(`Boolean(${find(item, 'Pinned only')})`))
    const both = find(item, 'Pinned and in list'), only = find(item, 'Pinned only')
    await assertPlacementMark(both, 'both')
    await assertPlacementMark(only, 'pinned-only')
    assert.equal(await read(`${both}.getAttribute('aria-checked')`), String(current === 'both'))
    assert.equal(await read(`${only}.getAttribute('aria-checked')`), String(current === 'pinned-only'))
    if (screenshot) await frame(screenshot, `Open Pin type choices from the ${keyboard ? 'keyboard' : 'pointer'} on the original Agent`)
    const chosen = next === 'both' ? both : only
    if (keyboard) {
      const move = next === 'both' ? ['Home', 'Home', 36] : ['End', 'End', 35]
      await key(...move)
      assert.ok(await read(`document.activeElement === ${chosen}`), 'Keyboard navigation focuses the requested placement')
      await key('Enter', 'Enter', 13)
    } else {
      await read(`${chosen}.dataset.pinModeChoice = ''`)
      await click('[data-pin-mode-choice]')
    }
    await until('chosen Pin type closes its menu', () => read(`!${query('.focus-context-menu')}`))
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

  await until('the local and Source Agents are visible', () => read(`window.agentPinsProof && !!${query(task('working'))} && Array.from(document.querySelectorAll(${JSON.stringify(focus + ' strong')})).some(name => name.textContent === window.unifiedFocusProof.foreignName)`))
  const { localName, foreignName } = await read('({localName:window.unifiedFocusProof.localName, foreignName:window.unifiedFocusProof.foreignName})')
  const archiveTask = projectTask('original-archive', 'interrupted')
  const siblingTask = projectTask('ordinary-analysis', 'interrupted')
  const otherProjectName = await read(`${query(siblingTask)}?.querySelector('strong')?.textContent`)
  assert.ok(otherProjectName)
  const names = [localName, foreignName, otherProjectName]
  const foreignTask = task(await read("JSON.stringify(['source-agent', window.unifiedFocusProof.foreignRuntime, 'working'])"))
  const [localPin, sourcePin, archivePin] = exactPins.map(shortcut)
  const [foreignReply, foreignInput] = await read('[window.unifiedFocusProof.foreignReply, window.unifiedFocusProof.foreignInput]')
  const archiveReply = '原始分析内容与恢复位置仍然保留。'
  async function priorityCard(selector, name, recap) {
    const button = query(selector)
    await read(`${button}.closest('li').scrollIntoView({block:'center'})`)
    await until('the pinned card renders its original recap', () => read(`${button}.innerText.includes(${JSON.stringify(recap)})`))
    const facts = await read(`(${measureCard})(${button}, ${JSON.stringify(name)}, ${JSON.stringify(recap)})`)
    assert.match(facts.heading ?? '', /^Pinned\s*\d+$/, 'Pinned has its own visible section heading and count')
    assert.equal(Number(facts.heading.match(/\d+/)[0]), facts.siblings.length, 'Pinned counts the cards in this group')
    assert.ok(facts.headingBox.bottom <= facts.list.top + 1, 'The Pinned heading sits above its cards')
    assert.ok(facts.siblings.every(item => item.sameList), 'Both placements share the same card list')
    assert.ok(facts.remove?.width && facts.remove.height && facts.open.right <= facts.remove.left + 1 &&
      facts.remove.right <= facts.box.right + 1, 'Unpin has an independent hit area within the card')
    assert.ok(facts.stateBox?.width > 0 && facts.stateBox.height > 0, 'The card retains its state mark')
    for (const [part, measurement] of Object.entries({title:facts.title, recap:facts.recap})) {
      assert.ok(measurement?.lines === 1 && measurement.visibleWidth >= measurement.prefixWidth,
        `The original ${part} occupies one legible line: ${JSON.stringify(measurement)}`)
    }
    assert.ok(facts.recap.top > facts.title.top + 4, 'The one-line recap sits below the card title')
    assert.ok(facts.recap.bottom <= facts.box.bottom + 1, 'The recap fits within the card')
    return facts
  }
  async function assertMixedPriority(size) {
    const card = await priorityCard(sourcePin, foreignName, foreignReply)
    assert.deepEqual(card.siblings.map(item => item.key), [exactPins[1], exactPins[0]], 'Priority cards precede ordinary pins')
    assert.equal(card.device?.id, 'analysis-device', 'The original Source execution device remains identifiable')
    assert.ok(card.device.box?.width > 0)
    assert.match(card.device.label, /Analysis workstation.*Connection unconfirmed/, 'The original device name and connection remain discoverable')
    const [priority, ordinary] = card.siblings
    assert.equal(ordinary.openText.trim(), localName, 'The ordinary pin shows only the original title')
    assert.ok(card.peer?.height > 0 && card.headingBox.top < card.peer.top &&
      Math.abs(card.headingBox.left - card.peer.left) <= 12, 'Pinned precedes the task buckets at the same indentation')
    if (size === 'wide') {
      assert.ok(Math.abs(priority.top - ordinary.top) <= 2 && priority.right <= ordinary.left + 1,
        `Two pin placements fit side by side on a wide project: ${JSON.stringify(card.siblings)}`)
    } else if (size === 'narrow') {
      assert.ok(ordinary.top >= priority.bottom - 1 && Math.abs(ordinary.left - priority.left) <= 2,
        `Narrow projects wrap the entire next pin: ${JSON.stringify(card.siblings)}`)
    }
    if (size === 'wide') assert.ok(card.box.width < card.group.width - ordinary.width, 'The priority card leaves space for its neighbor')
    return card
  }
  const assertFinalPlacements = async () => {
    await originalPins()
    assert.ok(await shown(task('working')), 'The existing local pin stays in both places')
    assert.equal(await shown(foreignTask), false, 'A new Source pin honors the changed default')
    assert.equal(await shown(archiveTask), false, 'The archived project keeps its explicit only placement')
    assert.ok(await shown(siblingTask), 'The same Agent in the other group keeps its original list row')
    for (const [entry, mode] of [[localPin, 'both'], [sourcePin, 'pinned-only'], [archivePin, 'pinned-only']]) {
      await assertPlacementMark(`${query(entry)}.closest('li')`, mode)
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

  assert.deepEqual(await pinEntries(), [])
  await read('window.agentPinsProof.rememberReadingPin()')
  await until('the original saved pin finds its only confirmed group', async () => (await pinEntries()).length === 1)
  assert.ok((await pinEntries())[0].inGroup)
  assert.ok(await shown(task('reading')), 'An originally stored bare pin also keeps its ordinary row')
  assert.equal(await taskMenu(task('reading'), true), 'Unpin from group')
  await chooseMenuAction()
  await until('removing the original preference leaves no hidden global shortcut', async () => (await pinEntries()).length === 0)
  assert.deepEqual(await read('window.agentPinsProof.checkpoint()'), {})
  const originalFacts = await read('window.unifiedFocusProof.facts()')
  await click(task('working'))
  await until('original local workface with its draft', async () => await workfaceDraft() === originalFacts.drafts.working)
  const localSelection = await selected()
  const originalRowCount = await rowCount()
  assert.equal(await taskMenu(task('working')), 'Pin in group')
  await frame('pin-menu-cards', 'The original Cards menu exposes the specific Agent pin action')
  await chooseMenuAction()
  await until('pin appears without replacing a task', async () => (await pinEntries()).length === 1)
  assert.deepEqual(await selected(), localSelection, 'Pinning does not select a new workface')
  assert.equal(await rowCount(), originalRowCount, 'Pinning leaves the original Task rows intact')

  await layouts.choose('list')
  assert.equal(await taskMenu(foreignTask, true), 'Pin in group', 'A same-SID Agent on another Runtime remains independently pinnable')
  await chooseMenuAction()
  assert.equal(await taskMenu(archiveTask, true), 'Pin in group')
  await chooseMenuAction()
  await originalPins()
  assert.equal(await taskMenu(localPin), 'Unpin from group')
  assert.ok(await read(`${query('.focus-context-menu')}.textContent.includes(window.unifiedFocusProof.localName)`))
  await frame('pinned-local-menu', 'Right click opens the original Agent menu from the pinned shortcut')
  await key('Escape', 'Escape', 27)
  assert.ok(await read(`document.activeElement === ${query(localPin)}`), 'Closing the pointer menu restores the pinned shortcut')
  assert.equal(await taskMenu(localPin, true), 'Unpin from group')
  await chooseMenuAction('Rename Agent')
  const editor = pinned + ' input[aria-label^="Rename Agent"]'
  await until('the pinned Agent opens the shared original name editor', () => read(`document.activeElement === ${query(editor)} && ${query(editor)}?.value === window.unifiedFocusProof.localName`))
  await frame('pinned-agent-rename', 'The pinned shortcut uses the original Agent name editor')
  await key('Escape', 'Escape', 27)
  assert.ok(await read(`document.activeElement === ${query(localPin)}`), 'Cancelling rename restores the pinned shortcut')
  assert.equal(await taskMenu(sourcePin, true), 'Unpin from group')
  assert.ok(await read(`${query('.focus-context-menu')}.textContent.includes(window.unifiedFocusProof.foreignName)`))
  await frame('pinned-source-menu', 'The pinned Source Agent opens its own shared menu by keyboard')
  await key('Escape', 'Escape', 27)
  assert.ok(await read(`document.activeElement === ${query(sourcePin)}`), 'Closing the keyboard menu restores the exact Source shortcut')
  assert.equal(await taskMenu(projectTask('ordinary-analysis', 'interrupted'), true), 'Pin in group', 'The same Agent in another original group is not pinned there')
  await key('Escape', 'Escape', 27)
  assert.equal(await rowCount(), originalRowCount, 'Two shortcuts preserve the same Task rows')
  assert.deepEqual(await selected(), localSelection)
  await frame('both-pins-list', 'Two exact identities in one group and a retained task in another group have independent shortcuts')

  await filter(foreignName)
  await until('the filter narrows the pin list to the original Source task', async () => {
    const entries = await pinEntries()
    return entries.length === 1 && entries[0].name === foreignName
  })
  await frame('pins-filtered', 'The original Focus search narrows the shortcuts without deleting preferences')
  await checkpoint()
  await filter('')
  await originalPins()

  await pinControl(foreignName, 'button[aria-label^="Open "]')
  const exactSourceRegions = ['source-region-3', 'source-region-5'].map(regionId =>
    JSON.stringify(['original-local-runtime', 'original-project-space', 'source-tab-3', regionId]))
  const shownSourceRegions = () => read(`Array.from(document.querySelectorAll(${JSON.stringify(workface + ' [data-source-region]')})).map(region => region.dataset.sourceRegion).sort()`)
  await until('Source pin opens both original Regions in its original mixed Tab', async () =>
    JSON.stringify(await shownSourceRegions()) === JSON.stringify(exactSourceRegions))
  await frame('pin-source-workface', 'The Source shortcut opens its original mixed workface')
  await pinControl(localName, 'button[aria-label^="Open "]')
  await until('local pin returns to the original local Region and unsent draft', async () => await workfaceDraft() === originalFacts.drafts.working)
  assert.deepEqual(await selected(), localSelection)
  result.navigation = {sourceTab: 'source-tab-3', sourceRegions: exactSourceRegions, localTab: 'ordinary-tab', localRegion: 'ordinary-region', originalDraft: true}

  assert.equal(await taskMenu(task('reading'), true), 'Pin in group')
  await chooseMenuAction()
  await until('a new group pin appears before its observation goes away', async () => (await pinEntries()).length === names.length + 1)
  await read('window.agentPinsProof.observeReading(false)')
  await until('temporarily unobserved original pin remains removable', async () =>
    (await pinEntries()).some(entry => entry.name === 'Agent · reading' && entry.detail.includes('Unavailable') && !entry.actionable))
  assert.equal(await workfaceDraft(), originalFacts.drafts.working)
  win.setContentSize(440, 810)
  await read('window.unifiedFocusProof.theme("light")')
  const removeUnknown = 'button[aria-label^="Unpin Agent · reading from "]'
  await settle()
  const removeBeforeUnknown = pinned + ` button[aria-label^=${JSON.stringify(`Unpin ${foreignName} from `)}]`
  await read(`${query(removeBeforeUnknown)}.focus()`)
  await key('Tab', 'Tab', 9)
  const unknownControl = query(pinned + ' ' + removeUnknown)
  assert.ok(await read(`document.activeElement === ${unknownControl} && ${unknownControl}.matches(':focus-visible')`),
    'Tab visibly focuses the unavailable pin’s removal action')
  await frame('unavailable-pin-440', 'An unobserved pin retains a visible cancellation action and no substitute navigation')
  await pinControl('Agent · reading', removeUnknown, true)
  await originalPins()
  await until('removing a focused shortcut preserves keyboard navigation', () => read(`Boolean(document.activeElement?.closest(${JSON.stringify(pinned)})) || document.activeElement?.hasAttribute('data-focus-project-scope-control') || document.activeElement === ${query(search)}`))
  await read('window.agentPinsProof.observeReading(true)')
  await until('the original task can be observed after the pin is removed', () => read(`Boolean(${query(task('reading'))})`))
  win.setContentSize(1100, 850)
  await settle()
  assert.equal(await taskMenu(sourcePin, true), 'Unpin from group')
  await chooseMenuAction()
  await until('the exact Source preference is removed by its menu', async () => {
    const entries = await pinEntries()
    return entries.length === 2 && entries.some(entry => entry.name === localName) && entries.some(entry => entry.name === otherProjectName)
  })
  assert.equal(await taskMenu(foreignTask, true), 'Pin in group')
  await chooseMenuAction()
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
  await assertPlacementMark(`${query(archivePin)}.closest('li')`, 'pinned-only')
  win.setContentSize(1760, 900)
  await settle()
  const interrupted = await priorityCard(archivePin, otherProjectName, archiveReply)
  assert.ok(interrupted.interruption?.visibleWidth >= interrupted.interruption?.prefixWidth, 'The interrupted card shows its short status')
  assert.match(interrupted.description, /interrupted/i, 'The card identifies the original interruption')
  assert.match(interrupted.description, /cause unknown/i, 'The card exposes the original unconfirmed cause')
  await frame('only-cards-dark', 'The Archive pin carries its state while the same Agent retains its ordinary row in the other project')
  win.setContentSize(440, 810)
  await settle()
  await read(`${query(archivePin)}.scrollIntoView({block:'nearest'}); ${query(archivePin)}.focus()`)
  const narrowInterrupted = await priorityCard(archivePin, otherProjectName, archiveReply)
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
  const listInterruptedNarrow = await priorityCard(archivePin, otherProjectName, archiveReply)
  await frame('only-list-narrow-light', 'The compact card shows the original interruption, its one-line recap and Unpin in narrow List mode')
  win.setContentSize(1760, 900)
  await settle()
  const listInterruptedWide = await priorityCard(archivePin, otherProjectName, archiveReply)
  await frame('only-list-wide-light', 'The same compact card and original recap remain in wide List mode')
  win.setContentSize(1100, 850)
  await settle()
  assert.equal(await shown(archiveTask), false, 'Compact list honors the same placement')
  await read('window.unifiedFocusProof.theme("light")')
  await pinMode(archivePin, {current:'pinned-only', next:'both', keyboard:true, screenshot:'pin-type-keyboard-light'})
  await until('switching back restores its original ordinary row', () => shown(archiveTask))
  await pinMode(sourcePin, {current:'both', next:'pinned-only', keyboard:true})
  result.priority = {layouts: {}, interrupted: {cards: {wide: interrupted, narrow: narrowInterrupted}, list: {wide: listInterruptedWide, narrow: listInterruptedNarrow}}}
  for (const [layout, theme] of [['list', 'light'], ['cards', 'dark']]) {
    win.setContentSize(1760, 900)
    await settle()
    if (layout === 'cards') await layouts.choose(layout)
    await read(`window.unifiedFocusProof.theme(${JSON.stringify(theme)})`)
    const wide = await assertMixedPriority('wide')
    await frame(`priority-${layout}-wide-${theme}`, 'Pinned groups the compact Source and ordinary cards under the same heading')
    win.setContentSize(360, 810)
    await settle()
    const narrow = await assertMixedPriority('narrow')
    assert.ok(wide.group.width >= 600 && narrow.group.width <= 360, 'The actual project surface is measured in wide and narrow layouts')
    await frame(`priority-${layout}-narrow-${theme}`, 'The narrow Pinned section wraps whole cards while the original recap stays on one line')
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
    assert.equal(await taskMenu(sourcePin, layout === 'list'), 'Unpin from group')
    assert.ok(await read(`${query('.focus-context-menu')}.innerText.includes(window.unifiedFocusProof.foreignName)`))
    await key('Escape', 'Escape', 27)
    await pinControl(localName, 'button[aria-label^="Open "]')
    await until('the original local draft returns from the priority Source', async () => await workfaceDraft() === originalFacts.drafts.working)
    result.priority.layouts[layout] = {wide, narrow, read: {name: foreignName, reply: foreignReply, input: foreignInput}, opened: exactSourceRegions}
  }
  for (const width of ['narrow', 'wide']) assert.ok(Math.abs(result.priority.layouts.cards[width].box.width - result.priority.layouts.list[width].box.width) <= 1, 'Both layouts give the same width to the priority pin')
  await layouts.choose('list')
  await read('window.unifiedFocusProof.theme("light")')
  await filter(foreignName)
  await until('only the matching Source shortcut remains', async () => (await pinEntries()).length === 1 && await shown(sourcePin) && !await shown(foreignTask))
  await key('ArrowDown', 'ArrowDown', 40)
  await until('the keyboard search result identifies the visible fixed-only shortcut', () => read(`document.getElementById(${query(search)}.getAttribute('aria-activedescendant')) === ${query(sourcePin)}`))
  assert.ok(await read(`(() => {
    const button = ${query(sourcePin)}, entry = button.closest('li'), list = entry.closest('ul').getBoundingClientRect()
    return [button, entry.querySelector('button[aria-label^="Unpin "]')].every(control => {
      const rect = control.getBoundingClientRect()
      return rect.top >= list.top - 1 && rect.bottom <= list.bottom + 1 && rect.height > 0
    })
  })()`), 'The filtered pin displays the complete keyboard target and its separate removal control')
  await frame('only-search-keyboard-light', 'Keyboard search selects the visible original Source shortcut without a duplicate row')
  await key('Enter', 'Enter', 13)
  await until('search opens the original Source Regions', async () => JSON.stringify(await shownSourceRegions()) === JSON.stringify(exactSourceRegions))
  await filter('')
  await pinControl(localName, 'button[aria-label^="Open "]')
  await until('the original local workface returns from the searched Source', async () => await workfaceDraft() === originalFacts.drafts.working)
  assert.equal(await taskMenu(sourcePin, true), 'Unpin from group')
  await chooseMenuAction()
  await until('unpin restores the original Source row', async () => !await shown(sourcePin) && await shown(foreignTask))
  await pinMode(archivePin, {current:'both', next:'pinned-only', keyboard:true})
  await changeDefaultToOnly()
  assert.ok(await shown(task('working')), 'Changing the default keeps the previous both placement')
  assert.equal(await shown(archiveTask), false, 'Changing the default keeps the previous only placement')
  assert.equal(await taskMenu(foreignTask, true), 'Pin in group')
  await chooseMenuAction()
  result.placements = await assertFinalPlacements()
  await frame('placements-after-settings-light', 'The changed default applies to the newly pinned Source, while both older choices retain their placement')
  await read(`${query(sourcePin)}.focus()`)
  await key('Tab', 'Tab', 9)
  assert.ok(await read(`document.activeElement === ${query(sourcePin)}.closest('li').querySelector('button[aria-label^="Unpin "]')`))
  assert.ok(await read(`Boolean(document.activeElement.querySelector('[data-semantic-icon="action.unpin"]').getClientRects().length)`))
  assert.equal(await read(`document.activeElement.getAttribute('aria-description')`), 'Pinned only')
  await frame('unpin-keyboard-light', 'Keyboard focus exposes the removal action on the same original Source pin')

  result.pins = await checkpoint(exactPins.slice(1))
  result.topology = await graph()
  result.unavailable = { retained: true, removable: true, reobserved: true, keyboardFocusVisible: true, focusPreserved: true }
  result.filtered = { retainedOriginalPreferences: true, restoredExactShortcuts: true }
  result.layout = 'list'
  result.passed = true
}
