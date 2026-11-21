const assert = require('node:assert/strict')

module.exports = async ({ win, read, until, resize, tap, button, capture, result }) => {
  const editor = '.mobile-conversation [contenteditable=true]'
  const sheet = '.mobile-message-tools'
  const row = sheet + ' [data-input-mailbox-key]'
  const failure = row + ' > [data-input-read-failure="admission"]'
  const details = row + ' > details'
  const refresh = sheet + ' .mobile-message-tools__actions button:first-child'
  const draft = '下一条消息还在编辑，保留这份草稿。'
  const original = '先阅读原始样本，再保留这条消息的判断依据。'
  const cdp = win.webContents.debugger
  const query = selector => `document.querySelector(${JSON.stringify(selector)})`
  await cdp.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
  await until(`${query('.mobile-conversation')}?.dataset.agentSessionId === 'session-result' && mobileProductScene.appearanceReady()`)
  await tap(editor, '原对话草稿')
  win.webContents.insertText(draft)
  await until(`${query(editor)}?.textContent === ${JSON.stringify(draft)}`)
  await read(`window.originalMailboxEditor = ${query(editor)}`)

  for (const [width, appearance] of [[640, 'dark'], [320, 'light']]) {
    await resize(width, 780)
    await read(`mobileProductScene.setAppearance(${JSON.stringify(appearance)})`)
    await tap('.mobile-message-tools__trigger', '打开通信记录')
    await until(`${query(row)}?.innerText.includes('已停止等待')`)
    const before = await read(`({ key: ${query(row)}.dataset.inputMailboxKey, calls: mobileProductScene.facts().calls.length,
      conversation: mobileProductScene.facts().record.conversation })`)
    assert.match(await read(`${query(row)}.innerText`), /先阅读原始样本/)
    assert.equal(await read(`Boolean(${query(failure)})`), false)
    await capture(`mailbox-observation-${width}-confirmed`)

    await read('mobileProductScene.setMailboxAdmissionUnavailable(true)')
    if (width === 640) {
      await read(`${query(refresh)}.focus()`)
      await cdp.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13 })
      await cdp.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    } else await button('刷新消息', sheet)
    await until(`${query(failure)}?.checkVisibility()`)
    const failed = await read(`(() => {
      const row = ${query(row)}, notice = ${query(failure)}, details = ${query(details)}
      return { key: row.dataset.inputMailboxKey, text: row.innerText, detailsOpen: details.open,
        beforeDetails: Boolean(notice.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING),
        descriptionCount: row.innerText.split('本次接纳读取未确认').length - 1 }
    })()`)
    assert.equal(failed.key, before.key)
    assert.match(failed.text, /此前已读 · 已停止等待/)
    assert.ok(failed.text.includes(original))
    assert.equal(failed.descriptionCount, 1)
    assert.equal(failed.detailsOpen, false)
    assert.equal(failed.beforeDetails, true)
    await capture(`mailbox-observation-${width}-admission-unavailable`)

    await tap(details + ' > summary', '查看同一原输入')
    await until(`${query(details)}?.open && ${query(details)}.innerText.includes('原输入身份与回执')`)
    assert.ok((await read(`${query(details)}.innerText`)).includes(original))
    await capture(`mailbox-observation-${width}-original-open`)
    await tap(details + ' > summary', '收起同一原输入')
    await read('mobileProductScene.setMailboxAdmissionUnavailable(false)')
    await button('刷新消息', sheet)
    await until(`${query(row)}?.innerText.includes('已停止等待') && !${query(failure)}`)
    assert.equal(await read(`${query(row)}.dataset.inputMailboxKey`), before.key)
    await capture(`mailbox-observation-${width}-recovered`)

    await button('关闭通信记录', sheet)
    await until(`!${query(sheet)} && ${query(editor)} === window.originalMailboxEditor`)
    assert.equal(await read(`${query(editor)}.textContent`), draft)
    const after = await read('mobileProductScene.facts()')
    assert.deepEqual(after.record.conversation, before.conversation)
    const calls = after.calls.slice(before.calls)
    const mailboxReads = calls.filter(call => call.method === 'sdk.readAgentInputMailbox')
    assert.deepEqual(mailboxReads.map(call => [call.params.input.agentSessionId, call.params.admissionUnavailable]),
      [['session-result', true], ['session-result', false]])
    assert.deepEqual(calls.filter(call => /submit|rejoin|stop|interrupt|restart|launch|recover/iu.test(call.method)), [])
    result.operations.push({ action: 'recheck-exact-original-mailbox', width, appearance, rowKey: before.key, mailboxReads,
      originalEditor: true, draftRetained: true, receiptRetained: true })
  }
}
