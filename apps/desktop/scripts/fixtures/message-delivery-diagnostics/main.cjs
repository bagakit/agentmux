const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises'), path = require('node:path'), { createHash } = require('node:crypto')
const [html, privateRoot, evidence, only] = process.argv.slice(2)
app.setPath('userData', path.join(privateRoot, 'user-data'))
app.setPath('sessionData', path.join(privateRoot, 'session-data'))
const result = { schema: 'agentmux.message-delivery-diagnostics.visual.v1', passed: false, frames: [], events: [], captureOnly: true, aestheticReview: 'not-performed', userRunTouched: false, captureScope: only || 'all' }
let win
const evaluate = value => win.webContents.executeJavaScript(value)
const delay = value => new Promise(resolve => setTimeout(resolve, value))
const surface = `document.querySelector('[data-workbench-region-id="region-actions-target"]')`
const mailbox = `${surface}.querySelector('.composer-mailbox')`
const diagnostic = `${mailbox}.querySelector('.message-delivery-failure')`
async function waitFor(expression) { for (let i = 0; i < 120; i++) { if (await evaluate(expression)) return; await delay(25) } throw Error('Timeout: ' + expression) }
async function key(key, code, value) { for (const type of ['keyDown', 'keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: value,
  ...(type === 'keyDown' && (key === ' ' || key === 'Enter') ? { text: key === 'Enter' ? '\r' : ' ', unmodifiedText: key === 'Enter' ? '\r' : ' ' } : {}) }) }
