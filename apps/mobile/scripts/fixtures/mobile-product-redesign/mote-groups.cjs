const assert = require('node:assert/strict')
module.exports = async ({ win, read, until, resize, tap, button, capture, result, phase }) => {
  const sheet = '.mobile-sheet--mote-groups'
  const views = sheet + ' [aria-label="群聊与成员会话"]'
  const openViews = async () => {
    if (!await read(`Boolean(document.querySelector('${views}')?.getClientRects().length)`)) await button('Club 成员', sheet)
  }
  const originalDraft = '主对话仍保留这份原草稿。'
  const groupDraft = '确认这周的工期后再回到群里。'
  const groupDraftPresent = `(() => {
    const editor = document.querySelector('${sheet} [aria-label="群消息"]')
    const mention = editor?.querySelector('[data-tool-reference=mote]')
    const plain = editor?.textContent.replace(/\u00a0/g, ' ').replace(/\u200b/g, '').trim()
    return mention?.textContent === '@资料协作' && plain.startsWith(mention.textContent) &&
      plain.slice(mention.textContent.length).trim() === ${JSON.stringify(groupDraft)}
  })()`
  const checkWorkface = async () => {
    await until('mobileProductScene.facts().record.presentation?.moteView?.section === "threads"')
    const record = await read('mobileProductScene.facts().record')
    assert.equal(record.selectedSessionId, 'session-mote')
    assert.equal(record.presentation.moteView.spaceId, 'mote-original')
    assert.ok(record.conversation.drafts.some(([, body]) => body === originalDraft))
    assert.ok(record.conversation.drafts.some(([, body]) => body.includes(groupDraft)))
    result.groupWorkface = { recordId: record.recordId, originalSession: record.selectedSessionId, drafts: record.conversation.drafts }
  }
  if (phase === 'restore') {
    await resize(332, 670)
    await read('mobileProductScene.setAppearance("light")')
    await until('document.querySelector(".mobile-mote-threads-panel:not([hidden]) .mobile-mote-groups-entry")')
    await checkWorkface()
    await button('群聊', '.mobile-mote-threads-panel')
    await button('下周实验方向', sheet)
    await openViews()
    await button('群聊', views)
    await until(groupDraftPresent)
    await capture('mobile-mote-group-restored-332-light')
    return
  }
  await resize(390, 800)
  await read('mobileProductScene.setAppearance("dark")')
  await until('document.querySelector(".mobile-mote-context[data-variant=main]")')
  await tap('.mobile-conversation-panel [contenteditable=true]', '原主对话草稿')
  win.webContents.insertText(originalDraft)
  await until(`mobileProductScene.facts().record.conversation.drafts.some(([,body])=>body===${JSON.stringify(originalDraft)})`)
  await tap('.mobile-header [data-mobile-back]', '返回 Mote 目录')
  await button('群聊', '.mobile-space-navigation')
  await until(`document.querySelector('${sheet} .mobile-mote-groups__row')?.textContent.includes('下周实验方向')`)
  await capture('mobile-mote-group-list-390-dark')
  await button('创建群聊', sheet)
  await until(`document.querySelectorAll('${sheet} .mote-group__candidate input').length===2`)
  await capture('mobile-mote-group-create-390-dark')
  await button('返回', sheet)
  await button('下周实验方向', sheet)
  await until(`document.querySelector('${sheet} .mote-group__message[data-own] .log-turn__who')?.textContent==='我'`)

  await read('(() => { window.clubOpenedLinks = []; window.open = (...args) => { window.clubOpenedLinks.push(args); return null } })()')
  const publicLink = id => sheet + ' [data-group-message-id="' + id + '"] a[role="link"]'
  for (const id of ['scope-message', 'public-reply']) {
    const link = publicLink(id)
    await read(`document.querySelector(${JSON.stringify(link)}).scrollIntoView({block:'center'})`)
    await tap(link, '打开公屏消息中的原网页')
  }
  assert.deepEqual(await read('window.clubOpenedLinks'), [
    ['https://example.test/mobile-group-source', '_blank', 'noopener,noreferrer'],
    ['https://example.test/mobile-group-result', '_blank', 'noopener,noreferrer'],
  ])
  await until(`document.querySelector('${sheet} .mote-group__identity .mote-group-avatar')?.dataset.faces === '2'`)
  await read(`document.querySelector('${sheet} .mote-group__timeline').scrollTop = 0`)
  await until(`document.querySelector('${sheet} .mote-group__announcement')?.textContent.includes('群公告已更新')`)
  await until(`(() => { const title = document.querySelector('${sheet} .mote-group__identity h2')
    return title.textContent === '下周实验方向' && title.scrollWidth <= title.clientWidth
  })()`)
  await capture('mobile-mote-group-public-390-dark')
  await resize(332, 670)
  await read('mobileProductScene.setAppearance("light")')
  const receiptButton = sheet + ' [data-group-message-id="scope-message"] .mote-group__progress'
  await read(`document.querySelector('${receiptButton}').scrollIntoView({block:'center'})`)
  await tap(receiptButton, '查看这条群消息的彩色回执')
  await until(`document.querySelector('.mote-group__receipt-popover')?.checkVisibility({visibilityProperty:true})`)
  assert.deepEqual(await read(`(() => {
    const button = document.querySelector('${receiptButton}')
    const pie = button.querySelector('.mote-group__receipt-pie')
    const bubble = button.parentElement.querySelector('.log-turn')
    const hit = button.getBoundingClientRect()
    const more = bubble.querySelector('[aria-label="更多消息操作"]').getBoundingClientRect()
    const gradient = getComputedStyle(pie).backgroundImage
    const columns = [...document.querySelectorAll('.mote-group__receipt-column')]
    const colors = columns.map(column => getComputedStyle(column.querySelector('h4 i')).backgroundColor)
    const gap = bubble.getBoundingClientRect().left - hit.right
    return { besideBubble: gap >= 0 && gap <= 8,
      touchTargets: [hit, more].every(rect => rect.width >= 44 && rect.height >= 44),
      iconWidth: pie.getBoundingClientRect().width,
      phases: columns.map(column => column.dataset.status),
      distinct: new Set(colors).size, legendMatches: colors.every(color => gradient.includes(color)) }
  })()`), { besideBubble: true, touchTargets: true, iconWidth: 13, phases: ['reported', 'pending', 'failed'], distinct: 3, legendMatches: true })
  await capture('mobile-mote-group-receipt-332-light')
  await tap(sheet + ' [data-group-message-id="scope-message"] .log-turn', '关闭回执明细')
  await until(`!document.querySelector('.mote-group__receipt-popover')`)
  await tap(sheet + ' [aria-label="群消息"]', '在本群点名资料协作')
  win.webContents.insertText('@资料')
  await until(`document.querySelector('[aria-label="点名成员"]')?.textContent === '资料协作'`)
  await capture('mobile-mote-group-mention-332-light')
  await tap('[aria-label="点名成员"] [role="option"]', '选择资料协作')
  await until(`document.querySelector('${sheet} [data-tool-reference=mote]')?.textContent === '@资料协作'`)
  await until('document.activeElement?.getAttribute("aria-label") === "群消息"')
  win.webContents.insertText(groupDraft)
  await until(`mobileProductScene.facts().record.conversation.drafts.some(([,body])=>body.includes(${JSON.stringify(groupDraft)}))`)
  const bounds = await read(`(()=>{const n=document.querySelector('${sheet}');const composer=n.querySelector('.mote-group__composer');return {sheet:n.getBoundingClientRect().toJSON(), composer:composer.getBoundingClientRect().toJSON(), width:innerWidth,height:innerHeight}})()`)
  assert.ok(bounds.composer.bottom <= bounds.height && bounds.sheet.right <= bounds.width)
  await capture('mobile-mote-group-compose-332-light')
  assert.equal(await read(`!!document.querySelector('${sheet} .mote-group__audience')`), false, 'Mentions use the editor directly')
  const fit = await read(`(()=>{const timeline=document.querySelector('${sheet} .mote-group__timeline');const right=timeline.getBoundingClientRect().right;return [...timeline.querySelectorAll('.log-turn')].every(bubble=>bubble.getBoundingClientRect().right<=right+1)})()`)
  assert.ok(fit, 'Quoted message bubbles remain inside the original narrow reading pane')
  await button('群资料', sheet + ' .mote-group__header-actions')
  await until(`document.querySelector('${sheet} .mote-group-settings')?.textContent.includes('管理员')`)
  await capture('mobile-mote-group-members-332-light')
  await button('公告与设置', sheet + ' [aria-label="群资料分区"]')
  await until(`document.querySelector('${sheet} .mote-group-settings select')?.selectedOptions[0]?.textContent === '实验资料'`)
  const replyOption = sheet + ' .mote-group-settings input[role="switch"]'
  await until(`document.querySelector('${replyOption}')?.checkVisibility() && !document.querySelector('${replyOption}').checked`)
  await tap(replyOption, '被点名的是别人时也按需回复')
  await until(`document.querySelector('${replyOption}').checked`)
  await capture('mobile-mote-group-settings-332-light')
  await tap(sheet + ' .mote-group__header-actions [aria-label="群文件"]', '原群文件')
  const files = sheet + ' .mote-group-files'
  await until(`document.querySelector('${files}')?.textContent.includes('实验决策.md')`)
  await capture('mobile-mote-group-files-332-light')
  await button('实验决策.md', files)
  await until(`document.querySelector('${files} article h1')?.textContent === '实验决策'`)
  await capture('mobile-mote-group-file-reader-332-light')
  await button('返回上层来源', files)
  await until(`document.querySelector('${files}')?.textContent.includes('实验决策.md')`)
  await button('返回群聊', files)
  await until(`!document.querySelector('${sheet} .mobile-mote-groups__content').hidden`)
  await button('返回', sheet + ' .mote-group__header-actions')
  await until(groupDraftPresent)
  await openViews()
  await button('我的 Mote', views)
  await until(`document.querySelector('${sheet} .mote-group__original-thread')?.getAttribute("aria-label") === "我的 Mote 的群内会话"`)
  await until(`document.querySelector('${sheet} .mobile-mote-groups__thread')?.innerText.includes('请保留原来的依据')`)
  assert.equal(await read(`!!document.querySelector('${sheet} [aria-label="群消息"]')`), false)
  assert.equal(await read(`!!document.querySelector('${sheet} .mote-group__timeline')`), false)
  await capture('mobile-mote-group-perspective-332-light')
  await button('群聊', views)
  await until(groupDraftPresent)
  await button('关闭面板', sheet)
  await button('我的 Mote', '.mobile-space-navigation')
  await button('Threads', '.mobile-mote-context')
  await button('群聊', '.mobile-mote-threads-panel')
  await button('下周实验方向', sheet)
  await until(`document.querySelector('${sheet} .mote-group__original-thread')?.getAttribute("aria-label") === "我的 Mote 的群内会话"`)
  await until(`document.querySelector('${sheet} .mobile-mote-groups__thread')?.innerText.includes('请保留原来的依据')`)
  await capture('mobile-mote-group-thread-entry-332-light')
  const calls = await read('mobileProductScene.facts().calls')
  assert.equal(calls.some(call => ['space.mote.group.send', 'sdk.submitAgentPrompt', 'sdk.ensureAgentContinuity'].includes(call.method)), false)
  assert.ok(calls.some(call => call.method === 'space.mote.group.list' && call.params.moteId === 'mote-original'))
  assert.ok(calls.some(call => call.method === 'space.mote.group.progress' &&
    call.params.groupId === 'mobile-product-group' && call.params.messageIds.includes('scope-message')))
  const fileReads = calls.filter(call => call.method.startsWith('space.mote.group.file.'))
  assert.ok(fileReads.length >= 3)
  assert.ok(fileReads.every(call => call.params.groupId === 'mobile-product-group'))
  assert.equal(calls.some(call => call.method.startsWith('file.') && call.params.zoneId === 'zone-group-files'), false)
  assert.ok(fileReads.some(call => call.method === 'space.mote.group.file.read' && call.params.path === '实验决策.md'))
  result.groupFiles = { fileReads }
  result.groupBounds = bounds
  await checkWorkface()
}
