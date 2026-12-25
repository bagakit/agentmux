const assert = require('node:assert/strict')

module.exports = async ({ win, read, until, resize, tap, button, capture, result, openMote, detailsOnly, rereadOnly }) => {
  if (rereadOnly) await read('mobileProductScene.prepareLocalConversationControls(); mobileProductScene.failConversationRead()')
  await button('Focus', '.mobile-navigation')
  await button('日常协作', '.mobile-focus-project')
  await until('!!document.querySelector(".mobile-conversation-panel:not([hidden]) [contenteditable=true]")')
  await read('window.statusOriginalEditor=document.querySelector(".mobile-conversation-panel:not([hidden]) [contenteditable=true]");statusOriginalEditor.focus()')
  await win.webContents.insertText('保留这份草稿，状态变化不挤动阅读。')
  await until('mobileProductScene.facts().record.conversation.drafts.some(([,text])=>text.includes("状态变化"))')
  if (rereadOnly) {
    const header = '.mobile-conversation-read-status'
    await button('当前对话操作')
    await until("!!document.querySelector('.mobile-session-diagnostic')")
    await until(`document.querySelector('.mobile-session-diagnostic')?.textContent.includes('返回并重试原读取')`)
    await read('mobileProductScene.holdConversationRead()')
    await button('返回并重试原读取', '.mobile-session-diagnostic')
    await until(`!document.querySelector('[role=dialog]') && document.querySelector('${header}')?.textContent === '正在重读…'`)
    assert.equal(await read("!!document.querySelector('.mobile-conversation__empty')"), false)
    const composerTop = new Map()
    for (const [width, height, appearance] of [[390, 844, 'light'], [320, 660, 'dark']]) {
      await resize(width, height)
      await read(`mobileProductScene.setAppearance(${JSON.stringify(appearance)})`)
      await capture(`first-reread-pending-${width}-${appearance}`)
      composerTop.set(width, await read("statusOriginalEditor.closest('.mobile-conversation__composer').getBoundingClientRect().top"))
    }
    await read('mobileProductScene.releaseConversationRead()')
    await until(`document.querySelector('${header}')?.textContent === '读取失败'`)
    assert.ok(await read('statusOriginalEditor.textContent.includes("状态变化")'))
    await capture('first-reread-failed-320-dark')
    await read('mobileProductScene.recoverConversationHistory()')
    await button('当前对话操作')
    await button('返回并重试原读取', '.mobile-session-diagnostic')
    await button('更早消息')
    const oldPage = `document.body.innerText.includes('最初的两份资料都留下')`
    await until(oldPage)
    await button('较新消息')
    await until(`document.querySelector('${header}')?.textContent === '读取失败'`)
    assert.ok(await read(oldPage))
    const checkTail = async (width, appearance) => {
      const layout = await read(`(() => {
        const feed = document.querySelector('.mobile-conversation__reading')
        const action = feed.parentElement.querySelector('.mobile-reading-latest')
        const target = action.getBoundingClientRect()
        const body = [...feed.querySelectorAll('[data-speaker-role="agent"] > .log-turn__body')].at(-1)
        const range = document.createRange()
        range.selectNodeContents(body)
        return {
          text: range.toString(), lines: [...range.getClientRects()].filter(r => r.height && r.width).map(r => ({
            ...r.toJSON(), hit: body.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
          })),
          reader: feed.getBoundingClientRect().toJSON(), owner: feed.parentElement.getBoundingClientRect().toJSON(), target: target.toJSON(),
          composer: statusOriginalEditor.closest('.mobile-conversation__composer').getBoundingClientRect().top,
          hit: !action.disabled && action.contains(document.elementFromPoint(target.x + target.width / 2, target.y + target.height / 2))
        }
      })()`)
      result.operations.push({ action: 'history-tail', width, appearance, layout })
      assert.equal(layout.composer, composerTop.get(width))
      assert.ok(layout.hit && layout.target.height >= 44 && layout.target.width >= 44)
      assert.ok(layout.target.top >= layout.owner.top && layout.target.bottom <= layout.owner.bottom && layout.owner.bottom <= layout.composer)
      assert.ok(layout.text.includes('再列出需要验证的问题。') && layout.lines.length > 0)
      for (const line of layout.lines) {
        assert.ok(line.top >= layout.reader.top && line.bottom <= layout.reader.bottom)
        assert.ok(line.bottom <= layout.target.top || line.right <= layout.target.left,
          'The floating latest action must leave every line of the retained reply readable')
        assert.ok(line.hit, 'The retained reply remains reachable at each line')
      }
    }
    const photos = async state => {
      const sizes = state === 'held'
        ? [[320, 660, 'dark'], [320, 660, 'light'], [390, 844, 'dark'], [390, 844, 'light']]
        : [[320, 660, 'dark'], [390, 844, 'light']]
      for (const [width, height, appearance] of sizes) {
        await resize(width, height)
        await read(`mobileProductScene.setAppearance(${JSON.stringify(appearance)})`)
        await capture(`expired-history-${state}-${width}-${appearance}`)
        if (state === 'held') await checkTail(width, appearance)
      }
    }
    await photos('held')
    await button('当前对话操作')
    const status = '.mobile-session-diagnostic'
    await until(`document.querySelector('${status}')?.textContent.includes('返回并读取当前记录')`)
    assert.equal(await read(`document.querySelector('${status}').textContent.includes('重试原读取')`), false)
    await photos('actions')
    const start = await read('mobileProductScene.facts().calls.length')
    await read('mobileProductScene.holdConversationRead()')
    await button('返回并读取当前记录', status)
    await until(`!document.querySelector('[role=dialog]') && document.querySelector('${header}')?.textContent === '正在重读…'`)
    assert.ok(await read(oldPage))
    await capture('expired-history-returning-390-light')
    await checkTail(390, 'light')
    await read('mobileProductScene.releaseConversationRead()')
    await until(`!document.querySelector('${header}') && document.body.innerText.includes('这两个想法')`)
    assert.equal(await read(oldPage), false)
    assert.ok(await read('statusOriginalEditor.isConnected && statusOriginalEditor.textContent === "保留这份草稿，状态变化不挤动阅读。"'))
    const reads = await read(`mobileProductScene.facts().calls.slice(${start}).filter(c=>c.method==='sdk.readHistoryWindow').map(c=>c.params)`)
    const fresh = reads.filter(input => input.nativeSource && !input.view && !input.cursor)
    assert.equal(fresh.length, 1)
    assert.equal(fresh[0].nativeSource.nativeSessionId, 'native-' + fresh[0].agentSessionId)
    assert.ok(reads.every(input => !input.cursor && input.view !== 'history-view'))
    result.operations.push({ action: 'expired-history-current-source-restored-with-original-draft', reads })
    await capture('expired-history-current-390-light')

    // A reduced viewport makes these same records scrollable without adding fixture DOM.
    await resize(320, 340)
    await read(`window.statusReader = document.querySelector('.mobile-conversation__reading')
      statusReader.scrollTop = statusReader.scrollHeight
      new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`)
    await until('statusReader.scrollHeight > statusReader.clientHeight && !document.querySelector(".mobile-reading-latest")')
    const selection = await read(`(() => {
      const range = document.createRange()
      range.selectNodeContents(statusReader.querySelector('[data-speaker-role="human"] > .log-turn__body'))
      getSelection().removeAllRanges()
      getSelection().addRange(range)
      statusReader.scrollTop = 0
      return getSelection().toString()
    })()`)
    assert.ok(selection.includes('这两个想法'))
    await until('!!document.querySelector(".mobile-reading-latest")')
    await capture('history-scroll-start-320-light')
    assert.equal(await read('getSelection().toString()'), selection)
    assert.equal(await read('statusReader.scrollTop'), 0)
    // Center an actual selected line while the same page still has content on both sides.
    await read(`(() => {
      const line = [...getSelection().getRangeAt(0).getClientRects()].filter(r => r.width && r.height).at(-1)
      statusReader.scrollTop = line.y + line.height / 2 - statusReader.getBoundingClientRect().top - statusReader.clientHeight / 2
    })()`)
    await capture('history-scroll-middle-320-light')
    const middle = await read(`(() => {
      const action = document.querySelector('.mobile-reading-latest'), target = action.getBoundingClientRect()
      const line = [...getSelection().getRangeAt(0).getClientRects()].filter(r => r.width && r.height).at(-1)
      const body = statusReader.querySelector('[data-speaker-role="human"] > .log-turn__body')
      return { selection: getSelection().toString(), line: line.toJSON(), target: target.toJSON(),
        reader: statusReader.getBoundingClientRect().toJSON(), top: statusReader.scrollTop,
        remaining: statusReader.scrollHeight - statusReader.clientHeight - statusReader.scrollTop,
        composer: statusOriginalEditor.closest('.mobile-conversation__composer').getBoundingClientRect().top,
        lineHit: body.contains(document.elementFromPoint(line.x + line.width / 2, line.y + line.height / 2)),
        hit: !action.disabled && action.contains(document.elementFromPoint(target.x + target.width / 2, target.y + target.height / 2)) }
    })()`)
    result.operations.push({ action: 'selected-middle-line', middle })
    assert.equal(middle.selection, selection)
    assert.ok(middle.top > 0 && middle.remaining > 0)
    assert.ok(middle.reader.bottom <= middle.target.top, 'The latest action must clear the entire scrolling area mid-page')
    assert.ok(middle.line.top >= middle.reader.top && middle.line.bottom <= middle.reader.bottom && middle.lineHit)
    assert.ok(middle.hit && middle.target.height >= 44 && middle.target.width >= 44 && middle.target.bottom <= middle.composer)
    await tap('.mobile-reading-latest', 'Return to the original current record', { scroll: false })
    await until('!document.querySelector(".mobile-reading-latest") && Math.abs(statusReader.scrollHeight - statusReader.clientHeight - statusReader.scrollTop) <= 1')
    assert.equal(await read('statusReader.clientHeight'), await read('statusReader.parentElement.clientHeight'))
    assert.equal(await read("statusOriginalEditor.closest('.mobile-conversation__composer').getBoundingClientRect().top"), middle.composer)
    assert.ok(await read('statusOriginalEditor.isConnected && statusOriginalEditor.textContent === "保留这份草稿，状态变化不挤动阅读。"'))
    return
  }
  const start = await read('mobileProductScene.facts().calls.length')
  if (detailsOnly) {
    await resize(390, 660)
    await read('mobileProductScene.setConversationStatus("parallel")')
    await button('当前对话操作')
    await until('!!document.querySelector(".mobile-session-diagnostic")')
    const status = '.mobile-session-diagnostic'
    const trigger = status + ' .ui-notice-details > summary'
    await until(`[...document.querySelectorAll(${JSON.stringify(trigger)})].some(node => node.textContent.includes("连接详情"))`)
    const notice = '.mobile-session-diagnostic__source:has(> .mobile-text-button) > .ui-notice-diagnostics > .ui-notice-details'
    const opened = `document.querySelector(${JSON.stringify(notice)})?.open`
    for (const appearance of ['dark', 'light']) {
      await read(`mobileProductScene.setAppearance(${JSON.stringify(appearance)})`)
      if (appearance === 'dark') {
        await read(`document.querySelector(${JSON.stringify(notice)}).addEventListener('animationstart', event => {
          if (event.animationName !== 'notice-details-reveal') return
          const animation = event.target.getAnimations().find(value => value.animationName === event.animationName)
          animation.pause()
          animation.currentTime = animation.effect.getComputedTiming().activeDuration / 3
          window.connectionDisclosureAnimation = animation
        }, { once: true })`)
      } else await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
      await tap(notice + ' > summary', 'Read original connection details')
      await until(opened)
      const content = await read(`document.querySelector(${JSON.stringify(notice)}).innerText`)
      assert.ok(content.includes('CONNECTION_OBSERVATION_FAILED'))
      if (appearance === 'dark') {
        await until('window.connectionDisclosureAnimation?.playState === "paused"')
        await capture('connection-details-opening')
        await read('window.connectionDisclosureAnimation.play()')
      } else assert.equal(await read(`document.querySelector(${JSON.stringify(notice)}).getAnimations({subtree:true}).length`), 0)
      await read(`Promise.allSettled(document.querySelector(${JSON.stringify(notice)}).getAnimations({subtree:true}).map(animation => animation.finished))`)
      await capture('connection-details-' + appearance)
      await tap(notice + ' > summary', 'Close original connection details')
      await until('!' + opened)
    }
    await button('关闭面板', '[role=dialog]')
    await until('!document.querySelector("[role=dialog]")')
    assert.ok(await read('statusOriginalEditor.textContent.includes("状态变化")'))
    await capture('connection-details-closed-draft')
    const writes = await read(`mobileProductScene.facts().calls.slice(${start}).filter(call=>/submitAgentPrompt|signalAgent|resumeAgent|ensureAgentContinuity/.test(call.method))`)
    assert.deepEqual(writes, [])
    return
  }

  const geometry = () => read(`(() => {
    const r=s=>{const n=document.querySelector(s);return n?n.getBoundingClientRect().toJSON():null}
    return {header:r('.mobile-header'),reader:r('.mobile-conversation-panel:not([hidden]) .mobile-conversation__reading'),composer:r('.mobile-conversation-panel:not([hidden]) .mobile-conversation__composer'),action:r('[aria-label="当前对话操作"]'),
      editor:document.querySelector('.mobile-conversation-panel:not([hidden]) [contenteditable=true]')===statusOriginalEditor,draft:statusOriginalEditor.textContent,
      inline:!!document.querySelector('.mobile-conversation__connection,.mobile-conversation > .mobile-conversation__notice'),bottom:!!document.querySelector('.mobile-notice-stack .mobile-service-notice'),
      mark:document.querySelector('[aria-label="当前对话操作"]')?.getAttribute('aria-description'),placeholder:statusOriginalEditor.getAttribute('data-placeholder')}
  })()`)
  result.conversationStatus = []
  for (const [width, height] of [[390,844], [320,760], [390,480]]) for (const appearance of ['dark','light']) {
    await resize(width,height); await read(`mobileProductScene.setAppearance(${JSON.stringify(appearance)})`)
    await read('mobileProductScene.setConversationStatus("active")')
    await until(`!document.querySelector('[aria-label="当前对话操作"]').hasAttribute('data-conversation-status')`)
    await read('Promise.all(document.querySelector(".mobile-app").getAnimations({subtree:true}).filter(a=>a.effect?.getComputedTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{})))')
    const normal = await geometry()
    assert.ok(normal.header.height >= 44 && normal.header.height <= 48, 'The header fits one compact touch row')
    assert.ok(normal.action.height>=44&&normal.action.width>=44,'The original action keeps a 44px touch target')
    for (const state of ['retired','unconfirmed','parallel']) {
      await read(`mobileProductScene.setConversationStatus(${JSON.stringify(state)})`)
      await until(`document.querySelector('[aria-label="当前对话操作"]').getAttribute('aria-description')===${JSON.stringify(state === 'retired' ? '历史对话' : state === 'parallel' ? 'Mac 连接需要查看' : '对话信息待确认')}`)
      await read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
      const current = await geometry()
      assert.equal(current.inline,false,'Connection diagnostics never insert a row above the original reader')
      assert.equal(current.bottom,false,'Metadata diagnostics never insert a bottom service row')
      result.geometryDebug = {normal,current,state,width,height,appearance}
      for (const part of ['header','reader','composer','action']) for (const key of ['x','y','width','height']) assert.ok(Math.abs(current[part][key]-normal[part][key])<1,`${part} ${key} remains stable when ${state}`)
      assert.equal(current.editor,true,'The original editor remains mounted across observation changes')
      assert.equal(current.draft,'保留这份草稿，状态变化不挤动阅读。')
      assert.equal(await read('document.activeElement===statusOriginalEditor'),true,'Status changes preserve editor focus')
      await capture(`conversation-status-${state}-${width}x${height}-${appearance}`)
      await button('当前对话操作')
      await until(`document.querySelector('.mobile-session-diagnostic')?.dataset.conversationStatus===${JSON.stringify(state === 'parallel' ? 'unconfirmed' : state)}`)
      const detail = await read(`(()=>{const n=document.querySelector('.mobile-session-diagnostic');return {text:n.textContent,rect:n.getBoundingClientRect().toJSON(),sheet:document.querySelector('[role=dialog]').getBoundingClientRect().toJSON()}})()`)
      if(state==='retired') {assert.ok(detail.text.includes('内容仍可阅读'));assert.equal(detail.text.includes('离线'),false)}
      if(state==='parallel') for(const reason of ['METADATA_POINT_READ_FAILED','HISTORY_READ_FAILED','CONNECTION_OBSERVATION_FAILED']) assert.ok(detail.text.includes(reason),'Separate source details retain the original reason: '+reason)
      assert.ok(detail.sheet.y>=0&&detail.sheet.y+detail.sheet.height<=height+1,'The existing detail sheet stays within the viewport')
      if (width===320 || height===480) await capture(`conversation-status-${state}-details-${width}x${height}-${appearance}`)
      await button('关闭面板','[role=dialog]')
      await until('!document.querySelector("[role=dialog]")')
      // Radix returns focus to the original 44px trigger; typing resumes in the same editor.
      await read('statusOriginalEditor.focus()')
      result.conversationStatus.push({width,height,appearance,state,normal,current,detail})
    }
  }
  await resize(390,844); await read('mobileProductScene.setAppearance("light");mobileProductScene.setConversationStatus("retired-reading")')
  await until(`document.querySelector('[aria-label="当前对话操作"]').getAttribute('aria-description')==='对话记录读取需要重试'`)
  await capture('conversation-status-retired-reading-390-light')
  await button('当前对话操作')
  await until('document.querySelector(".mobile-session-diagnostic")?.dataset.conversationStatus==="retired"')
  const retiredFailure = await read('document.querySelector(".mobile-session-diagnostic").textContent')
  assert.ok(retiredFailure.includes('历史对话') && retiredFailure.includes('HISTORY_READ_FAILED'),'A historical record retains its independent reading failure')
  await capture('conversation-status-retired-reading-details-390-light')
  await button('关闭面板','[role=dialog]')
  await read('mobileProductScene.setConversationStatus("active")')
  await button('当前对话操作')
  await button('返回并重新读取对话','.mobile-session-diagnostic')
  await until('!document.querySelector("[role=dialog]")')
  await button('当前对话操作')
  await until('document.querySelector(".mobile-session-diagnostic")?.dataset.conversationStatus==="active"')
  assert.equal(await read('document.querySelector(".mobile-session-diagnostic").textContent.includes("METADATA_POINT_READ_FAILED")'),false,'Successful exact reread clears its stale metadata issue')
  const writes = await read(`mobileProductScene.facts().calls.slice(${start}).filter(c=>/submitAgentPrompt|respondAgentInteraction|signalAgent|ensureAgentContinuity|resumeAgent/.test(c.method)||['agent.open','agent.resume','file.upload'].includes(c.method))`)
  assert.deepEqual(writes,[],'Status disclosure and explicit reread never dispatch inputs, answers, uploads or recovery')
}