async function click(expression, touch = false) {
  await evaluate(`(()=>{const e=${expression};if(!e)throw Error('Missing target: '+${JSON.stringify(expression)});e.scrollIntoView({block:'nearest'})})()`)
  await painted()
  const point = await evaluate(`(()=>{const e=${expression},r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return{x,y,height:r.height,hit:e.contains(document.elementFromPoint(x,y))}})()`)
  const { x, y } = point
  if (touch) {
    assert.ok(point.height >= 44 && point.hit, 'Touch reaches a visible 44px target')
    await win.webContents.debugger.sendCommand('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await win.webContents.debugger.sendCommand('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } else {
    for (const type of ['mousePressed', 'mouseReleased']) await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
  }
}
async function painted() { await evaluate('(async()=>{await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame)})()'); await delay(100) }
async function capture(width, state, settle = true) {
  if (settle) await painted()
  const file = `${width}-${state}.png`, png = (await win.webContents.capturePage()).toPNG()
  assert.ok(png.length > 0); await fs.writeFile(path.join(evidence, file), png)
  result.frames.push({ width, state, file, sha256: createHash('sha256').update(png).digest('hex') })
}
async function pendingNavigationScene(width) {
  const touch = width === 320
  const entries = await evaluate(`deliveryDiagnostics.seedPendingNavigation(${JSON.stringify(touch ? 'light' : 'dark')})`)
  const strip = "document.querySelector('.composer-pending:not([hidden])')"
  const card = index => `${strip}.querySelector('[data-queue-index="${index}"]')`
  const terminal = `${surface}.querySelector('.xterm')`
  const originalFacts = `(() => {
    const { drafts, queues, sessions } = deliveryDiagnostics.facts()
    return { drafts, queues, sessions, terminal: ${terminal}.getBoundingClientRect().toJSON() }
  })()`
  await waitFor(`${strip}?.dataset.positioned === 'true' && ${terminal}`)
  const before = await evaluate(originalFacts)
  await capture(width, 'pending-navigation-rest')
  let index = 0
  if (!touch) {
    await evaluate(`${card(0)}.focus()`)
    const point = await evaluate(`(() => { const rect = ${card(0)}.getBoundingClientRect(); return { x: rect.x + 24, y: rect.y + rect.height / 2 } })()`)
    await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
    for (const next of [1, 2]) {
      await key('ArrowDown', 'ArrowDown', 40)
      assert.equal(await evaluate(`document.activeElement === ${card(next)} && ${card(next)}.dataset.selected === 'true'`), true,
        'Focused and selected pending card advance together under a stationary mouse')
    }
    await key('ArrowUp', 'ArrowUp', 38)
    index = 1
    assert.equal(await evaluate(`document.activeElement === ${card(index)} && ${card(index)}.dataset.selected === 'true'`), true)
  }
  const fullText = `${card(index)}.querySelector('.composer-pending__more')`
  assert.equal(await evaluate(`${fullText}.textContent.trim()`), `${index + 1}/3`)
  assert.match(await evaluate(`${fullText}.getAttribute('aria-label')`), /^全文/)
  await capture(width, touch ? 'pending-navigation-touch' : 'pending-navigation-keyboard')
  await click(fullText, touch)
  const record = `${mailbox}.querySelector('[data-record-key="queue:${entries[index].operationId}"]')`
  await waitFor(`${record}?.textContent.includes(${JSON.stringify(entries[index].text)})`)
  assert.deepEqual(await evaluate(originalFacts), before, 'Full text selection preserves both drafts, the original queue, Sessions and terminal geometry')
  await capture(width, 'pending-navigation-original')
  result.events.push({ width, interaction: touch ? 'touch' : 'keyboard and mouse', originalOperationId: entries[index].operationId })
}
async function journalWaitingScene(width) {
  const touch = width === 320
  const seeded = await evaluate(`deliveryDiagnostics.seedJournalWait(${JSON.stringify(touch ? 'light' : 'dark')})`)
  const terminal = `${surface}.querySelector('.xterm')`
  const trigger = `${surface}.querySelector('.composer__mailbox')`
  await waitFor(`${trigger} && ${terminal}`)
  await evaluate(`${trigger}.focus()`)
  await key(' ', 'Space', 32)
  await waitFor(`${mailbox}.matches(':popover-open')`)
  await click(`${mailbox}.querySelector('[role="tab"][id$="-user-tab"]')`)
  const row = `${mailbox}.querySelector('[data-input-mailbox-key] .composer-mailbox__row')`
  await waitFor(`Boolean(${row})`)
  await click(row)
  const record = `${mailbox}.querySelector('.composer-mailbox__detail')`
  const disclosure = `${record}.querySelector('.message-delivery-disclosure')`
  const toggle = `${disclosure}.querySelector('summary')`
  const actions = `${disclosure}.querySelector('[data-original-input-waiting]')`
  const stop = `${actions}.querySelector('[data-input-wait-action="stop"]')`
  const ack = `${actions}?.querySelector('[data-input-stop-outcome]')`
  const snapshot = `(() => {
    const { drafts, queues, sessions } = deliveryDiagnostics.facts()
    return { drafts, queues, sessions, terminal: ${terminal}.getBoundingClientRect().toJSON() }
  })()`
  await waitFor(`Boolean(${disclosure})`)
  const original = await evaluate(snapshot)
  assert.equal(await evaluate(`${record}.textContent.includes(${JSON.stringify(seeded.text)})`), true)
  assert.equal(await evaluate(`Boolean(${record}.querySelector('[data-original-input-waiting]'))`), false)
  assert.deepEqual(await evaluate('deliveryDiagnostics.journalActions()'), [])
  await capture(width, 'journal-closed')
  if (touch) {
    await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true })
    await waitFor("matchMedia('(pointer: coarse)').matches")
    await click(toggle, true)
    await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: false })
  } else {
    await evaluate(`${toggle}.focus()`)
    await key('Enter', 'Enter', 13)
  }
  await waitFor(`${disclosure}.open && ${actions}?.checkVisibility()`)
  assert.deepEqual(await evaluate(`[...${actions}.querySelectorAll('[data-input-wait-action]')].map(node=>node.dataset.inputWaitAction)`), ['rejoin', 'check', 'stop'])
  assert.equal(await evaluate(`Boolean((${disclosure}.querySelector('.message-delivery-failure__next').compareDocumentPosition(${actions}) &
    Node.DOCUMENT_POSITION_FOLLOWING) && (${actions}.compareDocumentPosition(${disclosure}.querySelector('.message-delivery-failure__details')) &
    Node.DOCUMENT_POSITION_FOLLOWING))`), true)
  assert.deepEqual(await evaluate('deliveryDiagnostics.journalActions()'), [])
  await capture(width, 'journal-open')
  await click(stop)
  await waitFor(`deliveryDiagnostics.journalActions().length === 1`)
  const [call] = await evaluate('deliveryDiagnostics.journalActions()')
  assert.equal(call.action, 'stop')
  assert.deepEqual(call.args.slice(0, 2), [seeded.control, seeded.ref])
  await evaluate(`${toggle}.focus()`)
  await key(' ', 'Space', 32)
  await waitFor(`!${disclosure}.open && ${actions} && !${actions}.checkVisibility()`)
  await evaluate('deliveryDiagnostics.finishJournalStop()')
  await waitFor(`${ack}?.dataset.inputStopOutcome === 'stopped-before-dispatch'`)
  assert.equal(await evaluate(`${ack}.checkVisibility()`), false)
  assert.equal(await evaluate(`document.activeElement === ${toggle}`), true)
  await capture(width, 'journal-closed-after-ack')
  await key('Enter', 'Enter', 13)
  await waitFor(`${disclosure}.open && ${ack}?.checkVisibility()`)
  assert.match(await evaluate(`${ack}.textContent`), /原消息保留/)
  assert.deepEqual(await evaluate('deliveryDiagnostics.journalActions()'), [call])
  assert.deepEqual(await evaluate(snapshot), original)
  await capture(width, 'journal-reopened-ack')
  result.events.push({ width, kind: 'journal-wait', touch, original: seeded.ref, stop: call, ackRetained: true, draftsAndTerminalUnchanged: true })
}
async function pendingDisclosureScene(width, appearance) {
  const strip = "document.querySelector('.composer-pending[data-positioned=true]')"
  const card = `${strip}.querySelector('.composer-pending__card')`
  const toggle = `${card}.querySelector('.composer-pending__disclosure')`
  const panel = `${card}.querySelector('.composer-pending__details')`
  const terminal = `${surface}.querySelector('.xterm')`
  const seed = await evaluate(`deliveryDiagnostics.seed('density', ${JSON.stringify(appearance)})`)
  await waitFor(`${strip} && ${terminal}`)
  await capture(width, `pending-${appearance}-collapsed`)
  const before = await evaluate(`(() => ({
    draft: deliveryDiagnostics.facts().drafts, queues: deliveryDiagnostics.facts().queues,
    sessions: deliveryDiagnostics.facts().sessions, terminal: ${terminal}.getBoundingClientRect().toJSON(),
    op: ${card}.dataset.operationId, first: ${card}.firstElementChild.className,
    descriptions: ${card}.querySelectorAll('.composer-pending__disclosure').length,
    duplicate: ${card}.querySelectorAll('.message-delivery-failure, .composer-pending__retry').length
  }))()`)
  assert.equal(before.op, seed.operationId)
  assert.equal(before.first, 'composer-pending__preview', 'Original preview comes before any state')
  assert.equal(before.descriptions, 1, 'Exactly one short status owns the disclosure')
  assert.equal(before.duplicate, 0, 'Collapsed row does not repeat the short state or mount a diagnosis')
  assert.equal(await evaluate(`${toggle}.getAttribute('aria-expanded')`), 'false')
  assert.equal(await evaluate(`${toggle}.textContent.trim()`), '', 'The collapsed status uses one icon')
  assert.match(await evaluate(`${toggle}.title`), /原消息已保存/)
  assert.equal(await evaluate(`Boolean(${card}.querySelector('.composer-pending__more svg'))`), true, 'The Outbox action uses its icon')
  assert.doesNotMatch(await evaluate(`${card}.querySelector('.composer-pending__more').textContent`), /全文/)
  await evaluate(`${toggle}.focus()`)
  await key('Enter', 'Enter', 13)
  await waitFor(`Boolean(${panel})`)
  assert.deepEqual(await evaluate(`${terminal}.getBoundingClientRect().toJSON()`), before.terminal, 'Opening details preserves the terminal rectangle')
  const detail = `${panel}.querySelector('.message-delivery-failure')`
  assert.equal(await evaluate(`${toggle} === document.activeElement`), true)
  assert.match(await evaluate(`${detail}.textContent`), /原消息已保存/)
  assert.equal(await evaluate(`${detail}.querySelectorAll('.message-delivery-failure__heading').length`), 0)
  await capture(width, `pending-${appearance}-expanded`)
  const technical = `${detail}.querySelector('.message-delivery-failure__details > summary')`
  await click(technical)
  await waitFor(`${technical}.parentElement.open && ${detail}.querySelector('pre').textContent.includes(${JSON.stringify(seed.operationId)})`)
  const copy = `${detail}.querySelector('button[aria-label="复制完整资料"]')`
  await click(copy)
  await waitFor("deliveryDiagnostics.facts().copies.length === 1")
  assert.match(await evaluate('deliveryDiagnostics.facts().copies.at(-1)'), /END_OF_RECEIVED_ERROR/)
  assert.equal(await evaluate(`(() => { const r = ${toggle}.getBoundingClientRect(); return ${toggle}.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) })()`), true,
    'The original disclosure stays reachable after scrolling to the full diagnostic')
  await capture(width, `pending-${appearance}-technical`)
  await evaluate(`${copy}.focus()`)
  assert.equal(await evaluate(`${copy} === document.activeElement`), true)
  await key('Escape', 'Escape', 27)
  await waitFor(`!${panel}`)
  assert.equal(await evaluate(`${toggle} === document.activeElement`), true)
  await key(' ', 'Space', 32)
  await waitFor(`Boolean(${panel})`)
  await click(toggle)
  await waitFor(`!${panel}`)
  if (width === 320) {
    await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true })
    await waitFor("matchMedia('(pointer: coarse)').matches")
    await painted()
    const touchTerminal = await evaluate(`${terminal}.getBoundingClientRect().toJSON()`)
    for (const open of [true, false]) {
      await painted()
      const point = await evaluate(`(() => { const { x, y, width, height } = ${toggle}.getBoundingClientRect(); return { x: x + width / 2, y: y + height / 2, height, hit: ${toggle}.contains(document.elementFromPoint(x + width / 2, y + height / 2)) } })()`)
      assert.ok(point.height >= 44 && point.hit, 'The coarse pointer can reach a visible 44px status target')
      await win.webContents.debugger.sendCommand('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: point.x, y: point.y }] })
      await win.webContents.debugger.sendCommand('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await waitFor(`Boolean(${panel}) === ${open}`)
      await painted()
      assert.deepEqual(await evaluate(`${terminal}.getBoundingClientRect().toJSON()`), touchTerminal, 'Details preserve the terminal rectangle in coarse-pointer mode')
    }
    await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: false })
    await waitFor("!matchMedia('(pointer: coarse)').matches")
  }
  await painted()
  const after = await evaluate(`(() => ({drafts: deliveryDiagnostics.facts().drafts,
    queues: deliveryDiagnostics.facts().queues, sessions: deliveryDiagnostics.facts().sessions, terminal: ${terminal}.getBoundingClientRect().toJSON()}))()`)
  assert.deepEqual(after, { drafts: before.draft, queues: before.queues, sessions: before.sessions, terminal: before.terminal },
    'Reading original details keeps draft, queue, Run identity and original terminal geometries')
  result.events.push({ width, appearance, originalOperation: seed.operationId, terminalAndQueuePreserved: true })
}

