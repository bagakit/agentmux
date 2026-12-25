const assert = require('node:assert/strict')

const editor = '.mobile-conversation [contenteditable=true]'
const effectCalls = /submit|rejoin|stop|interrupt|signal|restart|launch|recover|pause|ensureAgent/iu
const inspectCalls = new Set(['sdk.inspectAgentInput', 'sdk.inspectAgentPromptSubmission', 'agent.input.inspect'])

module.exports = async ({ win, read, until, resize, tap, button, capture, result }) => {
  const cdp = win.webContents.debugger
  const waitingBody = '请核对两条原始依据。'
  const unknownBody = '请保留两种方案的依据。'
  const laterDraft = '这是之后继续编辑的独立草稿。'
  await cdp.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
  await until('Boolean(window.mobileProductScene)')
  await until('document.querySelector(".mobile-conversation")?.dataset.agentSessionId === "session-result" && mobileProductScene.appearanceReady() && mobileProductScene.facts().calls.some(call=>call.method==="sdk.readAgentSession"&&call.params.id==="session-result")')
  await read(`window.originalCaptureEditor=document.querySelector(${JSON.stringify(editor)})`)

  async function edit(value) {
    await tap(editor, 'Original conversation editor')
    await read(`(()=>{const node=document.querySelector(${JSON.stringify(editor)}), range=document.createRange(); range.selectNodeContents(node); window.getSelection().removeAllRanges(); window.getSelection().addRange(range)})()`)
    win.webContents.insertText(value)
    await until(`document.querySelector(${JSON.stringify(editor)})?.textContent===${JSON.stringify(value)}`)
  }

  async function send(value, status) {
    await read(`mobileProductScene.setPendingDelivery(${JSON.stringify(status)})`)
    await edit(value)
    await button('Send', '.mobile-conversation')
    const sent = `mobileProductScene.facts().calls.find(call=>call.method==='sdk.submitAgentPrompt'&&call.params.prompt===${JSON.stringify(value)})`
    try { await until(sent) }
    catch (error) {
      result.operations.push({ action: 'original-submit-unavailable', ...await read(`({ calls: mobileProductScene.facts().calls.slice(-18), feedback: document.querySelector('.mobile-composer-feedback')?.textContent })`) })
      throw error
    }
    const { params } = await read(sent)
    assert.equal(params.agentSessionId, 'session-result')
    assert.equal(params.expectedRun.runId, 'run-session-result')
    assert.equal(params.admissionIntent.kind, 'manual-actor')
    assert.ok(params.operationId)
    return params.operationId
  }

  function state(selector) {
    return read(`(()=>{const details=document.querySelector(${JSON.stringify(selector)}), summary=details?.querySelector(':scope > summary'), node=document.querySelector(${JSON.stringify(editor)}),
      body=summary?.querySelector('.mobile-delivery-details__body'), status=summary?.querySelector('.mobile-delivery-details__state'), content=details?.querySelector('.mobile-delivery-details__content'),
      facts=mobileProductScene.facts(), sid=document.querySelector('.mobile-conversation')?.dataset.agentSessionId;
      return { open:details?.open, kind:details?.dataset.kind, body:body?.textContent, status:status?.textContent,
        visibleText:details?.innerText, content:content?.innerText, bodyBeforeStatus:Boolean(body?.compareDocumentPosition(status)&Node.DOCUMENT_POSITION_FOLLOWING),
        bodyX:body?.getBoundingClientRect().left, statusX:status?.getBoundingClientRect().left, height:summary?.getBoundingClientRect().height,
        clipped: { body: body?.scrollWidth > body?.clientWidth, status: status?.scrollWidth > status?.clientWidth },
        focused:document.activeElement===summary, editor:{ text:node?.textContent, original:node===window.originalCaptureEditor, rect:node?.getBoundingClientRect().toJSON() },
        target:facts.sessionIds.find(value=>value.sessionId===sid), conversation:facts.record.conversation, calls:facts.calls }})()`)
  }

  function assertIdentity(before, after, expectedReads = []) {
    assert.deepEqual(after.target, before.target, 'The exact conversation and Run stay selected')
    assert.ok(before.editor.original && after.editor.original, 'The original conversation editor remains mounted')
    assert.equal(after.editor.text, before.editor.text, 'The later draft stays editable and unchanged')
    assert.deepEqual(after.conversation, before.conversation, 'Disclosure leaves the saved drafts and original attempts unchanged')
    const calls = after.calls.slice(before.calls.length)
    assert.deepEqual(calls.filter(call => effectCalls.test(call.method)), [], 'Disclosure invokes no submission, retry, stop or Run changes')
    assert.deepEqual(calls.filter(call => inspectCalls.has(call.method)).map(({ method, params }) => ({ method, params })), expectedReads,
      'Only the explicit original-input check may make an input observation')
  }

  async function touchScroll(content) {
    const bounds = await read(`(()=>{const node=document.querySelector(${JSON.stringify(content)}), rect=node.getBoundingClientRect();return { x:rect.left+rect.width/2, top:rect.top, bottom:Math.min(rect.bottom,innerHeight), scroll:node.scrollTop }})()`)
    const point = y => ({ x: bounds.x, y, id: 1 })
    await cdp.sendCommand('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(bounds.bottom - 12)] })
    for (let step = 1; step <= 9; step++) {
      const y = bounds.bottom - 12 - (bounds.bottom - bounds.top - 24) * step / 9
      await cdp.sendCommand('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(y)] })
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    await cdp.sendCommand('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
    return { before: bounds.scroll, after: await read(`document.querySelector(${JSON.stringify(content)}).scrollTop`) }
  }

  async function copyOriginalDiagnostic(content, expected) {
    const copy = `${content} button[aria-label="复制完整资料"]`
    await read('Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async text => { window.copiedDiagnostic = text } } })')
    const size = await read(`(()=>{const bounds=document.querySelector(${JSON.stringify(copy)}).getBoundingClientRect();return {width:bounds.width,height:bounds.height}})()`)
    assert.ok(size.width >= 44 && size.height >= 44, `The full copy action is a full touch target: ${size.width} × ${size.height}`)
    await tap(copy, 'Copy the original full diagnostic by touch')
    await until(`document.querySelector(${JSON.stringify(content + ' [data-copy-state="copied"][data-copy-kind="full"]')})`)
    const received = JSON.parse(await read('window.copiedDiagnostic'))
    assert.equal(received.inputReceipt?.ref?.key?.submissionId, expected.operation, 'Copy preserves the exact original request')
    assert.equal(received.inputReceipt.status, expected.kind === 'saved-waiting' ? 'waiting' : expected.kind)
    if (expected.kind === 'unknown') {
      assert.equal(received.inputReceipt.admissionFailure.code, 'ORIGINAL_INPUT_ADMISSION_UNCONFIRMED')
      assert.equal(received.error, undefined, 'Diagnostic export does not invent an error from the receipt explanation')
    }
  }

  async function inspect(selector, expected, name, { keyboard = false, scrollDetails = false, checkOriginal = false, history = false } = {}) {
    const trigger = `${selector} > summary`
    await until(`document.querySelector(${JSON.stringify(selector)})?.dataset.kind===${JSON.stringify(expected.kind)}`)
    assert.equal(await read('mobileProductScene.pendingDeliverySaved()'), true, `A settled device record before opening ${name}`)
    const closed = await state(selector)
    assert.equal(closed.open, false)
    assert.equal(closed.content, undefined)
    assert.equal(closed.body, expected.body)
    assert.equal(closed.status, expected.status)
    assert.ok(closed.bodyBeforeStatus && closed.bodyX < closed.statusX, 'The original body reads before the short status in source and onscreen')
    assert.ok(closed.height >= 44, 'The disclosure is a full touch target')
    assert.equal(closed.visibleText.split(expected.status).length - 1, 1)
    assert.ok(closed.conversation.attempts.some(([, attempt]) => attempt.operationId === expected.operation && attempt.draft === expected.body), 'The device owner holds the exact original operation and body')
    await capture(`${name}-closed`)
    await tap(trigger, `Open ${expected.kind} on ${expected.operation}`)
    await until(`Boolean(document.querySelector(${JSON.stringify(selector + ' .mobile-delivery-details__content')}))`)
    const expanded = await state(selector)
    assert.equal(expanded.open, true)
    assert.equal(expanded.visibleText.split(expected.status).length - 1, 1, 'Opening details does not create a second status heading')
    assert.ok(expanded.content.includes(expected.detail), `The original receipt explains the waiting or delivery result: ${expanded.content}`)
    assertIdentity(closed, expanded)
    const content = `${selector} > .mobile-delivery-details__content`
    if (checkOriginal) {
      const buttons = await read(`[...document.querySelectorAll(${JSON.stringify(content + ' button')})].filter(node=>node.getClientRects().length).map(node=>node.textContent.trim())`)
      assert.equal(buttons.filter(label => label === '核对原输入').length, 1)
      assert.ok(!buttons.some(label => /重试此操作|继续原投递|重新发送/u.test(label)), 'An unknown original receipt exposes only a check for this input')
    }
    if (history) assert.equal(await read(`Boolean(document.querySelector(${JSON.stringify(selector + ' .mobile-message-tools__attempt-meta')}))`), false,
      'Typed history keeps its original ID in the receipt')
    await capture(`${name}-open`)
    if (expected.nextStep) {
      assert.equal(expanded.content.split(expected.detail).length - 1, 1, 'The original receipt explains its result once')
      assert.equal(expanded.content.split(expected.nextStep).length - 1, 1, 'The original receipt explains the next step once')
    }
    if (history && expected.nextStep) {
      const technical = `${content} .message-delivery-failure__details`
      await tap(`${technical} > summary`, 'Read technical details of the unknown original receipt')
      await until(`document.querySelector(${JSON.stringify(technical)})?.open && document.querySelector(${JSON.stringify(technical + ' [aria-label="诊断摘要"]')})?.textContent.includes(${JSON.stringify(expected.operation)})`)
      await copyOriginalDiagnostic(content, expected)
    }
    if (scrollDetails) {
      const technical = `${content} .message-delivery-failure__details > summary`
      const originalAction = expected.kind === 'unknown' ? '核对原输入' : '停止等待'
      assert.ok(await read(`(()=>{const summary=document.querySelector(${JSON.stringify(technical)}), action=[...summary.closest('section').querySelectorAll('button')].find(button=>button.textContent.trim()===${JSON.stringify(originalAction)});return Boolean(action?.compareDocumentPosition(summary)&Node.DOCUMENT_POSITION_FOLLOWING)})()`),
        'The original action precedes the technical disclosure')
      const scroll = await touchScroll(content)
      await until(`(()=>{const content=document.querySelector(${JSON.stringify(content)}), summary=document.querySelector(${JSON.stringify(technical)}), bounds=content.getBoundingClientRect(), target=summary.getBoundingClientRect();const hit=document.elementFromPoint(target.x+target.width/2,target.y+target.height/2);return Math.min(innerHeight,bounds.bottom,target.bottom)-Math.max(bounds.top,target.top)>=24&&(hit===summary||summary.contains(hit))})()`)
      assertIdentity(closed, await state(selector))
      await capture(`${name}-touch-scroll`)
      await tap(technical, 'Open original receipt and technical details', { scroll: false })
      const report = `${content} [aria-label="诊断摘要"]`
      await until(`document.querySelector(${JSON.stringify(technical)})?.parentElement.open && document.querySelector(${JSON.stringify(report)})?.textContent.includes(${JSON.stringify(expected.operation)})`)
      const copy = `${content} button[aria-label="复制完整资料"]`
      assert.ok(await read(`(()=>{const action=document.querySelector(${JSON.stringify(copy)}), report=document.querySelector(${JSON.stringify(report)});return Boolean(action?.compareDocumentPosition(report)&Node.DOCUMENT_POSITION_FOLLOWING)})()`),
        'The original full copy control precedes the long diagnostics on Mobile')
      const technicalScroll = await touchScroll(content)
      await until(`(()=>{const container=document.querySelector(${JSON.stringify(content)}).getBoundingClientRect(), report=document.querySelector(${JSON.stringify(report)}).getBoundingClientRect();return Math.min(innerHeight,container.bottom,report.bottom)-Math.max(container.top,report.top)>=44})()`)
      assertIdentity(closed, await state(selector))
      await capture(`${name}-technical-open`)
      await copyOriginalDiagnostic(content, expected)
      assertIdentity(closed, await state(selector))
      await capture(`${name}-copy-confirmed`)
      result.operations.push({ action: 'original-technical-disclosure-checked', name, operation: expected.operation, scroll, technicalScroll })
    }
    await tap(trigger, `Close ${expected.kind} on ${expected.operation}`)
    await until(`!document.querySelector(${JSON.stringify(selector)})?.open && !document.querySelector(${JSON.stringify(selector + ' .mobile-delivery-details__content')})`)
    assertIdentity(closed, await state(selector))

    if (checkOriginal) {
      await tap(trigger, 'Reopen to explicitly check the original input')
      await until(`Boolean(document.querySelector(${JSON.stringify(content + ' button')}))`)
      assertIdentity(closed, await state(selector))
      await button('核对原输入', content)
      await until(`mobileProductScene.facts().calls.slice(${closed.calls.length}).some(call=>call.method==='sdk.inspectAgentInput')`)
      await until(`![...document.querySelectorAll(${JSON.stringify(selector + ' button')})].some(button=>button.textContent==='取消核对')`)
      const originalLookup = { method: 'sdk.inspectAgentInput', params: { key: { kind: 'prompt', agentSessionId: closed.target.sessionId,
        expectedRun: { runId: closed.target.runId }, submissionId: expected.operation } } }
      const checked = await state(selector)
      assert.equal(checked.kind, 'unknown', 'The unchanged receipt still reports an unknown original input')
      assert.equal(checked.status, '已核对，仍待确认')
      assertIdentity(closed, checked, [originalLookup])
      await tap(trigger, 'Close the explicit original-input check')
      await until(`!document.querySelector(${JSON.stringify(selector)})?.open`)
      assertIdentity(closed, await state(selector), [originalLookup])
      result.operations.push({ action: 'explicit-original-input-check-read-only', ...originalLookup })

      await read('mobileProductScene.omitNextPendingObservation()')
      await tap(trigger, 'Check the same input with an unavailable observation')
      await until(`Boolean(document.querySelector(${JSON.stringify(content + ' button')}))`)
      await button('核对原输入', content)
      await until(`mobileProductScene.facts().calls.filter(call=>call.method==='sdk.inspectAgentInput').length >= ${closed.calls.filter(call => call.method === 'sdk.inspectAgentInput').length + 2}`)
      await until(`![...document.querySelectorAll(${JSON.stringify(selector + ' button')})].some(button=>button.textContent==='取消核对')`)
      await until(`mobileProductScene.facts().calls.slice(${checked.calls.length}).some(call=>call.method==='sdk.submitAgentPrompt') ||
        mobileProductScene.facts().record.conversation.attempts.some(([,attempt])=>attempt.operationId===${JSON.stringify(expected.operation)} && attempt.logId)`)
      const unavailable = await state(selector)
      assert.equal(unavailable.kind, 'unknown', 'An unavailable observation preserves the original unknown state')
      assert.deepEqual(unavailable.calls.slice(checked.calls.length).filter(call => effectCalls.test(call.method)), [],
        'Checking an unknown receipt never resubmits if the original observation is unavailable')
      assert.ok(unavailable.editor.original)
      assert.equal(unavailable.editor.text, closed.editor.text)
      assert.deepEqual(unavailable.target, closed.target)
      assert.equal(unavailable.body, closed.body)
      await tap(trigger, 'Close the unavailable original-input check')
      await until(`!document.querySelector(${JSON.stringify(selector)})?.open`)
      result.operations.push({ action: 'unavailable-original-input-check-read-only', ...originalLookup })
    }

    if (keyboard) {
      await read(`document.querySelector(${JSON.stringify(trigger)}).focus()`)
      async function enter() {
        await cdp.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13 })
        await cdp.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
      }
      await enter()
      await until(`document.querySelector(${JSON.stringify(selector)})?.open`)
      assert.equal((await state(selector)).focused, true)
      await enter()
      await until(`!document.querySelector(${JSON.stringify(selector)})?.open`)
      assert.equal((await state(selector)).focused, true)
      assertIdentity(closed, await state(selector))
    }
    result.operations.push({ action: 'original-disclosure-checked', ...expected, name, keyboard, target: expanded.target })
  }

  const current = operation => `.mobile-send-status[data-original-operation=${JSON.stringify(operation)}] .mobile-delivery-details`
  const history = operation => `.mobile-message-tools__attempt[data-operation-id=${JSON.stringify(operation)}] .mobile-delivery-details`
  const submitting = '正在保存'
  await read('mobileProductScene.holdPendingDelivery()')
  const waiting = await send(waitingBody, 'waiting')
  const waitingHistory = history(waiting)
  await until(`document.querySelector(${JSON.stringify(`.mobile-send-status[data-original-operation=${JSON.stringify(waiting)}]`)})?.textContent.includes('已请求发送，等待回执…')`)
  await read(`(()=>{
    const write = Storage.prototype.setItem
    window.inflightWorkfaceWrites = 0
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && key === 'agentmux-mobile-workface-v1') window.inflightWorkfaceWrites++
      return write.call(this, key, value)
    }
  })()`)
  await tap('.mobile-message-tools__trigger', 'Read the original input before its first receipt')
  await until(`Boolean(document.querySelector(${JSON.stringify(waitingHistory)}))`)
  const firstObservation = await state(waitingHistory)
  result.operations.push({ action: 'original-before-first-receipt', operation: waiting, target: firstObservation.target,
    kind: firstObservation.kind, status: firstObservation.status, body: firstObservation.body })
  assert.equal(firstObservation.status, submitting, 'The live mailbox shows first-receipt progress in a short label')
  assert.equal(firstObservation.body, waitingBody)
  await cdp.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  for (const [appearance, keyboard] of [['dark', false], ['light', true]]) {
    await resize(320, 480)
    await read(`mobileProductScene.setAppearance(${JSON.stringify(appearance)})`)
    await until(`document.documentElement.style.colorScheme===${JSON.stringify(appearance)}`)
    assert.deepEqual((await state(waitingHistory)).clipped, { body: false, status: false }, 'The short original and progress both fit at 320px')
    await inspect(waitingHistory, { operation: waiting, kind: 'submitting', body: waitingBody,
      status: submitting, detail: `操作 ${waiting} · 运行 run-session-result` },
    `inflight-history-320x480-${appearance}`, { keyboard })
    assert.equal(await read(`getComputedStyle(document.querySelector(${JSON.stringify(waitingHistory + ' .mobile-delivery-details__caret')})).transitionDuration`), '0s')
  }
  await cdp.sendCommand('Emulation.setEmulatedMedia', { features: [] })
  await tap(waitingHistory + ' > summary', 'Keep the same original detail open for its first receipt')
  const readWrites = await read('window.inflightWorkfaceWrites')
  assert.equal(readWrites, 0, 'Opening communication history and reading the live original does not write device workface storage')
  result.operations.push({ action: 'original-first-receipt-reading-is-read-only', operation: waiting, deviceWorkfaceWrites: readWrites })
  await read('mobileProductScene.releasePendingDelivery()')
  await until(`document.querySelector(${JSON.stringify(waitingHistory)})?.dataset.kind==='saved-waiting'`)
  const received = await state(waitingHistory)
  assert.equal(received.status, '已保存 · 等待连接')
  assert.equal(received.body, waitingBody)
  assert.equal(received.open, true, 'The first receipt updates the already open original record')
  assert.deepEqual(received.calls.filter(call => effectCalls.test(call.method)), firstObservation.calls.filter(call => effectCalls.test(call.method)))
  result.operations.push({ action: 'original-first-receipt-observed', operation: waiting, target: received.target, kind: received.kind, status: received.status })
  await capture('inflight-history-first-receipt-320x480-light')
  await button('关闭通信记录', '.mobile-message-tools')
  await edit(laterDraft)
  await until(`mobileProductScene.facts().record.conversation.drafts.some(([,draft])=>draft===${JSON.stringify(laterDraft)})`)
  const expectedWaiting = { operation: waiting, kind: 'saved-waiting', body: waitingBody, status: '已保存 · 等待连接', detail: '与原终端重新连接后会自动继续' }
  for (const [width, height] of [[390, 844], [320, 480]]) {
    for (const appearance of ['dark', 'light']) {
      await resize(width, height)
      await read(`mobileProductScene.setAppearance(${JSON.stringify(appearance)})`)
      await until(`document.documentElement.style.colorScheme===${JSON.stringify(appearance)}`)
      const shortLight = width === 320 && appearance === 'light'
      await inspect(current(waiting), expectedWaiting, `pending-waiting-${width}x${height}-${appearance}`, { keyboard: shortLight, scrollDetails: width === 320 })
    }
  }

  await resize(390, 844)
  const unknown = await send(unknownBody, 'unknown')
  assert.notEqual(unknown, waiting)
  await edit(laterDraft)
  await until(`mobileProductScene.facts().record.conversation.drafts.some(([,draft])=>draft===${JSON.stringify(laterDraft)})`)
  const expectedUnknown = { operation: unknown, kind: 'unknown', body: unknownBody, status: '发送结果待核实',
    detail: '原消息和操作会保留', nextStep: '核对时不会重发消息' }
  await resize(320, 480)
  await read('mobileProductScene.setAppearance("dark")')
  await until('document.documentElement.style.colorScheme==="dark"')
  await inspect(current(unknown), expectedUnknown, 'pending-unknown-320x480-dark', { scrollDetails: true })
  await resize(390, 844)
  await read('mobileProductScene.setAppearance("light")')
  await until('document.documentElement.style.colorScheme==="light"')
  await tap('.mobile-message-tools__trigger', 'Open original input history')
  await inspect(history(unknown), { ...expectedUnknown, nextStep: '先回到原对话核对这条消息，避免重复发送' }, 'pending-unknown-history-390x844-light', { history: true })
  await button('关闭通信记录', '.mobile-message-tools')
  await inspect(current(unknown), expectedUnknown, 'pending-unknown-390x844-light', { checkOriginal: true })

  await edit(unknownBody)
  await until(`mobileProductScene.facts().record.conversation.drafts.some(([,draft])=>draft===${JSON.stringify(unknownBody)})`)
  const beforeCheck = await state(current(unknown))
  await button('核对原消息的发送结果', '.mobile-conversation')
  await until(`mobileProductScene.facts().calls.slice(${beforeCheck.calls.length}).some(call=>call.method==='sdk.inspectAgentInput')`)
  await until(`document.querySelector(${JSON.stringify(current(unknown))})?.querySelector('summary').innerText.includes('已核对，仍待确认')`)
  assertIdentity(beforeCheck, await state(current(unknown)), [{ method: 'sdk.inspectAgentInput', params: { key: {
    kind: 'prompt', agentSessionId: beforeCheck.target.sessionId, expectedRun: { runId: beforeCheck.target.runId }, submissionId: unknown
  } } }])
  await capture('checked-prompt-390x844-light')
  await edit(laterDraft)

  await read(`mobileProductScene.confirmPendingDelivery(${JSON.stringify(unknown)})`)
  await until(`mobileProductScene.facts().record.conversation.attempts.some(([,attempt])=>attempt.operationId===${JSON.stringify(unknown)}&&attempt.phase==='confirmed')`)
  assert.equal((await state(current(unknown))).editor.text, laterDraft, 'Terminal confirmation does not clear a later draft')
  await tap('.mobile-message-tools__trigger', 'Open original input history')
  const terminal = { operation: unknown, kind: 'terminal-confirmed', body: unknownBody, status: '已写入终端', detail: 'Agent 是否接收、何时处理仍待确认' }
  await inspect(history(unknown), terminal, 'pending-terminal-history-390x844-light', { history: true })
  await inspect(history(waiting), expectedWaiting, 'pending-waiting-history-390x844-light', { history: true })
  await button('关闭通信记录', '.mobile-message-tools')
  const rejectedBody = '保留这条未送出的原消息。'
  await read('mobileProductScene.holdPendingDelivery()')
  const rejected = await send(rejectedBody, 'not-applied')
  await tap('.mobile-message-tools__trigger', 'Open the original record before rejection')
  await until(`document.querySelector(${JSON.stringify(history(rejected))})?.dataset.kind==='submitting'`)
  assert.equal((await state(history(rejected))).body, rejectedBody)
  await read('mobileProductScene.releasePendingDelivery()')
  await until(`mobileProductScene.facts().record.conversation.attempts.some(([,attempt])=>attempt.operationId===${JSON.stringify(rejected)}&&attempt.phase==='rejected')`)
  await inspect(history(rejected), { operation: rejected, kind: 'not-applied', body: rejectedBody, status: '尚未送出',
    detail: '这次输入尚未送达，原消息已保留' }, 'inflight-history-rejected-390x844-light')
  const calls = await read('mobileProductScene.facts().calls')
  assert.deepEqual(calls.filter(call => call.method === 'sdk.submitAgentPrompt').map(call => call.params.operationId), [waiting, unknown, rejected])
  assert.deepEqual(calls.filter(call => /rejoin|stop|interrupt|signal|restart|launch|recover/iu.test(call.method)), [])
  await button('关闭通信记录', '.mobile-message-tools')
  const original = current(waiting)
  await tap('.mobile-retained-prompts > summary', 'Open retained messages')
  await tap(`${original} > summary`, 'Open the saved wait')
  await read('mobileProductScene.omitNextPendingObservation()')
  await button('停止等待', original)
  await until(`document.querySelector(${JSON.stringify(original)})?.dataset.kind==="stopped"`)
  const stopped = await state(original)
  const stop = stopped.calls.slice(calls.length).filter(call => call.method === 'sdk.stopAgentInputWaiting')
  assert.equal(stop.length, 1)
  const { ref } = stop[0].params
  assert.equal(ref.key.submissionId, waiting)
  assert.equal(ref.waitGeneration, 1)
  async function checkOwner() {
    const visible = await read(`(()=>{
      const row=document.querySelector(${JSON.stringify(original)}), summary=row.querySelector('summary').getBoundingClientRect()
      const list=row.closest('.mobile-retained-prompts').getBoundingClientRect()
      return summary.top>=list.top && summary.bottom<=list.bottom && summary.top>=0 && summary.bottom<=innerHeight
    })()`)
    assert.ok(visible, 'The original message and status stay visible above the retained actions')
  }
  for (const [width, height, appearance] of [[390, 844, 'light'], [320, 480, 'light'], [320, 480, 'dark']]) {
    await resize(width, height)
    await read(`mobileProductScene.setAppearance(${JSON.stringify(appearance)})`)
    await until(`document.documentElement.style.colorScheme===${JSON.stringify(appearance)}`)
    const actions = `${original} .message-delivery-failure__actions`
    await read(`document.querySelector(${JSON.stringify(original)}).scrollIntoView({block:'nearest'})`)
    await capture(`stopped-${width}-${appearance}`)
    await checkOwner()
    const targets = await read(`[...document.querySelector(${JSON.stringify(actions)}).querySelectorAll('button')].map(node=>{
      const rect=node.getBoundingClientRect(), hit=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)
      return {label:node.getAttribute('aria-label')||node.textContent.trim(),width:rect.width,height:rect.height,reachable:node.contains(hit)}
    })`)
    result.operations.push({ action: 'retained-input-targets', width, height, appearance, targets })
    for (const label of ['恢复原投递', '复制正文']) {
      const target = targets.find(item => item.label === label)
      assert.ok(target?.reachable && target.width >= 44 && target.height >= 44, `${label} is a distinct touch target at ${width}`)
    }
    if (width === 390) {
      await read('window.copiedDiagnostic = null')
      await button('复制正文', original)
      await until('window.copiedDiagnostic')
      assert.equal(await read('window.copiedDiagnostic'), waitingBody)
      assertIdentity(stopped, await state(original))
    }
    if (width === 320) {
      const content = `${original} .mobile-delivery-details__content`
      const scroll = await touchScroll(content)
      assert.ok(scroll.after > scroll.before)
      await checkOwner()
      await read('window.copiedDiagnostic = null')
      await tap(`${content} button[aria-label="复制诊断摘要"]`, 'Copy the stopped input diagnostic', { scroll: false })
      await until('window.copiedDiagnostic')
      const summary = await read('window.copiedDiagnostic')
      assert.ok(summary.includes(waiting) && !summary.includes(rejectedBody))
      assertIdentity(stopped, await state(original))
      await capture(`stopped-copy-${width}-${appearance}`)
      await read(`document.querySelector(${JSON.stringify(content)}).scrollTop=0`)
    }
  }
  await button('恢复原投递', original)
  await until(`mobileProductScene.facts().calls.slice(${stopped.calls.length}).some(call=>call.method==='sdk.rejoinAgentInputWaiting')`)
  const resumed = await state(original)
  assert.deepEqual(resumed.calls.slice(stopped.calls.length).filter(call => effectCalls.test(call.method))
    .map(({ method, params }) => ({ method, params })), [{ method: 'sdk.rejoinAgentInputWaiting', params: { ref } }])
  await until(`document.querySelector(${JSON.stringify(original)})?.dataset.kind==="saved-waiting"`)
  const restored = await state(original)
  assert.equal(restored.editor.text, rejectedBody)
  assert.ok(restored.editor.original)
  assert.deepEqual(restored.target, stopped.target)
  assert.deepEqual(restored.calls.filter(call => call.method === 'sdk.submitAgentPrompt').map(call => call.params.operationId), [waiting, unknown, rejected])
  await capture('resumed-320-dark')
  await checkOwner()
  await read('mobileProductScene.setAppearance("light")')
  await until('document.documentElement.style.colorScheme==="light"')
  await capture('resumed-320-light')
  await checkOwner()
  result.operations.push({ action: 'resume-after-missing-stop-read', ref, calls: restored.calls.slice(calls.length), target: restored.target, draft: restored.editor.text })
  const stopPoint = await read(`(()=>{
    const controls = document.querySelector(${JSON.stringify(original)}).querySelectorAll('button')
    const stop = [...controls].find(node=>node.textContent.trim()==='停止等待')
    window.previousStop=stop
    const rect=stop.getBoundingClientRect()
    return {x:rect.x+rect.width/2,y:rect.y+rect.height/2,id:1}
  })()`)
  await cdp.sendCommand('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [stopPoint] })
  const successor = await read(`mobileProductScene.advancePendingWait(${JSON.stringify(waiting)})`)
  await until('!window.previousStop.isConnected')
  await cdp.sendCommand('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
  const afterRelease = await state(original)
  assert.deepEqual(afterRelease.calls.slice(restored.calls.length).filter(call => effectCalls.test(call.method)), [], 'A prior touch cannot stop the successor')
  await button('停止等待', original)
  await until(`document.querySelector(${JSON.stringify(original)})?.dataset.kind==="stopped"`)
  const stops = (await state(original)).calls.slice(restored.calls.length).filter(call => call.method === 'sdk.stopAgentInputWaiting')
  assert.deepEqual(stops.map(call => call.params.ref), [successor])
  result.operations.push({ action: 'wait-changed-during-touch', stopPoint, successor })
}
