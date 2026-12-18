const assert = require('node:assert/strict')

module.exports = async function ({ win, evaluate, waitFor, visible, painted, click, key, seed, capture, result, surface }) {
  const composer = `${surface}.querySelector('.composer')`, editor = `${composer}.querySelector('[role="textbox"]')`
  const panel = `${composer}.querySelector('.composer-mailbox')`, trigger = `${composer}.querySelector('.composer__mailbox')`
  const content = `${panel}.querySelector('.composer-mailbox__content')`
  const tab = name => `${panel}.querySelector('[role="tab"][id$="-${name}-tab"]')`
  const folder = name => `${panel}.querySelector('[id$="-${name}"]')`
  const control = label => `${panel}.querySelector('button[aria-label="${label}"]')`
  const collaboration = `${panel}.querySelector('.composer-mailbox__collaboration-entry')`
  const collaborationBack = control('Back to Agent messages')
  const detail = name => `${folder(name)}.querySelector('[data-message-id]')`
  const rows = name => `${folder(name)}.querySelectorAll('button[data-record-key^="a2a:"]')`
  const opened = `${panel}.matches(':popover-open') && ${panel}.dataset.state==='open'`
  const draft = '保留这份原草稿。 Review the original message before acting.'
  result.mailboxLayout = []; result.captureOnly = true; result.aestheticReview = 'not-performed'
  async function enter() {
    for (const type of ['keyDown', 'keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',
      { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) })
  }
  async function reveal(target) {
    await evaluate(`${target}.scrollIntoView({block:'nearest',container:'nearest'})`); await painted()
    const hit = await evaluate(`(() => {
      const button = ${target}, bounds = button.getBoundingClientRect()
      const pointed = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
      return button === pointed || button.contains(pointed) || {bounds:bounds.toJSON(), action:button.className, hit:pointed?.className}
    })()`)
    assert.equal(hit, true, 'The original mailbox action is visible and hit ' + JSON.stringify(hit))
  }
  async function choose(name) {
    if (['inbox', 'outbox'].includes(name) && !await evaluate(`${tab(name)} !== null`)) await click(tab('agents'))
    const target = name === 'collaboration' ? collaboration : tab(name)
    await click(target)
    await waitFor(name === 'collaboration' ? `!${folder(name)}.hidden` : `${tab(name)}.getAttribute('aria-selected')==='true'`)
    await painted()
  }
  async function frame(width, theme, state) {
    await painted(); const file = `${width}-mailbox-${theme}-${state}.png`, png = await capture(file.slice(0, -4))
    result.frames.push({ width, state: `${theme}-${state}`, file, png })
  }
  async function preserve(expected, expectedDraft = draft) {
    const observed = await evaluate(`({sameEditor:window.mailboxLayoutEditor===${editor},draft:identityMenu.facts().drafts[${JSON.stringify(expected.sessionId)}],terminal:identityMenu.terminal(),queues:identityMenu.facts().queues})`)
    assert.equal(observed.sameEditor, true, 'Mailbox reading keeps the same production editor node')
    assert.equal(observed.draft, expectedDraft, 'Mailbox reading keeps the original unsent draft')
    assert.deepEqual(observed.terminal, expected.terminal, 'Mailbox reading keeps the original terminal and geometry')
    assert.deepEqual(observed.queues, expected.queues, 'Mailbox reading never dispatches or reorders original pending inputs')
  }
  for (const theme of ['dark', 'light']) for (const width of [640, 380, 320]) {
    result.stage = { width, theme, phase: 'inbox' }
    await evaluate(`identityMenu.appearance(${JSON.stringify(theme)})`); await seed(width)
    const original = await evaluate(`identityMenu.mailboxLayout(${JSON.stringify(`${theme}-${width}`)})`)
    await evaluate("identityMenu.progress('inactive')")
    await waitFor(visible(editor)); await click(editor)
    for (const type of ['keyDown', 'keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key: 'a', code: 'KeyA', modifiers: 4, windowsVirtualKeyCode: 65 })
    await win.webContents.debugger.sendCommand('Input.insertText', { text: draft }); await waitFor(`${editor}.textContent===${JSON.stringify(draft)}`)
    await painted(); await evaluate(`window.mailboxLayoutEditor=${editor}`)
    const before = await evaluate(`({sessionId:${JSON.stringify(original.agentSessionId)},terminal:identityMenu.terminal(),queues:identityMenu.facts().queues})`)
    const initialProgress = await evaluate('identityMenu.progressFacts()')
    await evaluate(`${trigger}.focus()`); await enter(); await waitFor(opened); await painted(); await choose('inbox')
    await waitFor(`${rows('inbox')}.length===25`)
    const nav = await evaluate(`(() => {
      const p=${panel},r=p.getBoundingClientRect()
      const measure=b=>({label:b.textContent.trim(),width:b.offsetWidth, left:b.getBoundingClientRect().left,right:b.getBoundingClientRect().right,top:b.getBoundingClientRect().top,selected:b.getAttribute('aria-selected')})
      const directions=[...${panel}.querySelectorAll('.composer-mailbox__directions button')].map(measure)
      const active=${tab('inbox')}
      return {panel:r.toJSON(), tabs:[...p.querySelectorAll('.composer-mailbox__folders [role="tab"]')].map(b=>measure(b.querySelector('.composer-mailbox__folder-label'))),
        directions, actions:[...p.querySelectorAll('.composer-mailbox__direction-actions button')].map(measure),
        indicator:getComputedStyle(active,'::after').height, actionRole:${collaboration}.getAttribute('role')}
    })()`)
    assert.deepEqual(nav.tabs.map(item => item.label), ['Inputs', 'Agent messages', 'Notices'])
    assert.deepEqual(nav.directions.map(item => item.label), ['Received', 'Sent'])
    assert.equal(nav.actionRole, null, 'Collaboration is a separate action')
    assert.equal(nav.indicator, '2px', 'The selected direction has its own thin underline')
    assert.equal(new Set([...nav.directions, ...nav.actions].map(item => Math.round(item.top))).size, 1, 'Directions and actions fit in one row')
    assert.ok([...nav.tabs, ...nav.directions, ...nav.actions].every(item => item.left >= nav.panel.left && item.right <= nav.panel.right + 1), 'Full navigation stays within the panel')
    const calls = await evaluate('identityMenu.mailboxLayoutFacts().calls')
    assert.equal(calls.filter(item => item.action === 'read').length, 0, 'Metadata lists never read a full body per row')
    const top = `${folder('inbox')}.querySelector('button[data-record-key=${JSON.stringify('a2a:' + original.incoming)}]')`
    const card = await evaluate(`(() => {const row=${top},frame=row.parentElement;return {key:row.dataset.recordKey,text:row.textContent,preview:row.querySelector('.composer-mailbox__preview').textContent,avatar:row.querySelector('.composer-mailbox__row-head').firstElementChild.tagName,time:row.querySelector('time')?.dateTime,actions:frame.querySelectorAll('.composer-mailbox__record-footer button').length,nested:row.querySelectorAll('button,input,a').length}})()`)
    assert.ok(card.preview.length <= 240 && card.preview.startsWith('第27封'), 'A2A summary uses the bounded original metadata body')
    assert.ok(card.avatar !== 'STRONG' && card.time && card.actions >= 2 && card.nested === 0, 'Original avatar/time and independent record actions render')
    assert.ok(!card.text.includes(original.incoming), 'Full message IDs remain in original Info rather than the list')
    await frame(width, theme, 'inbox')
    if (width === 320) {
      const options = `${top}.parentElement.querySelector('.composer-mailbox__notification-journal > summary')`
      const manual = `${options}.parentElement.querySelector('[data-mailbox-notification-action="notify"]')`
      assert.equal(await evaluate(`${options}.textContent`), 'Reminder options')
      assert.equal(await evaluate(`${options}.parentElement.open`), false)
      await reveal(options); await click(options)
      await waitFor(visible(manual))
      assert.match(await evaluate(`${manual}.textContent`), /Send manual reminder/)
      await frame(width, theme, 'reminder-options')
      await click(options)
      const another = `[...${rows('inbox')}].find(row => row.textContent.includes('第25封')).parentElement`
      const send = `${another}.querySelector('[data-mailbox-notification-action="notify"]')`
      await reveal(send); await click(send)
      await waitFor(`${send}.textContent.includes('Send separate notification')`)
      assert.match(await evaluate(`${another}.querySelector('[data-mailbox-notification-action="inspect"]').textContent`), /^(Check|Refresh) receipt$/)
      await frame(width, theme, 'manual-reminder-unknown')
      await evaluate(`${another}.scrollIntoView({block:'center',container:'nearest'})`)
      await painted()
      const visibleOutcome = await evaluate(`(() => {
        const record = ${another}, viewport = ${content}.getBoundingClientRect()
        return ['.composer-mailbox__row', '[data-mailbox-notification-action="inspect"]',
          '[data-mailbox-notification-action="notify"]', '.composer-mailbox__notification-feedback'].every(selector => {
          const bounds = record.querySelector(selector).getBoundingClientRect()
          return bounds.height > 0 && bounds.top >= viewport.top && bounds.bottom <= viewport.bottom
        })
      })()`)
      assert.equal(visibleOutcome, true, 'Read the original sender, receipt check, separate action and unconfirmed outcome together')
      await frame(width, theme, 'manual-reminder-result')
    }
    const earlier = `([...${folder('inbox')}.querySelectorAll('button')].find(n=>n.textContent==='Read earlier messages'))`
    await reveal(earlier); await click(earlier); await waitFor(`${rows('inbox')}.length===27`)
    assert.equal((await evaluate('identityMenu.mailboxLayoutFacts().calls')).filter(item => item.action === 'read').length, 0)
    await reveal(top); await evaluate(`${top}.focus()`); await enter()
    await waitFor(`${folder('inbox')}.querySelector('[data-message-id=${JSON.stringify(original.incoming)}] .log-turn__body')?.textContent.includes('原文唯一尾段')`)
    const reads = (await evaluate('identityMenu.mailboxLayoutFacts().calls')).filter(item => item.action === 'read')
    assert.equal(reads.length, 1); assert.equal(reads[0].messageId, original.incoming); assert.deepEqual(reads[0].reference, { hostId: original.hostId, agentSessionId: original.agentSessionId })
    const details = `${folder('inbox')}.querySelector('[aria-label="Message details"]')`
    await reveal(details); await click(details); await waitFor(`${folder('inbox')}.querySelector('.conversation-input-details__body').textContent.includes(${JSON.stringify(original.incoming)})`)
    if (width === 380 && theme === 'dark') await frame(width, theme, 'a2a-info')
    await reveal(details); await click(details); await waitFor(`${details}.getAttribute('aria-expanded')==='false'`)
    const copy = `${folder('inbox')}.querySelector('[aria-label="Copy message"]')`
    await reveal(copy); await click(copy); await waitFor(`identityMenu.facts().clipboard.at(-1)===${JSON.stringify(original.body)}`)
    result.stage.phase = 'reading-return'
    const back = `${panel}.querySelector('.composer-mailbox__back button')`
    await evaluate(`${content}.scrollTop=90; window.mailboxDetail=${detail('inbox')}`)
    const detailScroll = await evaluate(`${content}.scrollTop`)
    assert.ok(detailScroll > 0, 'The exact original message can scroll')
    await evaluate(`${collaboration}.focus({preventScroll:true})`); await enter()
    await waitFor(`document.activeElement===${collaborationBack}`)
    await waitFor(`${folder('collaboration')}.querySelector('[data-source-message]') !== null`)
    assert.equal((await evaluate('identityMenu.mailboxLayoutFacts().calls')).filter(item => item.action === 'read').length, reads.length, 'The retained A2A detail issues no original-body read while hidden')
    assert.equal(await evaluate(`${panel}.querySelector('[role="tablist"]')`), null, 'Collaboration owns one separate reading page')
    const collaborationLayout = await evaluate(`(() => {
      const row = ${folder('collaboration')}.querySelector('[data-source-message]')
      return { rowWidth:row.offsetWidth, rowHeight:row.offsetHeight, columns:[...row.children].map(cell => cell.offsetWidth) }
    })()`)
    assert.ok(Math.min(...collaborationLayout.columns) >= collaborationLayout.rowWidth * .75 && collaborationLayout.rowHeight < 145,
      'Long collaboration participants and metadata use the full row, without a squeezed side column')
    assert.equal(await evaluate(`${panel}.getBoundingClientRect().top`), nav.panel.top, 'The collaboration page keeps the same viewport')
    if ([320, 640].includes(width)) await frame(width, theme, 'collaboration')
    await enter(); await waitFor(`document.activeElement===${collaboration}`)
    assert.equal(await evaluate(`${detail('inbox')} != null && ${detail('inbox')}===window.mailboxDetail`), true, 'Returning restores the exact original message')
    assert.equal(await evaluate(`${content}.scrollTop`), detailScroll, 'Returning restores the original message scroll')
    await evaluate(`${tab('inbox')}.focus({preventScroll:true})`); await key('ArrowRight','ArrowRight',39)
    await waitFor(`${tab('outbox')}.getAttribute('aria-selected')==='true'`)
    await waitFor(`${rows('outbox')}.length===3`)
    assert.equal(await evaluate(`${panel}.getBoundingClientRect().top`), nav.panel.top, 'Switching directions keeps the navigation at the same position')
    const sent = `${folder('outbox')}.querySelector('button[data-record-key=${JSON.stringify('a2a:' + original.sent)}]')`
    const sentRecord = `${sent}.closest('.composer-mailbox__record')`
    const notice = await evaluate(`(() => { const row=${sentRecord}, status=row.querySelector('.composer-mailbox__record-status');
      return { text:status?.textContent, time:status?.querySelector('time')?.dateTime, notify:!!row.querySelector('[data-mailbox-notification-action="notify"]') } })()`)
    assert.match(notice.text ?? '', /Notification submitted/, 'Sent shows the confirmed notification result')
    assert.equal(notice.time, new Date(original.notificationAt).toISOString(), 'Sent shows the original notification result time')
    assert.equal(notice.notify, false, 'A submitted notification is not offered as a new notification in the list')
    assert.equal((await evaluate('identityMenu.mailboxLayoutFacts().calls')).some(call => call.query?.replyTo), false, 'Browsing Sent does not query replies')
    if ([320, 640].includes(width)) await frame(width, theme, 'outbox')
    const refresh = control('Refresh sent messages')
    await waitFor(`!${refresh}.disabled`)
    const beforeRefresh = (await evaluate('identityMenu.mailboxLayoutFacts().calls')).length
    await click(refresh)
    const refreshCalls = (await evaluate('identityMenu.mailboxLayoutFacts().calls')).slice(beforeRefresh).filter(item => item.action === 'list')
    assert.ok(refreshCalls.length > 0 && refreshCalls.every(item => item.query.direction === 'outgoing'), 'Refresh reads only the current direction')
    result.stage.phase = 'sent-replies'
    await reveal(sent); await click(sent)
    const replies = `${detail('outbox')}.querySelector('.composer-mailbox__replies')`
    const reply = `${replies}.querySelector('button[data-record-key=${JSON.stringify('a2a:' + original.reply)}]')`
    await waitFor(visible(reply))
    assert.match(await evaluate(`${detail('outbox')}.querySelector('[data-mailbox-notification-action="notify"]')?.textContent || ''`), /Notify again/)
    assert.equal(await evaluate(`${reply}.querySelector('time').dateTime`), new Date(original.replyAt).toISOString(), 'Replies show their own time')
    const replyReads = (await evaluate('identityMenu.mailboxLayoutFacts().calls')).filter(call => call.query?.replyTo)
    assert.equal(replyReads.length, 1, 'Opening the exact outgoing detail issues one bounded reply query')
    assert.deepEqual(replyReads[0].reference, { hostId: original.hostId, agentSessionId: original.agentSessionId })
    assert.equal(replyReads[0].query.replyTo, original.sent)
    assert.equal(replyReads[0].query.direction, 'incoming')
    if (width === 320) await frame(width, theme, 'sent-original')
    await reveal(reply)
    if ([320, 640].includes(width)) await frame(width, theme, 'sent-with-reply')
    await click(reply)
    const replyBody = `${replies}.querySelector('.log-turn__body')`
    await waitFor(`${replyBody}?.textContent.includes('直接回复全文尾段')`)
    await painted()
    const reading = await evaluate(`(() => { const viewport=${content}.getBoundingClientRect(), body=${replyBody}.getBoundingClientRect();
      return { top:body.top, bottom:viewport.bottom, height:body.height, focus:document.activeElement===${reply} } })()`)
    assert.ok(reading.top < reading.bottom - 14 && reading.height > 20, 'The expanded reply starts inside the mailbox reading viewport')
    assert.equal(reading.focus, true, 'Expanding a reply preserves the original keyboard target')
    const replyBodies = (await evaluate('identityMenu.mailboxLayoutFacts().calls')).filter(call => call.action === 'read' && call.messageId === original.reply)
    assert.equal(replyBodies.length, 1, 'Reading the reply fetches its exact original body once')
    if (width === 320) {
      await frame(width, theme, 'sent-reply-body')
      await evaluate(`${content}.scrollTop=${content}.scrollHeight`); await painted()
      await frame(width, theme, 'sent-reply-tail')
    }
    await choose('collaboration')
    await evaluate(`${collaborationBack}.focus({preventScroll:true})`); await enter()
    assert.equal(await evaluate(`${tab('outbox')}.getAttribute('aria-selected')`), 'true', 'Collaboration also returns to Sent')
    await choose('inbox')
    assert.equal(await evaluate(`${detail('inbox')}===window.mailboxDetail && ${content}.scrollTop===${detailScroll}`), true, 'Directions retain their separate reading positions')
    await evaluate(`${back}.focus()`); await enter(); await waitFor(`${rows('inbox')}.length===27`)
    await waitFor(`document.activeElement===${top}`)
    await preserve(before)
    if (width === 640 && theme === 'dark') {
      result.stage.phase = 'arrivals-while-reading'
      const visibleRecord = key => `(() => {
        const bounds = ${content}.getBoundingClientRect()
        const row = [...${rows('inbox')}].find(row => {
          const rect = row.getBoundingClientRect()
          return ${key ? `row.dataset.recordKey===${JSON.stringify(key)}` : 'rect.bottom > bounds.top && rect.top < bounds.bottom'}
        })
        return row && { key:row.dataset.recordKey, offset:row.getBoundingClientRect().top-bounds.top }
      })()`
      await evaluate(`${content}.scrollTop=250`); await painted()
      const anchor = await evaluate(visibleRecord())
      assert.ok(anchor?.key && anchor.key !== `a2a:${original.incoming}`, 'The inbox is scrolled into its loaded history')
      await choose('collaboration')
      const count = (await evaluate('identityMenu.mailboxLayoutFacts().calls')).length
      const arrived = await evaluate('identityMenu.appendMailboxLayoutArrivals()')
      await waitFor(`identityMenu.mailboxLayoutFacts().calls.slice(${count}).some(call=>call.action==='list'&&call.query.direction==='incoming')`)
      await painted()
      const backgroundCalls = (await evaluate('identityMenu.mailboxLayoutFacts().calls')).slice(count)
      assert.ok(backgroundCalls.every(call => call.action !== 'read'), 'Background inbox updates read metadata only')
      await click(collaborationBack)
      await waitFor(`[...${rows('inbox')}].some(row=>row.dataset.recordKey===${JSON.stringify('a2a:' + arrived)})`)
      await painted()
      const restored = await evaluate(visibleRecord(anchor.key))
      assert.ok(restored && Math.abs(restored.offset - anchor.offset) <= 1, 'Returning after new arrivals restores the original inbox row and position')
      await choose('collaboration')
      const filter = `${folder('collaboration')}.querySelector('[aria-label="Find loaded collaboration records"]')`
      await waitFor(visible(filter))
      await click(filter); await win.webContents.insertText('layout-')
      const firstRecord = `${folder('collaboration')}.querySelector('[data-source-message]')`
      await waitFor(`${filter}.value==='layout-'`)
      await waitFor(visible(firstRecord)); await reveal(firstRecord); await click(firstRecord)
      const dispatch = `${folder('collaboration')}.querySelector('[data-dispatch-source]')`
      await waitFor(visible(dispatch))
      const dispatchId = await evaluate(`${dispatch}.dataset.dispatchSource`)
      await click(collaborationBack)
      await choose('collaboration')
      await waitFor(visible(dispatch))
      assert.equal(await evaluate(`${dispatch}.dataset.dispatchSource`), dispatchId, 'Reopening collaboration returns to the original detail')
      await click(`([...${folder('collaboration')}.querySelectorAll('button')].find(item=>item.textContent==='Back to records'))`)
      await waitFor(visible(filter))
      assert.equal(await evaluate(`${filter}.value`), 'layout-', 'Reopening collaboration retains the original query')
      await click(collaborationBack)
    }
    for (const name of ['user', 'system']) {
      result.stage = { width, theme, phase: name }; await choose(name)
      if (name === 'user') {
        await waitFor(`${folder(name)}.querySelectorAll('[data-input-mailbox-key]').length===2`)
        assert.ok(await evaluate(`${folder(name)}.querySelector('[data-input-mailbox-scope][data-compact]') && ${folder(name)}.querySelectorAll('[data-input-mailbox-key] button[data-record-key]').length===2`), 'Desktop input journal consumes the shared compact record frame')
      }
      if (name === 'system') await waitFor(`${folder(name)}.querySelector('.composer-notice')`)
      assert.equal(await evaluate(`${folder(name)}.hidden`), false)
      if (width === 380 && theme === 'dark') await frame(width, theme, name)
    }
    assert.deepEqual(await evaluate('identityMenu.progressFacts()'), initialProgress, 'Mailbox navigation does not query or observe Automation')
    assert.equal(await evaluate(`Boolean(${control('Automation')})`), false)
    await evaluate(`${tab('system')}.focus()`); await key('Home', 'Home', 36); await waitFor(`document.activeElement===${tab('user')}`)
    await key('End', 'End', 35); await waitFor(`document.activeElement===${tab('system')}`)
    await preserve(before)
    if (width === 320) {
      await choose('user')
      const record = `${folder('user')}.querySelector('[data-input-mailbox-key] button[data-record-key]')`
      await waitFor(visible(record)); await reveal(record); await click(record)
      const inputDetail = `${folder('user')}.querySelector('.composer-mailbox__detail[data-record-key]')`
      const info = `${inputDetail}.querySelector('[aria-label="Message details"]')`
      await waitFor(visible(info)); await reveal(info); await click(info)
      const identity = `${inputDetail}.querySelector('.conversation-input-details__body .composer-mailbox__record-facts code')`
      await waitFor(visible(identity))
      assert.equal(await evaluate(`${identity}.textContent`), `layout-human-${theme}-${width}`)
      assert.equal(await evaluate(`${inputDetail}.querySelector('.message-delivery-disclosure').open`), false)
      await reveal(identity); await frame(width, theme, 'input-record-info')
      await reveal(back); await click(back); await waitFor(visible(record))
    }
    if (width === 380 && theme === 'dark') {
      await choose('user')
      const journal = `${folder('user')}.querySelectorAll('[data-input-mailbox-key] button[data-record-key]')`
      const inputDetail = `${folder('user')}.querySelector('.composer-mailbox__detail[data-record-key]')`
      await waitFor(visible(`${journal}[0]`)); await reveal(`${journal}[0]`); await click(`${journal}[0]`)
      await waitFor(`${inputDetail}?.querySelector('.log-turn__body')?.textContent.includes('作者自己写下的原始标记')`)
      assert.equal(await evaluate(`${inputDetail}.querySelector('.log-turn__body').textContent.includes('<amux>作者自己写下的原始标记，不能再次解包</amux>')`), true, 'Body-boundary authored tags remain literal text')
      const journalCopy = `${inputDetail}.querySelector('[aria-label="Copy message"]')`
      await reveal(journalCopy); await click(journalCopy); await waitFor('identityMenu.facts().clipboard.at(-1)===identityMenu.mailboxLayoutFacts().inputCopies[0]')
      await frame(width, theme, 'journal-detail')
      await click(back); await waitFor(`${journal}.length===2`)
      await reveal(`${journal}[1]`); await click(`${journal}[1]`)
      await waitFor(`${inputDetail}?.querySelector('.log-turn__body')?.textContent.includes('原文唯一尾段-dark-380-202-完整保留')`)
      const declaration = `${inputDetail}.querySelector('button[aria-label="Message details"]')`
      await reveal(declaration); await click(declaration); await painted()
      assert.equal(await evaluate(`${inputDetail}.querySelector('.conversation-a2a-protocol-details pre')?.textContent`),
        await evaluate('identityMenu.mailboxLayoutFacts().inputCopies[1]'), 'The message inspector shows the original protocol and body')
      assert.equal(await evaluate(`${inputDetail}.querySelector('.log-turn__declared-context pre')?.textContent`), '<amux>原平台上下文-dark-380</amux>', 'Wire boundary retains its wrapper in the original context disclosure')
      await click(`${inputDetail}.querySelector('.conversation-detail-popover__head button')`)
      await reveal(journalCopy); await click(journalCopy); await waitFor('identityMenu.facts().clipboard.at(-1)===identityMenu.mailboxLayoutFacts().inputCopies[1]')
      await click(back); await waitFor(`${journal}.length===2`)
      // Fill remains an explicit action on the same original MID, preserving existing draft text.
      await choose('inbox'); await reveal(top)
      const fill = `${top}.parentElement.querySelector('[aria-label="填入草稿"]')`
      await reveal(fill); await click(fill); await waitFor(`${editor}.textContent.includes('原文唯一尾段')`)
      const filled = await evaluate(`identityMenu.facts().drafts[${JSON.stringify(original.agentSessionId)}]`)
      assert.ok(filled.includes(draft) && filled.includes(original.body))
      assert.equal(await evaluate(`window.mailboxLayoutEditor===${editor}`), true, 'Explicit Fill keeps the original editor node')
      assert.equal((await evaluate('identityMenu.terminal()')).id, before.terminal.id, 'Explicit Fill keeps the original terminal while the longer draft may grow')
      assert.deepEqual(await evaluate('identityMenu.facts().queues'), before.queues)
    }
    if (width === 320 && theme === 'dark') {
      await choose('inbox')
      await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: width * 2 + 1, height: 550, deviceScaleFactor: 1, mobile: false }); await painted()
      const short = await evaluate(`(() => {const p=${panel},body=${content},close=p.querySelector('[aria-label="Close mailbox"]'),row=${top};return {panel:p.getBoundingClientRect().toJSON(),content:body.getBoundingClientRect().toJSON(),close:close.getBoundingClientRect().toJSON(),row:row.getBoundingClientRect().toJSON()}})()`)
      assert.ok(short.content.height > 80 && short.close.top >= 0 && short.panel.bottom <= 550, 'The short mailbox keeps Close and a usable reading viewport')
      await evaluate(`${content}.scrollTop=0`); await frame(width, theme, 'short')
      const notificationRows = await evaluate(`(() => {
        const rows = [...${rows('inbox')}].filter(row => row.parentElement.querySelector('[data-mailbox-notification-action]'))
        return rows.map(row => {
          const footer = row.parentElement.querySelector('.composer-mailbox__record-footer')
          return { bodyBottom: row.getBoundingClientRect().bottom, actionsTop: footer.getBoundingClientRect().top }
        })
      })()`)
      assert.ok(notificationRows.length > 0 && notificationRows.every(item => item.actionsTop >= item.bodyBottom),
        'Notification controls stay below the sender and preview in a short mailbox')
    }
    // Explicit Fill hands focus back to the editor; Escape belongs to the mailbox only inside it.
    await evaluate(`${panel}.querySelector('[aria-label="Close mailbox"]').focus()`)
    await key('Escape', 'Escape', 27); await waitFor(`!${panel}.matches(':popover-open')`)
    result.stage.phase = 'automation'
    const entry = `${surface}.querySelector('button.agent-automation-entry[aria-label^="Automation for "]')`
    const manager = `document.querySelector('.automation-window[data-mode="session"]')`
    await click(entry)
    const create = `${manager}?.querySelector('.calendar-schedules__heading button')`
    await waitFor(visible(create)); await reveal(create); await click(create)
    const continueWork = `${manager}.querySelector('input[type="radio"][value="progress"]').closest('label')`
    await waitFor(visible(continueWork)); await reveal(continueWork); await click(continueWork)
    const minutes = `${manager}.querySelector('[aria-label="Continuous progress setup"] input[type="number"]')`
    await waitFor(visible(minutes)); await reveal(minutes); await click(minutes); win.webContents.selectAll(); await key('Backspace', 'Backspace', 8); await win.webContents.insertText('23')
    await waitFor(`${minutes}.value==='23'`); await evaluate(`window.mailboxLayoutProgress=${minutes}`)
    await key('Escape', 'Escape', 27); await waitFor(visible(create)); await click(create)
    await waitFor(visible(continueWork)); await reveal(continueWork); await click(continueWork)
    await waitFor(visible(minutes))
    assert.equal(await evaluate(`${continueWork}.querySelector('input').checked`), true, 'Continue work is selected again')
    assert.equal(await evaluate(`window.mailboxLayoutProgress===${minutes} && ${minutes}.value==='23'`), true, 'The independent editor retains the original draft on Back')
    assert.equal(await evaluate('identityMenu.progressReadsOnVisible()'), 1, 'Navigation does not duplicate progress refreshes')
    if (width === 380 && theme === 'dark') await frame(width, theme, 'progress')
    await click(`${manager}.querySelector('[aria-label="Close Automation"]')`)
    await waitFor(`!${manager} && document.activeElement===${entry}`)
    assert.equal(await evaluate('identityMenu.progressReadsOnVisible()'), 0, 'Closing Automation releases progress observation')
    result.mailboxLayout.push({ width, theme, nav, card, original: { hostId: original.hostId, agentSessionId: original.agentSessionId, messageId: original.incoming }, calls: await evaluate('identityMenu.mailboxLayoutFacts().calls') })
  }
  assert.equal(result.mailboxLayout.length, 6)
}