async function queuedEditorScene(width, appearance) {
  const floating = "document.querySelector('.composer-pending[data-positioned=true]')"
  const card = `${floating}.querySelector('.composer-pending__card')`
  const preview = `${card}.querySelector('.composer-pending__preview')`
  const editor = `${card}.querySelector('.composer-queued-editor')`
  const field = `${editor}.querySelector('textarea')`
  const save = `${editor}.querySelector('[aria-label="保存待发消息"]')`
  const copy = `${editor}.querySelector('.composer-pending__copy')`
  const resize = `${editor}.querySelector('.composer-edit-footer button[aria-controls]')`
  const cancel = `[...${editor}.querySelectorAll('.composer-edit-footer button')].find(button=>button.textContent==='取消')`
  const long = width === 320
  const seed = await evaluate(`deliveryDiagnostics.seedQueuedEditor(${JSON.stringify(appearance)},${long})`)
  await waitFor(`${floating}?.querySelector('.composer-pending__preview:enabled')`)
  await painted()
  const terminal = `${surface}.querySelector('.xterm')`
  await waitFor(`Boolean(${terminal})`)
  const before = await evaluate(`(()=>{window.queuedEditorFixtureTerminal=${terminal};return{terminal:${terminal}.getBoundingClientRect().toJSON(),facts:deliveryDiagnostics.facts()}})()`)
  await click(preview)
  await waitFor(`${editor}?.contains(document.activeElement)`)
  await painted()
  const geometry = await evaluate(`(()=>{const c=${card},e=${editor},f=${field},s=${save};
    const rect=node=>node.getBoundingClientRect().toJSON()
    const ink=getComputedStyle(f)
    const parts=[${copy},${cancel},s,${resize}]
    return {card:rect(c),owner:rect(${surface}),field:rect(f),footer:rect(e.querySelector('.composer-edit-footer')),
      title:e.querySelector('label').textContent, focus:f===document.activeElement, scrolls:f.scrollHeight>f.clientHeight,
      fullButtons:parts.every(button=>{const r=rect(button);return button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}),
      copy:rect(parts[0]),cancel:rect(parts[1]),save:rect(s),terminal:rect(${terminal}),sameTerminal:window.queuedEditorFixtureTerminal===${terminal},
      cardBorder:getComputedStyle(c).borderTopColor,fieldOutline:ink.outlineColor,
      textLine:parseFloat(ink.lineHeight), fieldPadding:parseFloat(ink.paddingBlockStart),
      spareSpace:f.clientHeight-Math.ceil(parseFloat(ink.lineHeight)+parseFloat(ink.paddingBlockStart)+parseFloat(ink.paddingBlockEnd))}})()`)
  assert.equal(geometry.title, '编辑待发消息')
  assert.ok(geometry.focus && geometry.fullButtons && geometry.sameTerminal)
  assert.ok(geometry.field.width >= Math.min(geometry.owner.width, 360) - 56, 'The real editor gives the message a full-width field')
  assert.ok(geometry.card.x >= geometry.owner.x && geometry.card.right <= geometry.owner.right)
  assert.ok(geometry.field.bottom < geometry.footer.top && geometry.copy.right < geometry.cancel.x && geometry.cancel.right <= geometry.save.x)
  assert.ok(Math.abs(geometry.footer.right - geometry.save.right) < 2, 'The shared footer aligns the primary action on its right edge')
  assert.notEqual(geometry.cardBorder, geometry.fieldOutline, 'The card does not repeat the focused field outline')
  if (!long) assert.ok(geometry.spareSpace <= 2, 'The short queued draft must not reserve a blank text line')
  assert.ok(geometry.fieldPadding <= 4, 'The queued editor keeps a compact text inset')
  assert.equal(geometry.scrolls, long)
  assert.deepEqual(geometry.terminal, before.terminal)
  await capture(width, `queued-editor-${appearance}`)

  const insert = async text => {
    await evaluate(`${field}.focus();${field}.select()`)
    await win.webContents.debugger.sendCommand('Input.insertText', { text })
    await waitFor(`${field}.value===${JSON.stringify(text)}`)
  }
  const edited = '只更新这条待发消息。\n继续保留当前输入草稿。'
  let expanded
  if (long) {
    await evaluate(`window.queuedEditorOriginalField=${field};${field}.setSelectionRange(2, 8, 'backward')`)
    await click(resize)
    await waitFor(`${resize}.getAttribute('aria-expanded')==='true'`)
    await painted()
    expanded = await evaluate(`(() => {
      const f=${field},toggle=${resize},r=toggle.getBoundingClientRect(),save=${save}.getBoundingClientRect()
      return { sameNode: f===queuedEditorOriginalField, value:f.value, selection:[f.selectionStart,f.selectionEnd,f.selectionDirection],
        fieldHeight:f.getBoundingClientRect().height, scrolls:f.scrollHeight>f.clientHeight, terminal:${terminal}.getBoundingClientRect().toJSON(),
        fieldFocused:document.activeElement===f, control:toggle.getAttribute('aria-controls')===f.id,
        actionReachable:${save}.contains(document.elementFromPoint(save.x+save.width/2,save.y+save.height/2)) && toggle.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)) }
    })()`)
    assert.ok(expanded.fieldHeight > geometry.field.height, 'The expanded original queue textarea must give long drafts more room')
    assert.ok(expanded.sameNode && expanded.control && expanded.actionReachable && expanded.fieldFocused, JSON.stringify(expanded))
    assert.deepEqual(expanded.terminal, before.terminal)
    assert.deepEqual(expanded.selection, [2, 8, 'backward'])
    assert.equal(expanded.value, seed.entry.text)
    await capture(width, `queued-editor-expanded-${appearance}`)
  }
  if (long) {
    await insert(Array.from({ length: 24 }, (_, index) => `原正文第 ${index + 1} 行`).join('\n'))
    assert.ok(await evaluate(`${field}.scrollHeight>${field}.clientHeight`), 'An expanded field still bounds and scrolls very long drafts')
    await key('Tab', 'Tab', 9)
    await key('Tab', 'Tab', 9)
    assert.equal(await evaluate(`document.activeElement===${resize}`), true, 'The original size toggle remains reachable by keyboard')
    await key(' ', 'Space', 32)
    await waitFor(`${resize}.getAttribute('aria-expanded')==='false'`)
    assert.equal(await evaluate(`document.activeElement===${resize}`), true, 'Keyboard activation keeps its original focus')
    await evaluate(`${field}.focus({preventScroll:true})`)
    for (const type of ['keyDown', 'keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key:'z', code:'KeyZ',
      modifiers: process.platform === 'darwin' ? 4 : 2, windowsVirtualKeyCode:90, ...(type === 'keyDown' ? { commands:['undo'] } : {}) })
    await waitFor(`${field}.value===${JSON.stringify(seed.entry.text)}`)
    assert.equal(await evaluate(`${field}===queuedEditorOriginalField`), true, 'Closing the expanded view retains the native undo stack')
    expanded.undoRestoredOriginal = true
  }
  await insert(edited)
  await click(copy)
  await waitFor(`deliveryDiagnostics.facts().copies.at(-1)===${JSON.stringify(seed.entry.text)}`)
  await click(cancel)
  await waitFor(`!${card}.querySelector('textarea')`)
  assert.deepEqual((await evaluate('deliveryDiagnostics.facts()')).queues, before.facts.queues)
  await click(preview)
  await waitFor(`${editor}?.contains(document.activeElement)`)
  await insert(edited)
  if (width === 320 && appearance === 'light') {
    await evaluate(`deliveryDiagnostics.changeQueuedEditorOriginal(${JSON.stringify(seed.sessionId)},${JSON.stringify(seed.entry.operationId)},${JSON.stringify(seed.entry.text)})`)
    await click(save)
    await waitFor(`${editor}.querySelector('[role=alert]')`)
    assert.equal(await evaluate(`${field}.value`), edited, 'A stale save preserves the edited text')
    assert.equal(await evaluate(`document.getElementById(${field}.getAttribute('aria-describedby'))===${editor}.querySelector('[role=alert]')`), true,
      'The field describes the original save error')
    await painted()
    assert.ok(await evaluate(`(()=>{
      const list=${floating}.querySelector('.composer-pending__cards'), viewport=list.getBoundingClientRect()
      const feedback=${editor}.querySelector('[role=alert]').parentElement, rect=feedback.getBoundingClientRect()
      return rect.top>=viewport.top-1 && ${save}.getBoundingClientRect().bottom<=viewport.bottom+1 &&
        feedback.scrollHeight<=feedback.clientHeight+1
    })()`), 'The original conflict and Save remain fully readable and visible at the narrow width')
    await capture(width, 'queued-editor-conflict')
    await key('Escape', 'Escape', 27)
    await waitFor(`!${card}.querySelector('textarea')`)
    await click(preview)
    await waitFor(`${editor}?.contains(document.activeElement)`)
    await insert(edited)
  }
  await click(save)
  await waitFor(`!${card}.querySelector('textarea')`)
  const after = await evaluate('deliveryDiagnostics.facts()')
  assert.deepEqual(after.queues[seed.sessionId], [{ ...seed.entry, text: edited }])
  assert.deepEqual(after.drafts, before.facts.drafts)
  assert.deepEqual(after.sessions, before.facts.sessions)
  if (width === 320 && appearance === 'light') {
    await evaluate(`${surface}.querySelector('.composer__mailbox').focus()`)
    await key(' ', 'Space', 32)
    await waitFor(`${mailbox}.matches(':popover-open')`)
    await click(`${mailbox}.querySelector('[data-operation-id="${seed.entry.operationId}"] [aria-label="编辑这条待发消息"]')`)
    const mailboxField = `${mailbox}.querySelector('.composer-queued-editor textarea')`
    await waitFor(`document.activeElement===${mailboxField}`)
    await evaluate(`${mailboxField}.select()`)
    await win.webContents.debugger.sendCommand('Input.insertText', { text: '仅编辑邮箱里的候选文字。' })
    await waitFor(`${mailboxField}.value==='仅编辑邮箱里的候选文字。'`)
    assert.ok(await evaluate(`(()=>{
      const footer=${mailbox}.querySelector('.composer-edit-footer')
      const [cancel, save]=footer.querySelectorAll('.composer-edit-footer__actions button')
      return save.classList.contains('primary-button') && getComputedStyle(save).backgroundColor!==getComputedStyle(cancel).backgroundColor
    })()`), 'Mailbox context preserves the shared primary and secondary treatments')
    await capture(width, 'mailbox-queued-editor-light')
    await key('Escape', 'Escape', 27)
    await waitFor(`!${mailboxField}`)
    assert.deepEqual((await evaluate('deliveryDiagnostics.facts()')).queues, after.queues)
  }
  result.events.push({ width, appearance, geometry, expanded, copyCancelSavePassed: true })
}

