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
async function click(expression) {
  await evaluate(`(()=>{const e=${expression};if(!e)throw Error('Missing target: '+${JSON.stringify(expression)});e.scrollIntoView({block:'nearest'})})()`)
  await painted()
  const point = await evaluate(`(()=>{const r=(${expression}).getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`)
  for (const type of ['mousePressed', 'mouseReleased']) await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 })
}
async function painted() { await evaluate('(async()=>{await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame)})()'); await delay(100) }
async function capture(width, state, settle = true) {
  if (settle) await painted()
  const file = `${width}-${state}.png`, png = (await win.webContents.capturePage()).toPNG()
  assert.ok(png.length > 0); await fs.writeFile(path.join(evidence, file), png)
  result.frames.push({ width, state, file, sha256: createHash('sha256').update(png).digest('hex') })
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
  await evaluate(`${toggle}.focus()`)
  await key('Enter', 'Enter', 13)
  await waitFor(`Boolean(${panel})`)
  assert.deepEqual(await evaluate(`${terminal}.getBoundingClientRect().toJSON()`), before.terminal, 'Opening details preserves the terminal rectangle')
  const detail = `${panel}.querySelector('.message-delivery-failure')`
  assert.equal(await evaluate(`${toggle} === document.activeElement`), true)
  const caret = `${toggle}.querySelector('.composer-pending__caret')`
  if (width === 640 && appearance === 'dark') {
    const moving = await evaluate(`(() => {
      const caret = ${caret}
      getComputedStyle(caret).transform
      const animation = caret.getAnimations().find(value => value.transitionProperty === 'transform')
      if (!animation) return false
      animation.pause()
      animation.currentTime = 60
      return true
    })()`)
    assert.equal(moving, true, 'The real status caret has a short transform transition')
    await capture(width, 'pending-dark-opening', false)
    await evaluate(`${caret}.getAnimations().forEach(animation => animation.play())`)
  }
  if (width === 320) assert.equal(await evaluate(`getComputedStyle(${caret}).transitionDuration`), '0s',
    'Reduced motion gives the disclosure an immediate caret change')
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

app.whenReady().then(async () => {
  try {
    await fs.mkdir(evidence, { recursive: true })
    win = new BrowserWindow({ show: false, width: 1281, height: 820, webPreferences: { backgroundThrottling: false, sandbox: false } })
    result.consoleErrors = []
    win.webContents.on('console-message', details => { if (details.level === 'error') result.consoleErrors.push(details.message) })
    const annotationQuery = { query: { 'compact-editor': '1' } }
    await win.loadFile(html, only === 'annotation-editor' ? annotationQuery : undefined); win.webContents.debugger.attach('1.3')
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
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
    if (only === 'pending-disclosure') {
      for (const width of [640, 320]) for (const appearance of ['dark', 'light']) {
        result.stage = `${width}-pending-disclosure-${appearance}`
        await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: width * 2 + 1, height: 820, deviceScaleFactor: 1, mobile: false })
        await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: width === 320 ? 'reduce' : 'no-preference' }] })
        await pendingDisclosureScene(width, appearance)
      }
      assert.equal(result.frames.length, 13)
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
      const seeded = await evaluate(`deliveryDiagnostics.seed(${JSON.stringify(kind)},${JSON.stringify(width === 640 ? 'dark' : 'light')})`)
      await waitFor(`${surface} && Boolean(${surface}.querySelector('.composer__mailbox'))`)
      await painted()
      await evaluate(`${surface}.querySelector('.composer__mailbox').focus()`); await key(' ', 'Space', 32)
      await waitFor(`${mailbox}.matches(':popover-open')`)
      await painted()
      await click(`${mailbox}.querySelector('[role="tab"][id$="-outbox-tab"]')`)
      await waitFor(`${mailbox}.querySelector('[role="tab"][id$="-outbox-tab"]').getAttribute('aria-selected')==='true'`)
      await click(`${mailbox}.querySelector('[data-record-key="queue:${seeded.operationId}"]')`)
      if (kind === 'first-wait') {
        await waitFor(`${mailbox}.querySelector('.composer-outbox__inline')`)
        assert.equal(await evaluate(`${mailbox}.querySelectorAll('.composer-outbox__inline .composer-pending__retry').length`), 1, 'First wait has one readable progress explanation')
        assert.equal(await evaluate(`${mailbox}.querySelector('.message-delivery-failure')`), null, 'No failure panel is invented during a first wait')
        assert.match(await evaluate(`${mailbox}.textContent`), /2\/3/)
        await capture(width, 'first-wait-summary')
        result.events.push({ width, kind, seeded, firstWaitWithoutPriorFailure: true })
        await click(`${mailbox}.querySelector('[aria-label="Close mailbox"]')`)
        continue
      }
      await waitFor(`Boolean(${diagnostic})`)
      const before = await evaluate('deliveryDiagnostics.facts()')
      const displayed = await evaluate(`${diagnostic}.querySelector('.message-delivery-failure__heading').textContent`)
      assert.equal(displayed.trim(), kind === 'observer' || kind === 'density' ? '已保存 · 等待确认' : kind === 'unknown' || kind === 'legacy' ? '发送结果待核实' : kind === 'compaction' || kind === 'exhausted' ? '正在整理上下文' : '本次准备未完成')
      if (kind === 'observer' || kind === 'density') {
        assert.equal(await evaluate(`${diagnostic}.dataset.kind`), 'saved-waiting')
        assert.equal(await evaluate(`${diagnostic}.querySelector('[role="alert"]')`), null)
      }
      assert.equal(await evaluate(`${diagnostic}.querySelector('details').open`), false)
      const style = await evaluate(`(()=>{const s=getComputedStyle(${diagnostic}),b=getComputedStyle(${diagnostic}.querySelector('[aria-label="复制诊断摘要"]'));return{padding:s.padding,border:b.borderTopWidth,fontSize:b.fontSize,minHeight:b.minHeight}})()`)
      assert.equal(style.padding, '7px 9px', 'Actual compact product diagnostic CSS is loaded')
      assert.equal(style.border, '0px'); assert.equal(style.minHeight, '26px')
      if (kind === 'compaction') assert.match(await evaluate(`${mailbox}.textContent`), /2\/3/)
      if (kind === 'exhausted') assert.match(await evaluate(`${mailbox}.textContent`), /3 次/)
      await capture(width, `${kind}-summary`)
      if (kind === 'preparation' || kind === 'observer' || kind === 'density') {
        await evaluate(`${diagnostic}.querySelector('summary').focus()`); await key('Enter', 'Enter', 13)
        await waitFor(`${diagnostic}.querySelector('details').open`)
        await capture(width, `${kind}-details`)
        await evaluate('deliveryDiagnostics.copyFails(true)')
        await click(`${diagnostic}.querySelector('[aria-label="复制诊断摘要"]')`)
        await waitFor(`${diagnostic}.querySelector('[data-copy-state="failed"]')`)
        await capture(width, `${kind}-summary-copy-failed`)
        await evaluate('deliveryDiagnostics.copyFails(false)')
        await click(`${diagnostic}.querySelector('[aria-label="复制诊断摘要"]')`)
        await waitFor(`${diagnostic}.querySelector('[data-copy-state="copied"]')`)
        const brief = await evaluate('deliveryDiagnostics.facts().copies.at(-1)')
        if (seeded.inputReceipt) {
          assert.ok(brief.includes(JSON.stringify(seeded.inputReceipt.ref.key)))
          assert.ok(brief.includes('等待代次: 1'))
        }
        assert.ok(!brief.includes('"stack"'))
        if (kind === 'density') assert.ok(brief.includes('original-connection-absent'))
        await fs.writeFile(path.join(evidence, `${width}-${kind}-summary.txt`), brief)
        await capture(width, `${kind}-summary-copied`)
        await evaluate(`${diagnostic}.querySelector('.message-delivery-failure__original > summary').focus()`); await key('Enter', 'Enter', 13)
        await waitFor(`${diagnostic}.querySelector('.message-delivery-failure__original').open`)
        await capture(width, `${kind}-full-details`)
        await evaluate('deliveryDiagnostics.copyFails(true)')
        await click(`${diagnostic}.querySelector('[aria-label="复制完整资料"]')`)
        await waitFor(`${diagnostic}.querySelector('[data-full-copy-state="failed"]')`)
        await capture(width, `${kind}-full-copy-failed`)
        await evaluate('deliveryDiagnostics.copyFails(false)')
        await click(`${diagnostic}.querySelector('[aria-label="复制完整资料"]')`)
        await waitFor(`${diagnostic}.querySelector('[data-full-copy-state="copied"]')`)
        const report = await evaluate('deliveryDiagnostics.facts().copies.at(-1)'), received = JSON.parse(report)
        assert.deepEqual(received.inputReceipt, seeded.inputReceipt)
        assert.deepEqual(received.log, seeded.report)
        if (seeded.inputReceipt) assert.ok(received.error.sourceRef.startsWith('inputReceipt.control.waiting.'))
        if (kind === 'density') assert.ok(report.includes('END_OF_RECEIVED_ERROR'))
        await fs.writeFile(path.join(evidence, `${width}-${kind}-full.json`), report)
        await capture(width, `${kind}-full-copied`)
        if (kind === 'density') {
          const pre = `${diagnostic}.querySelector('[aria-label="完整诊断原文"]')`
          await evaluate(`${pre}.focus()`)
          for (let page = 0; page < 80; page++) {
            if (await evaluate(`${pre}.scrollTop + ${pre}.clientHeight >= ${pre}.scrollHeight - 2`)) break
            await key('PageDown', 'PageDown', 34); await delay(20)
          }
          const end = await evaluate(`(()=>{const p=${pre};return {scrollTop:p.scrollTop,scrollHeight:p.scrollHeight,clientHeight:p.clientHeight,focused:document.activeElement===p}})()`)
          assert.ok(end.focused); assert.ok(end.scrollTop + end.clientHeight >= end.scrollHeight - 2)
          result.events.push({width, kind, keyboardTail:end})
          await capture(width, `${kind}-full-tail`)
        }
      }
      const after = await evaluate('deliveryDiagnostics.facts()')
      assert.deepEqual(after.sessions, before.sessions); assert.deepEqual(after.drafts, before.drafts)
      assert.deepEqual(after.queues, before.queues)
      result.events.push({ width, kind, seeded, displayed, identitiesAndDraftsUnchanged: true })
      await click(`${mailbox}.querySelector('[aria-label="Close mailbox"]')`)
    }
    assert.equal(result.frames.length, only ? only === 'density' ? 16 : only === 'preparation' || only === 'observer' ? 14 : 2 : 54)
    result.passed = true
  } catch (error) {
    result.failure = { name: error.name, message: error.message, stack: error.stack, stage: result.stage }
    if (win && !win.isDestroyed()) {
      result.dom = only === 'annotation-editor'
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
