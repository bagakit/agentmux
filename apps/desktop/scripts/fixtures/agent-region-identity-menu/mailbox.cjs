const { fixtureIso: _hygiene_fixtureIso } = require("../../lib/fixture-values.mjs")
const assert = require('node:assert/strict')

// Native operations on the existing Workbench. Expectations come from the linked SSOT.
module.exports = async function mailboxProof({ win, evaluate, waitFor, visible, painted, click, key, point, seed, capture, result, surface }) {
  const composer = `${surface}.querySelector('.composer')`, editor = `${composer}.querySelector('[role="textbox"]')`
  const trigger = `${composer}.querySelector('.composer__mailbox')`, panel = `${composer}.querySelector('.composer-mailbox')`
  const tab = name => `${panel}.querySelector('[role="tab"][id$="-${name}-tab"]')`
  const folder = name => `${panel}.querySelector('[role="tabpanel"][id$="-${name}"]')`
  const opened = `${panel}.matches(':popover-open') && ${panel}.dataset.state==='open'`
  const closed = `!${panel}.matches(':popover-open') && ${panel}.dataset.state==='closed'`
  const mouse = async target => win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...target, buttons: 0 })
  const away = () => mouse({ x: 2, y: 735 })
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
  const focus = () => evaluate(`(()=>{const s=getSelection();return{editor:document.activeElement===${editor},anchor:s?.anchorOffset,focus:s?.focusOffset,text:${editor}.textContent}})()`)
  const count = name => `${tab(name)}?.querySelector('.composer-mailbox__count')`
  const unread = name => evaluate(`Boolean(${count(name)})`)
  const entry = `${surface}.querySelector('button.agent-automation-entry[aria-label^="Automation for "]')`
  const manager = `document.querySelector('.automation-window[data-mode="session"]')`
  const minutes = `${manager}?.querySelector('[aria-label="Continuous progress setup"] input[type="number"]')`
  async function openProgress() {
    await click(entry)
    const create = `${manager}?.querySelector('.calendar-schedules__heading button')`
    await waitFor(visible(create)); await reveal(create); await click(create)
    const progress = `${manager}.querySelector('input[value="progress"]').closest('label')`
    await waitFor(visible(progress)); await reveal(progress); await click(progress); await waitFor(visible(minutes))
  }
  async function closeProgress() {
    await click(`${manager}.querySelector('[aria-label="Close Automation"]')`)
    await waitFor(`!${manager} && document.activeElement===${entry}`)
  }
  const previews = selector => evaluate(`Array.from(${panel}.querySelectorAll('${selector} .composer-mailbox__preview'), n=>n.textContent)`)
  const recorded = async () => (await previews('[aria-label="Recorded input history"] button[data-record-key]')).filter(text => /^(timeline|native)-/.test(text))
  async function hover() {
    await away(); await mouse(await point(trigger))
    try { await waitFor(opened) } catch (error) { assert.fail('Actual Mailbox mouse hover opens the native panel: ' + error.message) }
    await painted()
  }
  async function close() { await key('Escape', 'Escape', 27); await waitFor(closed) }
  async function choose(name) {
    await reveal(tab(name)); await click(tab(name))
    await waitFor(`${opened} && ${tab(name)}.getAttribute('aria-selected')==='true'`); await painted()
  }
  async function reveal(target) {
    await evaluate(`${target}.scrollIntoView({block:'nearest',container:'nearest'})`); await painted()
    assert.equal(await evaluate(`(()=>{const target=${target},r=target.getBoundingClientRect();return target.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()`),true,'The actual mailbox action is visible and hit before clicking')
  }
  async function frame(width, state) {
    await painted(); const file = `${width}-composer-${state}.png`, png = await capture(file.slice(0, -4))
    result.frames.push({ width, state, file, png })
  }
  result.mailboxBehavior = []
  async function terminal() { await painted(); return evaluate('identityMenu.terminal()') }
  for (const width of [640, 320]) {
    result.stage = { width, state: 'mailbox-hover' }
    await away(); await evaluate("identityMenu.progress('inactive')"); await seed(width)
    const progressBefore = await evaluate('identityMenu.progressFacts()')
    // Agent messages come from the original A2A journal; manual inputs have a separate owner.
    const incoming = await evaluate(`identityMenu.mailboxLayout('hover-${width}').incoming`)
    await evaluate(`identityMenu.mailbox(${JSON.stringify(String(width))})`)
    await waitFor(visible(editor)); await click(editor)
    // Leave room for IME text on one line. Wrapping a longer draft legitimately resizes the terminal.
    await win.webContents.debugger.sendCommand('Input.insertText', { text: 'Keep this draft.' })
    await waitFor(`${editor}.textContent.includes('Keep this draft')`)
    await waitFor(`${trigger}.dataset.unread==='true' && Boolean(${count('system')})`)
    // New owner facts change the terminal's service-window height before this comparison begins.
    await painted(); await delay(120); await painted()
    const before = { focus: await focus(), terminal: await evaluate('identityMenu.terminal()'), facts: await evaluate('identityMenu.facts()') }
    assert.equal(before.focus.editor, true)
    await hover()
    assert.deepEqual(await focus(), before.focus, 'Hover preview preserves the actual Composer focus and caret')
    assert.equal(await unread('agents'), true, 'Passing the trigger does not read Inbox')
    assert.equal(await unread('system'), true, 'Passing the trigger does not read System')
    const received = await evaluate(`Array.from(${folder('inbox')}.querySelectorAll('button[data-record-key^="a2a:"]'), n=>n.dataset.recordKey)`)
    assert.ok(received.length > 1)
    assert.equal(received[0], 'a2a:' + incoming, 'Received puts the latest original MID first')
    await frame(width, 'mailbox-hover-preview')
    const gap = await evaluate(`(()=>{const a=${trigger}.getBoundingClientRect(),b=${panel}.getBoundingClientRect();return{x:a.x+a.width/2,y:(a.top+b.bottom)/2}})()`)
    await mouse(gap); await delay(60); await mouse(await point(`${panel}.querySelector('.composer-mailbox__heading')`))
    await waitFor(`!${count('agents')}`)
    assert.equal(await unread('system'), true, 'Entering Inbox leaves System unread')
    assert.deepEqual(await focus(), before.focus, 'Crossing into preview content preserves the original editor')
    await away(); await waitFor(closed)
    await hover(); await away(); await delay(60); await mouse(await point(trigger)); await delay(230)
    assert.equal(await evaluate(opened), true, 'Returning during the grace period keeps the preview open')
    await close(); assert.deepEqual(await focus(), before.focus, 'Escape from a hover preview retains its editor focus')
    await hover(); await click(trigger); await away(); await delay(230)
    assert.equal(await evaluate(opened), true, 'Clicking an already hovered trigger pins its panel')
    await click(editor); await waitFor(closed)
    assert.equal((await focus()).editor, true, 'Outside click keeps its newly focused editor')

    // Exercise an actual native IME composition while the editor remains the focused owner.
    await win.webContents.debugger.sendCommand('Input.imeSetComposition', { text: '继续', selectionStart: 2, selectionEnd: 2 })
    const composing = await focus(); await hover()
    assert.deepEqual(await focus(), composing, 'Hover preserves the active native composition and caret')
    await away(); await waitFor(closed)
    await win.webContents.debugger.sendCommand('Input.insertText', { text: '继续' })

    await waitFor(`${editor}.textContent.includes('继续')`)
    const committed = (await focus()).text
    assert.equal(committed.replace('继续', ''), before.focus.text, 'A single IME commit retains the complete draft around the caret')
    assert.deepEqual(await terminal(), before.terminal, 'Mailbox hover and a single-line IME commit retain terminal geometry')
    await evaluate(`${trigger}.focus()`)
    for (const type of ['keyDown', 'keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',
      { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) })
    await waitFor(opened)
    result.stage = { width, state: 'mailbox-inputs' }
    await choose('user')
    const inputs = folder('user')
    await waitFor(`${inputs}.textContent.includes('native-without-time')`)
    const outgoing = ['timeline-new', 'native-new', 'timeline-tie-a', 'timeline-tie-b', 'native-old', 'timeline-old', 'native-without-time']
    assert.deepEqual(await recorded(), outgoing, 'Actual mixed-source history is uniformly newest first with stable ties and missing time last')
    const pending = await previews('button[data-record-key^="queue:"]')
    assert.deepEqual(pending, ['queue-first', 'queue-second'], 'Pending messages retain their actual delivery order')
    assert.equal(await evaluate(`(${inputs}.querySelector('[data-operation-id]').compareDocumentPosition(${inputs}.querySelector('[aria-label="Recorded input history"]')) & Node.DOCUMENT_POSITION_FOLLOWING)!==0`), true)
    const earlier = `([...${inputs}.querySelectorAll('.input-history__sources button')].find(button=>button.textContent==='继续查找原生记录'))`
    await reveal(earlier); await click(earlier)
    await waitFor(`${inputs}.textContent.includes('native-earlier')`)
    const afterEarlier = [...outgoing.slice(0, -1), 'native-earlier', outgoing.at(-1)]
    assert.deepEqual(await recorded(), afterEarlier, 'Earlier paging preserves newest-first display and original missing-time entry')
    await frame(width, 'mailbox-recent-outbox')
    for (const text of pending) {
      const copy = `${inputs}.querySelector('[data-operation-id="${width}-${text}"] .composer-pending__copy')`
      await reveal(copy); await click(copy)
      await waitFor(`identityMenu.facts().clipboard.at(-1)===${JSON.stringify(text)}`)
    }
    assert.deepEqual((await evaluate('identityMenu.facts()')).queues, before.facts.queues, 'Copying pending messages does not reorder or send them')

    await choose('system')
    await waitFor(`!${count('system')}`)
    const system = await evaluate(`Array.from(${folder('system')}.querySelectorAll('.composer-mailbox__row[data-record-key]')).map(e=>({step:e.dataset.recordKey,time:e.querySelector('time')?.dateTime??null,text:e.textContent}))`)
    assert.equal(system.length, 3, 'Native System observations contain both known owners and the unknown queue')
    assert.deepEqual(system.map(item => item.time), [_hygiene_fixtureIso(23797200000), _hygiene_fixtureIso(23796600000), null])
    assert.match(system[2].step, /^notice:queue:/, 'The queue has no invented observation timestamp')
    await frame(width, 'mailbox-recent-system')
    await evaluate(("identityMenu.mailboxConnectionTime(Date.parse('" + _hygiene_fixtureIso(23797800000, "second") + "'))")); await painted()
    assert.equal(await unread('system'), false, 'Changing display time alone does not mark a notice unread')
    assert.equal(await evaluate(`${folder('system')}.querySelector('.composer-mailbox__row[data-record-key] time').dateTime`), _hygiene_fixtureIso(23797800000))

    await close(); assert.equal(await evaluate(`document.activeElement===${trigger}`), true, 'Escape inside content returns to the same Mailbox entry')
    assert.deepEqual(await evaluate('identityMenu.progressFacts()'), progressBefore, 'Mailbox reading never observes Automation')
    result.stage = { width, state: 'header-automation' }
    const firstOpen = await terminal()
    await openProgress()
    assert.deepEqual(await terminal(), firstOpen, 'The open Automation editor does not resize the terminal')
    await reveal(minutes); await click(minutes); win.webContents.selectAll()
    await key('Backspace', 'Backspace', 8); await win.webContents.insertText('23')
    await waitFor(`${minutes}.value==='23'`); await away(); await delay(230)
    assert.equal(await evaluate(visible(minutes)), true, 'The Automation editor stays open after the mouse leaves')
    await frame(width, 'automation-edit-pinned')
    await closeProgress()
    const firstClose = await terminal()
    assert.deepEqual(firstClose, firstOpen, 'Opening, editing and closing Automation keeps the original terminal geometry and resize count')
    const p = await point(trigger)
    await win.webContents.debugger.sendCommand('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...p, id: 1 }] })
    await win.webContents.debugger.sendCommand('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await waitFor(opened); await choose('user')
    await away(); await delay(230); assert.equal(await evaluate(opened), true, 'Touch opening remains usable without hover')
    await click(`${panel}.querySelector('[aria-label="Close mailbox"]')`)
    await waitFor(closed)
    const reopen = await terminal()
    await openProgress()
    assert.equal(await evaluate(`${minutes}.value`), '23', 'Touch mailbox navigation preserves the original unsent automation settings')
    await closeProgress()
    const reclosed = await terminal()
    assert.deepEqual(reclosed, reopen, 'Reopening Automation keeps the original terminal geometry and resize count')
    const after = { focus: await focus(), terminal: await evaluate('identityMenu.terminal()'), facts: await evaluate('identityMenu.facts()') }
    assert.deepEqual(after.terminal, before.terminal, 'Mailbox hover, sorting and editing preserve the same xterm and geometry')
    assert.deepEqual(after.facts.tab, before.facts.tab, 'Mailbox operations preserve the original Tab/Region layout')
    assert.deepEqual(after.facts.queues, before.facts.queues)
    assert.equal(await evaluate(`${editor}.textContent`), committed, 'Mailbox navigation and Automation preserve the exact committed draft')
    result.mailboxBehavior.push({ width, before, outgoing, afterEarlier, pending, system, composing, automationTerminal: { firstOpen, firstClose, reopen, reclosed }, after })
  }
  result.mailboxInputs = await evaluate('identityMenu.mailboxInputs()')
  assert.ok(result.mailboxInputs.length > 0, 'Actual input observations are nonempty')
  for (const pointerType of ['mouse', 'touch']) assert.ok(result.mailboxInputs.some(event => event.trusted && event.pointerType === pointerType), 'Trusted ' + pointerType + ' inputs reach the actual product')
  assert.ok(result.mailboxInputs.some(event => event.trusted && event.type === 'compositionstart'), 'Native composition actually started')
  assert.equal(result.mailboxBehavior.length, 2)
}