async function annotationEditorScene(width, appearance) {
  await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width, height: width === 320 ? 540 : 740, deviceScaleFactor: 1, mobile: false })
  const original = '.log-turn__body'
  const editor = "document.querySelector('.log-turn__annotation:not([hidden])')"
  const field = `${editor}.querySelector('textarea')`
  const send = `${editor}.querySelector('[aria-label="发送批注"]')`
  const add = `${editor}.querySelector('[aria-label="将批注加入回复草稿"]')`
  await evaluate(`annotationPreview.theme(${JSON.stringify(appearance)})`)
  const passage = `[...document.querySelectorAll('${original} p')].find(p=>p.textContent.includes('The second repeated phrase'))`
  await waitFor(`Boolean(${passage})`)
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', x: width / 2, y: 260, deltaY: -3000, deltaX: 0 })
  await evaluate(`${passage}.scrollIntoView({block:'center'})`)
  await painted()
  await evaluate(`(()=>{
    const paragraph=[...document.querySelectorAll('${original} p')].find(p=>p.textContent.includes('The second repeated phrase'))
    const node=paragraph.firstChild
    const range=document.createRange()
    const quote='The second repeated phrase is the passage we want to discuss.'
    const start=node.textContent.indexOf(quote)
    range.setStart(node,start);range.setEnd(node,start+quote.length)
    const selection=getSelection();selection.removeAllRanges();selection.addRange(range)
    paragraph.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}))
  })()`)
  await waitFor("document.querySelector('.conversation-selection-actions')?.style.visibility==='visible'")
  await click("document.querySelector('.conversation-selection-actions button:first-child')")
  await waitFor(`${editor}?.style.visibility==='visible' && document.activeElement===${field}`)
  const readField = () => evaluate(`(() => {
    const field=${field}
    const ids=field.getAttribute('aria-describedby')?.split(' ')??[]
    return {label:field.ownerDocument.getElementById(field.getAttribute('aria-labelledby'))?.textContent,
      nativeLabel:field.closest('label')?.control===field,
      descriptions:ids.map(id=>{const node=field.ownerDocument.getElementById(id);return {text:node?.textContent,role:node?.getAttribute('role')}}),
      invalid:field.getAttribute('aria-invalid')}
  })()`)
  const initialField = await readField()
  assert.equal(initialField.label,'批注内容')
  assert.equal(initialField.nativeLabel,true)
  assert.ok(initialField.descriptions.some(item=>item.text?.includes('回车换行')), 'Original annotation field must describe its help')
  await evaluate(`(() => {window.annotationOriginalField=${field};window.annotationOriginalPassage=${passage};window.annotationOriginalText=annotationOriginalPassage.firstChild})()`)
  assert.equal(await evaluate(`${send}.disabled && ${add}.disabled`), true)
  const draft = await evaluate('annotationPreview.draft()')
  const note = width === 320
    ? '请核对这段里第二处相同表述的来源。\n\n这条批注需要和原文一起保留，方便之后逐项对照。\n\n只把确认过的部分加入本轮回复。'
    : '请核对这段里第二处相同表述的来源。'
  await win.webContents.debugger.sendCommand('Input.insertText', { text: note })
  await waitFor(`${field}.value===${JSON.stringify(note)} && !${send}.disabled`)
  await painted()
  const geometry = await evaluate(`(()=>{
    const edit=${editor}, footer=edit.querySelector('.composer-edit-footer'), input=${field}
    const rect=node=>node.getBoundingClientRect().toJSON()
    return {card:rect(edit), field:rect(input), footer:rect(footer), send:rect(${send}), add:rect(${add}),
      primary:[...footer.querySelectorAll('.primary-button')].map(button=>button.getAttribute('aria-label')),
      quote:edit.querySelector('blockquote').textContent.trim()}
  })()`)
  assert.equal(geometry.quote, 'The second repeated phrase is the passage we want to discuss.')
  assert.deepEqual(geometry.primary, ['发送批注'])
  assert.ok(geometry.card.x >= 0 && geometry.card.right <= width && geometry.field.width >= geometry.card.width - 26)
  assert.ok(geometry.add.right <= geometry.send.x)
  assert.ok(Math.abs(geometry.footer.right - geometry.send.right) < 2, 'The shared footer aligns the primary action on its right edge')
  await capture(width, `annotation-editor-${appearance}`)
  await click(`${editor}.querySelector('[aria-label="关闭批注"]')`)
  await waitFor(`!${editor}`)
  await click("document.querySelector('.conversation-annotation-recovery button')")
  await waitFor(`${editor}?.style.visibility==='visible' && ${field}.value===${JSON.stringify(note)}`)
  assert.equal(await evaluate('annotationPreview.draft()'), draft)
  if (width === 320 && appearance === 'light') {
    await evaluate(`(() => {
      const field=${field};field.focus({preventScroll:true});field.setSelectionRange(field.value.length,field.value.length)
      window.nativeAnnotationComposition=[]
      for(const type of ['compositionstart','compositionend']) field.addEventListener(type,event=>nativeAnnotationComposition.push({type,trusted:event.isTrusted}))
    })()`)
    await win.webContents.debugger.sendCommand('Input.imeSetComposition', { text:'校对', selectionStart:2, selectionEnd:2 })
    await waitFor(`${field}.value===${JSON.stringify(note+'校对')}`)
    await win.webContents.debugger.sendCommand('Input.insertText',{text:'校对'})
    await waitFor(`nativeAnnotationComposition.length===2`)
    const composition = await evaluate('nativeAnnotationComposition')
    assert.deepEqual(composition[0],{type:'compositionstart',trusted:true})
    assert.equal(composition[1].type,'compositionend')
    assert.equal(await evaluate(`${field}.value`),note+'校对')
    for(const type of ['keyDown','keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{
      type,key:'z',code:'KeyZ',modifiers:4,windowsVirtualKeyCode:90,...(type==='keyDown'?{commands:['undo']}:{}),
    })
    await waitFor(`${field}.value===${JSON.stringify(note)}`)
    await evaluate(`${field}.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',isComposing:true,bubbles:true,cancelable:true}))`)
    assert.equal(await evaluate(`${field}===annotationOriginalField && ${editor}?.style.visibility==='visible'`),true, 'Composing Escape keeps the original editor visible')
    await evaluate(`${field}.setSelectionRange(2,6)`)
    await evaluate('annotationPreview.failNextAdd()')
    await click(add)
    await waitFor(`${editor}?.querySelector('[role="alert"]')?.textContent.includes('Private draft handoff rejected')`)
    await waitFor(`document.activeElement===${field}`)
    const rejectedField = await readField()
    assert.ok(rejectedField.descriptions.some(item=>item.role==='alert' && item.text?.includes('Private draft handoff rejected')), 'Original annotation field must describe the original rejection')
    assert.equal(rejectedField.invalid,null,'An owner rejection does not invalidate the user’s text')
    const retained = await evaluate(`({node:${field}===annotationOriginalField,passage:${passage}===annotationOriginalPassage,
      text:${passage}.firstChild===annotationOriginalText, caret:[${field}.selectionStart,${field}.selectionEnd],
      value:${field}.value, quote:${editor}.querySelector('blockquote').textContent, draft:annotationPreview.draft()})`)
    assert.deepEqual(retained,{node:true,passage:true,text:true,caret:[2,6],value:note,
      quote:'The second repeated phrase is the passage we want to discuss.',draft})
    result.rejectedAnnotationField = { initialField, rejectedField, retained, composition }
    await capture(width, 'annotation-editor-draft-rejected')
  }
  await click(add)
  await waitFor(`!${editor}`)
  assert.ok(await evaluate(`annotationPreview.draft().includes(${JSON.stringify(note)}) && annotationPreview.draft().includes('The second repeated phrase')`))
  assert.deepEqual(await evaluate('annotationPreview.controls'), [])
  result.events.push({ width, appearance, geometry, originalDraftAndSelectionVerified: true })
}

async function sideQuestionScene(width, appearance) {
  await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width, height: 740, deviceScaleFactor: 1, mobile: false })
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: width === 640 ? 'reduce' : 'no-preference' }] })
  await evaluate(`annotationPreview.theme(${JSON.stringify(appearance)})`)
  const button = (scope, label) => `[...document.querySelectorAll(${JSON.stringify(scope + ' button')})].find(button=>button.textContent.trim()===${JSON.stringify(label)})`
  const select = async (scope, text) => {
    const passage = `[...document.querySelectorAll(${JSON.stringify(scope + ' .log-turn__body p')})].find(p=>p.textContent.includes(${JSON.stringify(text)}))`
    await waitFor(`Boolean(${passage})`)
    await evaluate(`(()=>{const p=${passage};p.scrollIntoView({block:'center'});const node=p.firstChild, range=document.createRange(), text=${JSON.stringify(text)}, start=node.textContent.indexOf(text);
      range.setStart(node,start);range.setEnd(node,start+text.length);getSelection().removeAllRanges();getSelection().addRange(range);p.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}))})()`)
    await waitFor("document.querySelector('.conversation-selection-actions')?.style.visibility==='visible'")
  }
  const question = '回执丢失后，为什么要按原请求标识查询？'
  const original = '先请一位同事核对原会话与 Run 身份，再模拟创建回执丢失。'
  await select('[data-side-original]', original)
  await capture(width, 'side-question-selection')
  await click(button('.conversation-selection-actions', '侧问'))
  const edit = `document.querySelector('.log-turn__annotation[aria-label="侧问"]')`
  await waitFor(`${edit}?.style.visibility==='visible' && document.activeElement===${edit}.querySelector('textarea')`)
  await win.webContents.debugger.sendCommand('Input.insertText', { text: question })
  await capture(width, 'side-question-edit')
  await click(button('.log-turn__annotation[aria-label="侧问"]', '预览侧问'))
  await waitFor("Boolean(document.querySelector('[data-current-fork-review]'))")
  await capture(width, 'side-question-confirmation')
  await click(button('[data-current-fork-review]', '在右侧提问'))
  const answer = '缺少回执时，按原请求标识查询已受理的操作。'
  await select('[data-side-answer]', answer)
  await capture(width, 'side-question-answer-selection')
  await click(button('.conversation-selection-actions', '引用回原对话'))
  await waitFor(`annotationPreview.draft().includes(${JSON.stringify(answer)})`)
  await capture(width, 'side-question-answer-in-draft')
  const [request] = await evaluate('annotationPreview.forkRequests')
  assert.equal(await evaluate('annotationPreview.forkRequests.length'), 1)
  assert.equal(request.destination.split, 'right')
  assert.equal(request.quote.quote, original); assert.equal(request.quote.note, question)
  assert.match(await evaluate('annotationPreview.draft()'), /^我会整理本周评审的验收清单。/)
  assert.deepEqual(await evaluate('annotationPreview.controls'), [])
  result.events.push({ width, appearance, requestId: request.requestId, quote: request.quote, rightSplit: true, answerAppended: true })
}

app.whenReady().then(async () => {
  try {
    await fs.mkdir(evidence, { recursive: true })
    win = new BrowserWindow({ show: false, width: 1281, height: 820, webPreferences: { backgroundThrottling: false, sandbox: false } })
    result.consoleErrors = []
    win.webContents.on('console-message', details => { if (details.level === 'error') result.consoleErrors.push(details.message) })
    const annotationQuery = { query: { 'compact-editor': '1', ...(only === 'side-question' ? { 'side-question': '1' } : {}) } }
    const annotation = only === 'annotation-editor' || only === 'side-question'
    await win.loadFile(html, annotation ? annotationQuery : undefined); win.webContents.debugger.attach('1.3')
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
    if (only === 'side-question') {
      for (const [width, appearance] of [[1150, 'dark'], [640, 'light']]) {
        result.stage = `${width}-side-question`
        if (result.events.length) await win.loadFile(html, annotationQuery)
        await waitFor('Boolean(window.annotationPreview)')
        await sideQuestionScene(width, appearance)
      }
      result.passed = true
      return
    }
    if (only === 'annotation-editor') {
      for (const width of [640, 320]) for (const appearance of ['dark', 'light']) {
        result.stage = `${width}-annotation-editor-${appearance}`
        if (result.events.length) await win.loadFile(html, annotationQuery)
        await waitFor('Boolean(window.annotationPreview)')
        await annotationEditorScene(width, appearance)
      }
      assert.equal(result.frames.length, 5)
      result.passed = true
      return
    }
    await waitFor('Boolean(window.deliveryDiagnostics)')
    if (only === 'pending-navigation') {
      for (const width of [640, 320]) {
        result.stage = `${width}-pending-navigation`
        if (result.events.length) await win.loadFile(html)
        await waitFor('Boolean(window.deliveryDiagnostics)')
        await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: width * 2 + 1, height: 820, deviceScaleFactor: 1, mobile: false })
        await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: width === 320 })
        await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: width === 320 ? 'reduce' : 'no-preference' }] })
        await pendingNavigationScene(width)
      }
      assert.equal(result.frames.length, 6)
      result.passed = true
      return
    }
    if (only === 'journal-wait') {
      for (const width of [640, 320]) {
        result.stage = `${width}-journal-wait`
        if (result.events.length) await win.loadFile(html)
        await waitFor('Boolean(window.deliveryDiagnostics)')
        await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: width * 2 + 1, height: 820, deviceScaleFactor: 1, mobile: false })
        await journalWaitingScene(width)
      }
      assert.equal(result.events.length, 2)
      assert.equal(result.frames.length, 8)
      result.passed = true
      return
    }
    if (only === 'pending-disclosure') {
      for (const width of [640, 320]) for (const appearance of ['dark', 'light']) {
        result.stage = `${width}-pending-disclosure-${appearance}`
        await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: width * 2 + 1, height: 820, deviceScaleFactor: 1, mobile: false })
        await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: width === 320 ? 'reduce' : 'no-preference' }] })
        await pendingDisclosureScene(width, appearance)
      }
      assert.equal(result.frames.length, 12)
      result.passed = true
      return
    }
    if (only === 'queued-editor') {
      for (const width of [640, 320]) for (const appearance of ['dark', 'light']) {
        result.stage = `${width}-queued-editor-${appearance}`
        await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: width * 2 + 1, height: 820, deviceScaleFactor: 1, mobile: false })
        await queuedEditorScene(width, appearance)
      }
      assert.equal(result.frames.length, 8)
      result.passed = true
      return
    }
    const kinds = ['preparation', 'unknown', 'legacy', 'compaction', 'first-wait', 'exhausted', 'observer', 'density']
    assert.ok(!only || kinds.includes(only), 'Only a named owning scene can be recaptured')
    for (const width of [640, 320]) for (const kind of only ? [only] : kinds) {
      result.stage = `${width}-${kind}`
      await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: width * 2 + 1, height: 820, deviceScaleFactor: 1, mobile: false })
      if (kind === 'observer') await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [
        { name: 'prefers-reduced-motion', value: width === 320 ? 'reduce' : 'no-preference' }
      ] })
      const seeded = await evaluate(`deliveryDiagnostics.seed(${JSON.stringify(kind)},${JSON.stringify(width === 640 ? 'dark' : 'light')})`)
      await waitFor(`${surface} && Boolean(${surface}.querySelector('.composer__mailbox'))`)
      await painted()
      await evaluate(`${surface}.querySelector('.composer__mailbox').focus()`); await key(' ', 'Space', 32)
      await waitFor(`${mailbox}.matches(':popover-open')`)
      await painted()
      const inputs = `${mailbox}.querySelector('[role="tab"][id$="-user-tab"]')`
      await click(inputs)
      await waitFor(`${inputs}.getAttribute('aria-selected')==='true'`)
      await click(`${mailbox}.querySelector('button[data-record-key="queue:${seeded.operationId}"]')`)
      const record = `${mailbox}.querySelector('.composer-outbox__inline')`
      const disclosure = `${record}.querySelector('.message-delivery-disclosure')`
      const toggle = `${disclosure}.querySelector('summary')`
      await waitFor(`${record} && ${disclosure}`)
      const displayed = await evaluate(`${toggle}.textContent.trim()`)
      if (kind === 'observer' || kind === 'density') assert.equal(displayed, '已保存 · 等待确认')
      if (kind === 'unknown' || kind === 'legacy') assert.equal(displayed, '发送结果待核实')
      if (kind === 'preparation') assert.equal(displayed, '本次准备未完成')
      const collapsed = await evaluate(`(() => {
        const record = ${record}, message = record.querySelector(':scope > .log-turn'), body = message.querySelector('.log-turn__body'), disclosure = ${disclosure}
        const heading = message.querySelector(':scope > .log-turn__head'), actions = heading.querySelector('.log-turn__actions'), time = heading.querySelector('.log-turn__time')
        const toolRect = actions.getBoundingClientRect(), timeRect = time?.getBoundingClientRect()
        return {
          readsBodyFirst: Boolean(body?.compareDocumentPosition(disclosure) & Node.DOCUMENT_POSITION_FOLLOWING),
          bodyBeforeActions: Boolean(body?.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING),
          bodyAboveActions: body && body.getBoundingClientRect().bottom <= toolRect.top,
          timeBesideActions: Boolean(timeRect && timeRect.top < toolRect.bottom && timeRect.bottom > toolRect.top),
          authorPlaceholder: Boolean(heading.querySelector('.log-turn__who')),
          duplicateStatus: [...record.querySelectorAll('summary, .log-turn__sender-kind, .message-delivery-failure__heading')]
            .filter(node => node.textContent.trim() === ${JSON.stringify(displayed)}).length
        }
      })()`)
      assert.ok(collapsed.readsBodyFirst, 'The original Outbox message comes before its status')
      assert.ok(collapsed.bodyBeforeActions && collapsed.bodyAboveActions, 'The original message leads the queue controls in reading order and on screen')
      if (kind === 'observer') {
        assert.equal(collapsed.timeBesideActions, true, 'The recorded enqueue clock shares one secondary row with the controls')
        if (width === 320) assert.equal(await evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches && getComputedStyle(${record}).animationName === 'none'`), true,
          'The selected record has no entrance animation under reduced motion')
      }
      assert.equal(collapsed.authorPlaceholder, false, 'The unrecorded author belongs in the original record details')
      assert.equal(collapsed.duplicateStatus, 1, 'The original Outbox record has one short status')
      assert.equal(await evaluate(`Boolean(${diagnostic})`), false, 'Closed status does not mount a diagnosis or a copy control')
      const before = await evaluate('deliveryDiagnostics.facts()')
      await capture(width, `${kind}-collapsed`)
      if (kind === 'observer') {
        const source = `${record}.querySelector('button[aria-label="Message details"]')`
        const details = `document.getElementById(${source}.getAttribute('aria-controls'))`
        await evaluate(`${source}.focus()`); await key('Enter', 'Enter', 13)
        await waitFor(`${source}.getAttribute('aria-expanded')==='true' && ${details}?.getAttribute('role')==='dialog' && ${details}.contains(document.activeElement)`)
        assert.equal(await evaluate(`[...${details}.querySelectorAll('.conversation-input-details__body dt')].some(label => label.textContent === 'Recorded author' && label.nextElementSibling?.textContent === 'Not recorded')`), true,
          'Original author uncertainty remains readable in the message details')
        await capture(width, `${kind}-provenance`)
        await key('Escape', 'Escape', 27)
        await waitFor(`${source}.getAttribute('aria-expanded')==='false' && document.activeElement===${source}`)
      }
      await evaluate(`${toggle}.focus()`)
      await key('Enter', 'Enter', 13)
      await waitFor(`${disclosure}.open && ${disclosure}.querySelector('.message-delivery-disclosure__body')`)
      assert.equal(await evaluate(`${toggle} === document.activeElement`), true)
      if (kind === 'observer' || kind === 'density') {
        const actions = await evaluate(`[...${disclosure}.querySelectorAll('.message-delivery-failure > .message-delivery-failure__actions > button')].map(button => button.textContent.trim())`)
        assert.deepEqual(actions, ['接回原等待', '停止等待'], 'The original waiting actions are readable under the explanation')
        assert.equal(await evaluate(`Boolean(${record}.querySelector('.composer-outbox__send'))`), false)
      }
      await capture(width, `${kind}-expanded`)
      if (kind === 'first-wait') {
        assert.equal(await evaluate(`Boolean(${diagnostic})`), false, 'No diagnosis is invented during the first wait')
        assert.match(await evaluate(`${disclosure}.textContent`), /2\/3/)
      } else {
        await waitFor(`Boolean(${diagnostic})`)
        assert.equal(await evaluate(`Boolean(${diagnostic}.querySelector('.message-delivery-failure__heading'))`), false)
        if (kind === 'observer' || kind === 'density') assert.equal(await evaluate(`${diagnostic}.dataset.kind`), 'saved-waiting')
        if (kind === 'preparation' || kind === 'observer' || kind === 'density') {
          const technical = `${diagnostic}.querySelector('.message-delivery-failure__details')`
          const copy = `${technical}.querySelector('[aria-label="复制完整资料"]')`
          await click(`${technical}.querySelector('summary')`)
          await waitFor(`${technical}.open && ${technical}.querySelector('pre').textContent.length > 0`)
          assert.equal(await evaluate(`Boolean(${copy}.compareDocumentPosition(${technical}.querySelector('pre')) & Node.DOCUMENT_POSITION_FOLLOWING)`),
            true, 'The original full copy control precedes the long diagnostics')
          if (kind === 'density') {
            await click(`${technical}.querySelector('[aria-label="复制诊断摘要"]')`)
            await waitFor(`${technical}.querySelector('[data-copy-state="copied"]')`)
            const brief = await evaluate('deliveryDiagnostics.facts().copies.at(-1)')
            for (const value of [JSON.stringify(seeded.inputReceipt.ref.key), '等待代次: 1', 'original-connection-absent']) assert.ok(brief.includes(value))
            assert.ok(!brief.includes('"stack"'))
            await fs.writeFile(path.join(evidence, `${width}-density-summary.txt`), brief)
          }
          await evaluate('deliveryDiagnostics.copyFails(true)')
          await click(copy)
          await waitFor(`${technical}.querySelector('[data-copy-kind="full"][data-copy-state="failed"]')`)
          assert.equal(await evaluate(`${copy}.textContent.trim()`), '复制完整资料')
          assert.equal(await evaluate(`${copy}.parentElement.querySelectorAll('[role="status"]').length`), 1)
          await capture(width, `${kind}-copy-failed`)
          await evaluate('deliveryDiagnostics.copyFails(false)')
          await click(copy)
          await waitFor(`${technical}.querySelector('[data-copy-kind="full"][data-copy-state="copied"]')`)
          const report = await evaluate('deliveryDiagnostics.facts().copies.at(-1)'), received = JSON.parse(report)
          if (seeded.inputReceipt) assert.deepEqual(received.inputReceipt, seeded.inputReceipt)
          assert.deepEqual(received.log, seeded.report)
          if (seeded.inputReceipt) assert.ok(received.error.sourceRef.startsWith('inputReceipt.control.waiting.'))
          if (kind === 'density') assert.ok(report.includes('END_OF_RECEIVED_ERROR'))
          await fs.writeFile(path.join(evidence, `${width}-${kind}-full.json`), report)
          await capture(width, `${kind}-original-receipt`)
          if (kind === 'density') {
            const original = `${technical}.querySelector('.message-delivery-failure__original')`
            await evaluate(`${original}.querySelector('summary').focus()`); await key('Enter', 'Enter', 13)
            await waitFor(`${original}.open`)
            const pre = `${original}.querySelector('[aria-label="完整诊断原文"]')`
            const scroll = `${mailbox}.querySelector('.composer-mailbox__content')`
            await evaluate(`${pre}.focus()`)
            await key('End', 'End', 35)
            await waitFor(`${scroll}.scrollTop + ${scroll}.clientHeight >= ${scroll}.scrollHeight - 2`)
            assert.equal(await evaluate(`document.activeElement === ${pre}`), true)
            await capture(width, 'density-full-tail')
          }
        }
      }
      await evaluate(`${toggle}.focus()`)
      await key(' ', 'Space', 32)
      await waitFor(`!${disclosure}.open && !${diagnostic}`)
      assert.equal(await evaluate(`${toggle} === document.activeElement`), true)
      if (kind === 'observer') {
        const touch = width === 320
        if (touch) {
          await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true })
          await waitFor("matchMedia('(pointer: coarse)').matches")
        }
        await click(toggle, touch)
        await waitFor(`${disclosure}.open && Boolean(${diagnostic})`)
        if (touch) {
          const technical = `${diagnostic}.querySelector('.message-delivery-failure__details')`
          await click(`${technical}.querySelector('summary')`, true)
          await waitFor(`${technical}.open`)
        }
        await click(toggle, touch)
        await waitFor(`!${disclosure}.open && !${diagnostic}`)
        if (touch) {
          await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: false })
          await waitFor("!matchMedia('(pointer: coarse)').matches")
        }
      }
      const after = await evaluate('deliveryDiagnostics.facts()')
      assert.deepEqual(after.sessions, before.sessions); assert.deepEqual(after.drafts, before.drafts)
      assert.deepEqual(after.queues, before.queues)
      result.events.push({ width, kind, seeded, displayed, identitiesAndDraftsUnchanged: true })
      await click(`${mailbox}.querySelector('[aria-label="Close mailbox"]')`)
    }
    assert.equal(result.events.length, 2 * (only ? 1 : kinds.length))
    assert.ok(result.frames.length >= result.events.length * 2)
    result.passed = true
  } catch (error) {
    result.failure = { name: error.name, message: error.message, stack: error.stack, stage: result.stage }
    if (win && !win.isDestroyed()) {
      result.dom = only === 'annotation-editor' || only === 'side-question'
        ? await evaluate('({focus:document.activeElement?.tagName, body:document.body.innerText, reads:window.annotationPreview?.reads})')
        : await evaluate(`({focus:document.activeElement?.outerHTML,mailbox:${mailbox}?.outerHTML,facts:window.deliveryDiagnostics?.facts()})`)
      await capture(0, 'failed-scene')
    }
  }
  finally {
    await fs.writeFile(path.join(evidence, 'render.json'), JSON.stringify(result, null, 2))
    win?.destroy(); app.exit(result.passed ? 0 : 1)
  }
})
