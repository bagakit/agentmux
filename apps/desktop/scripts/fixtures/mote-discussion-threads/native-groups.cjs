const { selectThreadCategory } = require('./thread-category.cjs')
const assert = require('node:assert/strict')

module.exports = async ({ win, panel, findButton, read, until, click, type, capture, theme, threadReview }) => {
 const rail = label => 'js:' + panel + '.querySelector(' + JSON.stringify('button[aria-label="' + label + '"]') + ')'
 const named = label => 'js:' + findButton(label)
 const groupViews = panel + '.querySelector(".mote-group__conversation-views")'
 const publicTab = 'js:' + groupViews + '.querySelector("button")'
 const memberViewToggle = panel + '.querySelector(".mote-group__member-view-toggle")'
 const openMemberViews = async () => {
   await until(memberViewToggle + '?.checkVisibility()', 'Club members are disclosed from the original Group header')
   if (await read(memberViewToggle + '.getAttribute("aria-expanded")') !== 'true') await click('js:' + memberViewToggle)
   await until(groupViews + '?.checkVisibility()', 'The original public and member Thread tabs expand on demand')
 }
 const groupThread = panel + '.querySelector(".mote-group__original-thread [data-mote-session-conversation]")'
 const press = (keyCode, modifiers = []) => win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
 const receipt = 'document.querySelector(".mote-group__receipt-popover")'
 const openReceipt = async trigger => {
   await read(trigger + '.scrollIntoView({block:"center"})')
   await until(`(() => {
     const anchor = ${trigger}
     if (anchor?.getAttribute('aria-expanded') === 'true') return true
     if (!anchor?.checkVisibility()) return false
     const rect = anchor.getBoundingClientRect()
     return anchor.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
   })()`, 'The original receipt trigger remains reachable after layout settles')
   if (await read(trigger + '.getAttribute("aria-expanded")') !== 'true') await click('js:' + trigger, { settleAfter: false })
   await until(receipt + '?.checkVisibility({visibilityProperty:true})', 'Delivery receipt opens beside its original message')
   const { frame, source, overlay } = await read(`(() => {
     const anchor = ${trigger}
     const bounds = node => node.getBoundingClientRect().toJSON()
     return { frame: bounds(anchor.closest('.mote-group__timeline')),
       source: bounds(anchor.closest('.mote-group__message').querySelector('.log-turn')),
       overlay: bounds(${receipt}) }
   })()`)
   assert.ok(overlay.top >= frame.top - 1 && overlay.bottom <= frame.bottom + 1, 'The receipt stays in the reading viewport and leaves the composer clear')
   assert.ok(overlay.top >= source.bottom - 1 || overlay.bottom <= source.top + 1, 'The receipt keeps the original short message readable')
 }
 const verifyOriginalThread = async () => {
   await until(groupThread + '?.checkVisibility()', 'The member opens the original Thread on the first activation')
   assert.deepEqual(await read('JSON.parse(' + groupThread + '.dataset.moteSessionConversation)'), { hostId: 'local', agentSessionId: 'mote-neighbor' })
   assert.equal(await read('!!' + panel + '.querySelector(".mote-group__timeline, .mote-group__composer")'), false)
 }
 const verifyPeerSpeaker = async thread => {
   const senderCard = text => `Array.from(${thread}.querySelectorAll('.log-turn')).find(row=>row.querySelector('.log-turn__body')?.innerText.includes(${JSON.stringify(text)}))`
   const knownSender = senderCard('我把两条验证路径的差异整理好了')
   const declaredSender = senderCard('这条记录只在正文里声明发件人')
   await until(knownSender + '?.querySelector(".log-turn__who")?.textContent === "设计搭档"', 'Original recorded A2A author uses the Mote name')
   assert.ok(await read(knownSender + '?.querySelector(".log-turn__node .mote-group__avatar")?.checkVisibility()'), 'The speaker uses the same Group Avatar as the roster')
   await until(declaredSender + '?.checkVisibility()', 'The text declaration remains readable')
   assert.notEqual(await read(declaredSender + '?.querySelector(".log-turn__who")?.textContent'), '设计搭档')
   assert.equal(await read('!!' + declaredSender + '?.querySelector(".log-turn__node .mote-group__avatar")'), false, 'A text declaration cannot borrow the Mote avatar')
 }
 const verifyReadingChrome = async () => {
   const geometry = await read(`(() => { const root=${panel},timeline=root.querySelector('.mote-group__timeline'),nav=root.querySelector('.mote-group__conversation-views'),header=root.querySelector('.mote-group__conversation-header'),announcement=root.querySelector('.mote-group__current-announcement');if(!timeline||!header)return null;const t=timeline.getBoundingClientRect(),n=nav?.getBoundingClientRect(),h=header.getBoundingClientRect(),a=announcement?.getBoundingClientRect(),style=getComputedStyle(timeline);const x=h.left+Math.min(24,h.width/2),y=h.top+h.height/2;return{timelineTop:t.top,chromeBottom:Math.max(h.bottom,n?.bottom??0,a?.bottom??0),overflowX:style.overflowX,overflowY:style.overflowY,messageInHeader:document.elementsFromPoint(x,y).some(node=>node.closest?.('.mote-group__message'))}})()`)
   assert.ok(geometry, 'The original Group chrome and reading viewport are mounted')
   assert.ok(geometry.timelineTop >= geometry.chromeBottom - 1, 'The reading viewport starts after the complete fixed chrome')
   assert.equal(geometry.overflowX, 'hidden')
   assert.equal(geometry.overflowY, 'auto')
   assert.equal(geometry.messageInHeader, false, 'Message content never paints through the Group header')
 }
 await until(panel + '.innerText.includes("协作体验研究")', 'Native group drives actual IM rail')
 await until(panel + '.querySelector(".mote-chooser__group-label")?.innerText === "群聊"', 'The Group shares the IM rail with a type label')
 const openOriginalThread = async () => {
   await selectThreadCategory({ root: panel, category: 'group', read, click, until })
   const row = panel + `.querySelector('[role="tabpanel"][aria-label="Club"]:not([hidden]) [data-mote-conversation-choice="visual-mote-group"]')`
   await until(row + '?.checkVisibility()', 'The original Club and its Mote Thread share one named row')
   if (threadReview) {
     assert.ok(await read(`(() => {
       const item = ${row};
       const face = item.querySelector('.mote-group-avatar').getBoundingClientRect();
       const text = item.querySelector('.focus-task-list__copy').getBoundingClientRect();
       return text.left - face.right >= 8;
     })()`), 'The original avatar and text have a readable gap')
     await capture('club-thread-directory-narrow-light')
   }
   await click('js:' + row)
   const thread = panel + '.querySelector(\'[data-mote-conversation-pane="visual-mote-group"]:not([hidden]) [data-mote-session-conversation]\')'
   await until(thread + '?.checkVisibility()', 'Opens the original member Thread without going through the public view')
   assert.deepEqual(await read('JSON.parse(' + thread + '.dataset.moteSessionConversation)'), { hostId: 'local', agentSessionId: 'mote-neighbor' })
   const threadLink = thread + '.querySelector(\'a[title="https://example.test/club-member-source"]\')'
   await until(threadLink, 'The original member Reader from Threads has its source link')
   const opened = await read('window.moteNativeGroupsCapture.openedLinks.length')
   await read(threadLink + '.scrollIntoView({block:"center"})')
   await click('js:' + threadLink)
   await until('window.moteNativeGroupsCapture.openedLinks.length === ' + (opened + 1), 'Threads uses the same Desktop opening port')
   assert.equal(await read('window.moteNativeGroupsCapture.openedLinks.at(-1)'), 'https://example.test/club-member-source')
   if (!threadReview) return
   await verifyPeerSpeaker(thread)
   await capture('group-native-thread-narrow-light')
   win.setContentSize(1180, 850); await theme(false)
   const grip = panel + '.querySelector(\'[aria-label="Resize Mote window"]\')'
   const point = await read(`(() => {const r=${grip}.getBoundingClientRect();return {x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2)}})()`)
   win.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point })
   win.webContents.sendInputEvent({ type: 'mouseMove', x: point.x + 365, y: point.y })
   win.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, x: point.x + 365, y: point.y })
   await until(thread + '?.checkVisibility() && !' + row + '?.checkVisibility()', 'The selected original Reader keeps the full content width')
   await capture('group-thread-reader-wide-dark')
 }
 if (threadReview) {
   await click(rail('协作体验研究'))
   await until(panel + '.querySelector("[data-group-message-id=initial] .conversation-avatar--human img")?.naturalWidth === 64', 'Actual Desktop avatar resolver displays the configured local profile')
   assert.equal(await read(panel + '.querySelector(".mote-group__message[data-own] .log-turn__who")?.textContent'), '我')
   await capture('group-configured-identity')
   await click('[aria-label="群消息"]')
   await win.webContents.insertText('切换会话时保留这份群草稿')
   await openMemberViews()
   await click(publicTab)
   press('Right')
   await verifyOriginalThread()
   await until(groupThread + '.innerText.includes("引用和原操作身份已经整理好")', 'The original record is visible immediately in the member panel')
   await verifyPeerSpeaker(groupThread)
   await capture('group-member-thread-wide-dark')
   win.setContentSize(720, 700); await theme(true)
   await capture('group-member-thread-narrow-light')
   press('Left')
   await until(panel + '.querySelector(\'[aria-label="群消息"]\')?.innerText.includes("切换会话时保留这份群草稿")', 'The original public draft returns after keyboard navigation')
   await capture('group-header-narrow-light')
   const timeline = panel + '.querySelector(".mote-group__timeline")'
   assert.ok(await read(`${timeline}.scrollHeight - ${timeline}.clientHeight > 48`), 'The public history can be read away from the tail')
   await read(`${timeline}.scrollTop = 0`)
   await until(panel + '.querySelector(".mote-group__latest")?.checkVisibility()', 'The public history records the earlier reading position')
   press('Right')
   await verifyOriginalThread()
   press('Left')
   await until(timeline + '?.scrollTop === 0 && ' + panel + '.querySelector(".mote-group__latest")?.checkVisibility()', 'Returning to the public view restores the earlier reading position')
   await click(named('群资料'))
   await click('js:' + panel + '.querySelector(".mote-group-settings__member button")')
   await verifyOriginalThread()
   await until('document.activeElement?.matches("[role=tab][aria-selected=true]") && document.activeElement.textContent === "研究搭档"', 'The roster returns focus to the selected member tab')
   await openMemberViews()
   await click(publicTab)
   win.setContentSize(1180, 850); await theme(false)
   const publicOnly = panel + '.querySelector("[data-group-message-id=public-only] .mote-group__progress")'
   await until(publicOnly + '?.getAttribute("aria-label").includes("设计搭档")', 'Private discussion appears even when this public message had no delivery')
   await win.webContents.debugger.attach('1.3')
   await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
   await openReceipt(publicOnly)
   await until(receipt + '.querySelector(".mote-group__exchanges")?.innerText.includes("已入收件箱")', 'Expanding discussion reads the receipt for the original public message')
   const motion = receipt + '.querySelector(".mote-group__exchanges [data-status=pending] i")'
   await until(motion + '?.getAnimations().length>0', 'A saved, pending private exchange has an in-flight cue')
   await read(`(() => { const animation=${motion}.getAnimations()[0]; animation.pause(); animation.currentTime=520 })()`)
   await capture('group-public-discussion-motion', panel, false)
   await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
   await until('getComputedStyle(' + motion + ').animationName==="none"', 'Reduced motion keeps the same exchange readable')
   await capture('group-public-discussion-receipt')
   await win.webContents.debugger.detach()
   await click(named('返回'))
   win.setContentSize(720, 700); await theme(true)
   await openOriginalThread()
   return
 }
 const railRows = panel + '.querySelectorAll(".mote-chooser__choice")'
 await until(`Array.from(${railRows}).filter(row => row.querySelector('time')).length >= 2`, 'One rail reads both Group and private recency')
 const railTimes = await read(`Array.from(${railRows}).slice(1).map(row => Date.parse(row.querySelector('time')?.dateTime) || 0)`)
 assert.deepEqual(railTimes, [...railTimes].sort((a, b) => b - a), 'After Main, group and direct rows share recency order')
const groupRow = rail('协作体验研究').slice(3)
 await until(groupRow + '?.checkVisibility()', 'The original Group row remains available before opening its menu')
 const menu = panel + '.querySelector(".tab-context-menu[role=menu]")'
 const { x, y } = await read(`(() => { const r=${groupRow}.getBoundingClientRect(); return { x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2) } })()`)
 win.webContents.sendInputEvent({ type: 'mouseDown', button: 'right', clickCount: 1, x, y })
 win.webContents.sendInputEvent({ type: 'mouseUp', button: 'right', clickCount: 1, x, y })
 await until(menu + '?.checkVisibility()', 'Native right click opens the Group row menu')
 assert.equal(await read(groupRow + '.getAttribute("aria-pressed")'), 'false', 'Opening the menu keeps the current conversation')
 await capture('group-row-context-menu')
 const menuItem = label => 'js:Array.from(' + menu + '.querySelectorAll("[role=menuitem]")).find(item=>item.textContent.trim()===' + JSON.stringify(label) + ')'
 await click(menuItem('复制群链接'))
 assert.equal(await read('window.moteNativeGroupsCapture.clipboard.at(-1)'), 'amux://mote-group/visual-mote-group')
 await until(`!${menu} && document.activeElement===${groupRow}`, 'Copy closes the menu and restores the Group name button')
 assert.equal(await read(groupRow + '.getAttribute("aria-pressed")'), 'false', 'Copying does not navigate')
 await click(rail('Show Mote avatars only'))
 const avatar = rail('协作体验研究 · 群成员').slice(3)
 await until(avatar + '?.checkVisibility()', 'The Group avatar remains available after changing rail density')
 await read(avatar + '.focus()')
 press('F10', ['shift'])
 await until(menu + '?.checkVisibility()', 'Keyboard menu opens in avatar mode')
 press('Escape')
 await until(`!${menu} && document.activeElement===${avatar}`, 'Escape closes only the menu and restores the Group avatar')
 press('F10', ['shift'])
 await until(menu + '?.checkVisibility()', 'Keyboard menu reopens')
 await click(menuItem('群资料'))
 await until(panel + '?.querySelector(".mote-group__members")?.checkVisibility()', 'Menu opens the original Group details in the retained panel')
 assert.equal(await read(panel + '.querySelector(".mote-group__header h2").textContent'), '协作体验研究')
 await click(rail('Show Mote avatars only'))
 await click(rail('协作体验研究'))
 await until(panel + '.querySelector(".mote-group__timeline")?.innerText.includes("第一次找到群聊")', 'Canonical timeline opens from the rail')
 const messageAction = (id, selector) => panel + '.querySelector(' + JSON.stringify('[data-group-message-id="' + id + '"] ' + selector) + ')'
 const humanLink = messageAction('initial', 'a[role="link"]')
 await read(humanLink + '.scrollIntoView({block:"center"})')
 await click('js:' + humanLink)
 const replyLink = messageAction('public-reply', 'a[role="link"]')
 await read(replyLink + '.scrollIntoView({block:"center"})')
 await read(replyLink + '.focus()')
 press('Return')
 await until('window.moteNativeGroupsCapture.openedLinks.length === 2', 'Two public links reach the original Desktop opening port')
 assert.deepEqual(await read('window.moteNativeGroupsCapture.openedLinks'), ['https://example.test/club-plan', 'https://example.test/club-result'])
 const copyMessage = messageAction('initial', 'button[aria-label="更多消息操作"]')
 await read(copyMessage + '.scrollIntoView({block:"center"})')
 await click('js:' + copyMessage)
 await click(`js:[...document.querySelectorAll('[role=menuitem]')].find(item=>item.textContent==='复制完整消息')`)
 await until('window.moteNativeGroupsCapture.copiedOriginal("initial")', 'Copy carries the exact original public body')
 assert.equal(await read(panel + '.querySelector(".mote-group__message[data-own] .log-turn__who").textContent'), '我')
 await until(panel + '.querySelector(".mote-group__identity .mote-group-avatar")?.dataset.faces === "1"', 'Saved Group avatar')
 await until(panel + '.querySelector(".mote-group__current-announcement")?.innerText.includes("比较新成员")', 'Current announcement in the header')
 assert.equal(await read('!!' + groupViews), false, 'Member Thread tabs stay out of the default Group header')
 assert.equal(await read(memberViewToggle + '.getAttribute("aria-expanded")'), 'false')
 const quietChrome = await read(`(() => {const root=${panel},announcement=root.querySelector('.mote-group__current-announcement'),style=getComputedStyle(announcement);return{background:style.backgroundColor,border:style.borderWidth}})()`)
 assert.deepEqual(quietChrome, { background: 'rgba(0, 0, 0, 0)', border: '0px' }, 'The announcement uses typography rather than a card or border')
 await verifyReadingChrome()
 await read(panel + '.querySelector(".mote-group__timeline").scrollTop=0')
 await capture('group-public-collapsed-wide-dark', panel, false)
 await openMemberViews()
 assert.equal(await read('getComputedStyle(' + groupViews + ').borderBottomWidth'), '0px')
 await capture('group-member-navigation-wide-dark', panel, false)
 const progress = receipt + '?.querySelector(".mote-group__receipt-columns")'
 await until(panel + '.querySelector("[data-group-message-id=public-reply] li")?.innerText.includes("群聊和私聊")', 'The shared renderer formats a structured reply')
 const progressDetails = panel + '.querySelector("[data-group-message-id=initial] .mote-group__progress")'
 await until(progressDetails + '?.getAttribute("aria-expanded")==="false"', 'Delivery detail stays collapsed by default')
 const pie = progressDetails + '.querySelector(".mote-group__receipt-pie")'
 assert.ok(await read('getComputedStyle(' + pie + ').backgroundImage.startsWith("conic-gradient")'), 'The native renderer paints the receipt pie')
 assert.deepEqual(await read(`(() => {const trigger=${progressDetails}, pie=${pie}, size=pie.getBoundingClientRect()
   const gap=trigger.parentElement.querySelector('.log-turn').getBoundingClientRect().left - trigger.getBoundingClientRect().right
   return { besideOwnBubble: gap >= 0 && gap <= 8,
     width: size.width, height: size.height, text: trigger.textContent }
 })()`), { besideOwnBubble: true, width: 13, height: 13, text: '' })
 await until(progressDetails + '?.getAttribute("aria-label").includes("研究搭档 → 设计搭档 已通知")', 'The trigger describes the latest discussion')
 await until(progressDetails + '?.getAttribute("aria-label").includes("1 位成员已回报")', 'The trigger describes the reported Mote')
 await until(progressDetails + '?.getAttribute("aria-label").includes("1 位成员等待接收")', 'The trigger describes the pending Mote')
 assert.ok(await read(panel + '.querySelector("[data-group-message-id=public-reply] .log-turn > [data-speech-heading]")?.checkVisibility()'))
 assert.equal(await read('getComputedStyle(' + panel + '.querySelector("[data-group-message-id=public-reply] .log-turn")).backgroundImage'), 'none')
 assert.equal(await read('getComputedStyle(' + panel + '.querySelector("[data-group-message-id=public-reply] .log-turn")).backgroundColor'), 'rgba(0, 0, 0, 0)')
 assert.equal(await read(panel + '.querySelector("[role=tab][title=\\"研究搭档的群内会话\\"]")?.textContent'), '研究搭档')
 const iconScale = await read(`(() => {const root=${panel},tab=root.querySelector('.mote-group__conversation-views [role=tab]');return{group:root.querySelector('.mote-group__conversation-header .mote-group-avatar').getBoundingClientRect().width,member:root.querySelector('.mote-group__conversation-views .mote-group__avatar').getBoundingClientRect().width,glyph:tab.querySelector('.semantic-icon').getBoundingClientRect().width,target:tab.getBoundingClientRect().height}})()`)
 assert.deepEqual(iconScale, { group: 30, member: 18, glyph: 13, target: 32 }, 'Group glyphs are quieter without reducing their actual targets')
 const sendState = await read(`(() => {const button=${panel}.querySelector('.mote-group__composer .composer-send'),style=getComputedStyle(button);return{disabled:button.disabled,backgroundImage:style.backgroundImage}})()`)
 assert.deepEqual(sendState, { disabled: true, backgroundImage: 'none' }, 'An empty draft uses the shared neutral disabled action')
 const composerGeometry = `(() => {const root=${panel},editor=root.querySelector('.mote-group__composer .composer-completion-editor').getBoundingClientRect(),send=root.querySelector('.mote-group__composer .composer-send').getBoundingClientRect();return{height:root.querySelector('.mote-group__composer').clientHeight,viewport:root.querySelector('.mote-group__timeline').clientHeight,row:send.top < editor.bottom && send.bottom > editor.top}})()`
 const restingComposer = await read(composerGeometry)
 assert.ok(restingComposer.row, 'The shared Composer keeps the editor and action on one resting row')
 assert.equal(await read('!!' + panel + '.querySelector(".mote-group__audience")'), false, 'The shared editor has no secondary audience picker')
 const toolMode = panel + '.querySelector(".mote-group__composer .composer-tools")'
 const toolToggle = panel + '.querySelector(".mote-group__composer .composer-tool--mode")'
 await click('js:' + toolToggle)
 await until(toolMode + '.dataset.mode === "current"', 'The original Composer tools expand on demand')
 await click('js:' + toolToggle)
 await until(toolMode + '.dataset.mode === "expanded" && ' + composerGeometry + '.height > ' + restingComposer.height, 'The common long-text editor grows')
 await click('js:' + toolToggle)
 await until(toolMode + '.dataset.mode === "collapsed"', 'The same action restores one-row writing')
 const railText = await read(panel + '.querySelector(".mote-chooser")?.innerText')
 assert.ok(railText.includes('状态待确认') && !railText.includes('Unconfirmed'), 'The retained Mote rail uses consistent Chinese status copy')
 assert.equal(await read('!!' + panel + '.querySelector(".mote-chooser__preview[title^=\\"最近确认消息 · \\"]")'), true, 'The retained Mote rail also localizes its unknown-state tooltip')
 assert.equal(await read(panel + '.querySelector(".mote-chooser__preview[title^=\\"最近确认消息 · \\"]")?.getAttribute("title")'), '最近确认消息 · 我会留在这里接住新的方向。实现与校验正在原成员讨论里推进；需要你选择的事项可以从团队入口查看。')
 const layout = `(() => { const root=${panel}, timeline=root.querySelector('.mote-group__timeline')
   const geometry = selector => root.querySelector(selector).getBoundingClientRect().toJSON()
   return { height: timeline.scrollHeight, offset: timeline.scrollTop, source: geometry('[data-group-message-id=initial]'),
     following: geometry('[data-group-message-id=public-reply]'), composer: geometry('.mote-group__composer') }
 })()`
 await read(progressDetails + '.scrollIntoView({block:"center"})')
 const closedLayout = await read(layout)
 await openReceipt(progressDetails)
 await until(receipt + '?.querySelector(".mote-group__exchanges")?.innerText.includes("研究搭档 → 设计搭档")', 'The receipt keeps both participants in the original discussion')
 assert.deepEqual(await read(layout), closedLayout, 'Opening a receipt preserves timeline, messages, and composer geometry')
 assert.equal(await read(panel + '.querySelector(".mote-group__timeline").contains(' + receipt + ')'), false)
 await until(progress + '?.querySelector("[data-status=reported]")?.innerText.includes("看过了")', 'Progress includes the exact original reply')
 assert.deepEqual(await read(`(() => {const columns=[...${progress}.querySelectorAll('.mote-group__receipt-column')]
   return { phases: columns.map(column => column.dataset.status), wide: columns.length > 1 && columns.every(column => column.offsetTop === columns[0].offsetTop) }
 })()`), { phases: ['reported', 'pending'], wide: true })
 await until(progress + '?.querySelector("[data-status=pending] button")?.textContent === "核对投递"', 'Ordinary waiting offers an original receipt check')
 assert.equal(await read(progress + '?.querySelector(".mote-group__progress-preview")?.textContent'), '看过了。公开讨论可以先集中在两个可验证的动作。')
 await read('(() => { const marker=' + progress + '.querySelector("[data-status=pending] i"); marker.style.animationName="none"; void marker.offsetWidth; marker.style.removeProperty("animation-name") })()')
 await until(progress + '?.querySelector("[data-status=pending]")?.querySelector("i").getAnimations().length > 0', 'Pending marker animates')
 await read('(() => { const animation=' + progress + '.querySelector("[data-status=pending] i").getAnimations()[0]; animation.pause(); animation.currentTime=600; window.groupReceiptPulse=animation })()')
 await capture('01-group-public-wide-dark', panel, false)
 await read('window.groupReceiptPulse.play(); delete window.groupReceiptPulse')
 await openReceipt(progressDetails)
 const receiptCalls = 'window.moteNativeGroupsCapture.calls'
 const beforeCheck = await read(receiptCalls + '.length')
 await click('js:' + progress + '.querySelector("[data-status=pending] button")', { settleBefore: false })
 const manualCalls = await read(receiptCalls + '.slice(' + beforeCheck + ')')
 assert.ok(manualCalls.some(call => call.method === 'space.mote.group.progress' && call.input?.groupId === 'visual-mote-group' &&
   call.input.messageIds.length === 1 && call.input.messageIds[0] === 'initial'), 'Checking waiting reads the original message')
 assert.ok(manualCalls.every(call => call.method !== 'space.mote.group.retry' && call.method !== 'space.mote.group.send'))
 await win.webContents.debugger.attach('1.3')
 await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
 await until('getComputedStyle(' + progress + '.querySelector("[data-status=pending] i")).animationName === "none"', 'Reduced motion preserves the pending status without its pulse')
 press('Escape')
 await until('!' + receipt + ' && document.activeElement === ' + progressDetails, 'Escape dismisses only the receipt and returns focus to its original message')
 assert.deepEqual(await read(layout), closedLayout, 'Closing a receipt preserves the original reading position')
 await click(rail('复制群链接'))
 await until(panel + '.querySelector("[aria-label=已复制群链接]")?.checkVisibility()', 'Group header confirms a copied link')
 const link = await read('window.moteNativeGroupsCapture.clipboard.at(-1)')
 assert.equal(link, 'amux://mote-group/visual-mote-group')
 const foreign = await read('window.moteNativeGroupsCapture.openGroupLink("amux://mote-group/foreign")')
 assert.equal(foreign.navigation.state, 'rejected')
 assert.equal(await read(panel + '.querySelector("[data-mote-group-id]").dataset.moteGroupId'), 'visual-mote-group')
 await read(panel + '.querySelector("[data-group-message-id=public-reply] .mote-group__markdown code")?.scrollIntoView({block:"center"})')
 await capture('group-structured-reply-wide-dark')
 const recovery = panel + '.querySelector("[data-group-message-id=saved-group-wait] .mote-group__progress")'
 await openReceipt(recovery)
 await until(receipt + '.querySelector("[data-status=continuation] button")?.textContent === "继续投递"', 'Original waiting delivery stays actionable')
 await until(receipt + '.querySelector("[data-status=accepted]")?.innerText.includes("读取待确认")', 'A delivered member remains unconfirmed for reading')
 const coloredReceipt = String.raw`(() => {
   const trigger=${recovery},overlay=${receipt}
   const pie=trigger.querySelector('.mote-group__receipt-pie')
   const swatches=[...overlay.querySelectorAll('.mote-group__receipt-column h4 i')].map(node=>getComputedStyle(node).backgroundColor)
   const props=getComputedStyle(pie), sectors=props.backgroundImage
   return { distinct: new Set(swatches).size, allMatch: swatches.every(swatch=>sectors.includes(swatch)),
     slices: [...pie.style.getPropertyValue('--receipt-fill').matchAll(/(\d+)% (\d+)%/g)].map(([,start,end])=>[Number(start),Number(end)]),
     leftOfBubble: pie.getBoundingClientRect().right < trigger.parentElement.querySelector('.log-turn').getBoundingClientRect().left }
 })()`
 const receiptGeometry = { distinct: 3, allMatch: true, slices: [[0,50],[50,75],[75,100]], leftOfBubble: true }
 assert.deepEqual(await read(coloredReceipt), receiptGeometry, 'Named columns match three proportional, distinct sectors')
 assert.ok(await read(`(() => {const overlay=${receipt}, delivered=overlay.querySelector('[data-status=accepted] .mote-group__progress-line'),
   waiting=overlay.querySelector('[data-status=continuation] .mote-group__progress-line'), middle=node=>{const r=node.getBoundingClientRect(); return r.top+r.height/2}
   return parseFloat(getComputedStyle(overlay).paddingTop) === 8 &&
     Math.abs(middle(delivered.querySelector('strong'))-middle(delivered.querySelector('small'))) < 1 &&
     Math.abs(middle(waiting.querySelector('strong'))-middle(waiting.querySelector('button'))) < 1
 })()`), 'Short status and retry fit on the member row with only outer padding')
 assert.equal(await read(receipt + '.querySelector("[data-size=small]").getBoundingClientRect().width'), 20)
 await capture('group-saved-wait-wide-dark')
 win.setContentSize(720, 700)
 await theme(true)
 await openReceipt(recovery)
 assert.deepEqual(await read(coloredReceipt), receiptGeometry, 'Reading alignment and colors carry over to the narrow light surface')
 await capture('group-saved-wait-narrow-light')
 win.setContentSize(1180, 850)
 await theme(false)
 await win.webContents.debugger.detach()
 await click(rail('群文件'))
 await until(panel + '.querySelector(".mote-group-files")?.innerText.includes("研究记录.md")', 'Reads the actual Group file owner')
 await click(named('研究记录.md'))
 await until(panel + '.querySelector(".mote-group-files article h1")?.textContent === "研究记录"', 'Original Topic Markdown is readable')
 await capture('group-bound-topic')
 press('Escape')
 await until(panel + '.querySelector(".mote-group-files__list")', 'Escape first returns to the original directory')
 press('Escape')
 await until('document.activeElement?.getAttribute("aria-label") === "群文件"', 'Closing Group files restores their exact invoker')
 await click(rail('协作体验研究 · 群成员'))
 await until(panel + '.querySelector(".mote-group__members")?.checkVisibility()', 'Group avatar opens membership')
 await capture('02-group-members-wide-dark')
 await click(named('公告与设置'))
 const replyOption = panel + '.querySelector(".mote-group-settings input[role=switch]")'
 await until(replyOption + '?.checkVisibility() && !' + replyOption + '.checked', 'Participation beyond mentions defaults to off')
 await click('js:' + replyOption)
 await until(replyOption + '.checked', 'The shared Club panel can edit contextual participation')
 await capture('group-reply-policy-wide-dark')
 await click(named('成员'))
 await click('js:' + panel + '.querySelector(".mote-group-settings__member button")')
 await verifyOriginalThread()
 const originalLink = groupThread + '.querySelector(\'a[title="https://example.test/club-member-source"]\')'
 await until(originalLink, 'The exact member Reader exposes its original link')
 await read(originalLink + '.scrollIntoView({block:"center"})')
 await click('js:' + originalLink)
 await until('window.moteNativeGroupsCapture.openedLinks.length === 3', 'The member Reader reaches the original Desktop opening port')
 assert.equal(await read('window.moteNativeGroupsCapture.openedLinks.at(-1)'), 'https://example.test/club-member-source')
 await capture('04-group-original-work-wide-dark')
 const reopened = await read('window.moteNativeGroupsCapture.openGroupLink(' + JSON.stringify(link) + ')')
 assert.equal(reopened.navigation.state, 'applied')
 assert.deepEqual(reopened.presentation.moteGroup, { groupId: 'visual-mote-group' })
 await click(rail('协作体验研究 · 群成员'))
 await click('js:' + panel + '.querySelector(".mote-group-settings__member button")')
 await verifyOriginalThread()
 await openMemberViews()
 await click(publicTab)
 await until(panel + '.querySelector("[data-group-message-id=public-reply]")?.checkVisibility()', 'Returns to the original public reply in the Group history')
 await click('[aria-label="群消息"]')
 await until('document.activeElement?.getAttribute("aria-label") === "群消息"')
 await win.webContents.insertText('@研究')
 const mention = '[aria-label="点名成员"] [role="option"]'
 await until('document.querySelector(' + JSON.stringify(mention) + ')?.textContent === "研究搭档"', 'Typed mention resolves the active Mote')
 await capture('group-mention-wide-dark')
 press('Escape')
 await until('!document.querySelector(' + JSON.stringify(mention) + ') && document.activeElement?.getAttribute("aria-label") === "群消息"', 'Escape dismisses only the suggestion layer')
 await win.webContents.insertText('搭档')
 await until('document.querySelector(' + JSON.stringify(mention) + ')?.textContent === "研究搭档"')
 press('Down')
 await until('document.activeElement?.getAttribute("role") === "option"')
 press('Return')
 await until(panel + '.querySelector("[data-tool-reference=mote]")?.textContent === "@研究搭档"', 'Selected mention is highlighted inside the draft')
 await until('document.activeElement?.getAttribute("aria-label") === "群消息"')
 press('Return', ['shift'])
 await until(panel + '.querySelector(".mote-group__composer .tiptap br")', 'Shift+Enter inserts a line')
 await win.webContents.insertText('请核对这条消息只发布一次。')
 await capture('group-addressed-composer')
 press('Return')
 await until(panel + '.innerText.includes("原发送结果待确认")', 'Exact original operation remains visible after a lost acknowledgement')
 await click('js:' + panel + '.querySelector(".mote-group__composer .ui-notice-diagnostics summary")')
 await until(panel + '.innerText.includes("首次确认响应中断")', 'Original diagnostic stays available')
 await click('js:' + panel + '.querySelector(".mote-group__composer .ui-notice-diagnostics summary")')
 await capture('05-group-unknown-send-wide-dark')
 await click(named('继续原发送'))
 await until(panel + '.querySelector(".mote-group__composer .tiptap").textContent === ""', 'Clears only after recovering the same receipt')
 const sends = await read('window.moteNativeGroupsCapture.calls.filter(call=>call.method==="space.mote.group.send")')
 assert.equal(sends.length, 2); assert.deepEqual(sends[0].input, sends[1].input)
 assert.equal(sends[0].input.recipientIds.length, 1)
 assert.equal(sends[0].input.receiptProjection, 'stored')
 win.setContentSize(720, 700); await theme(true)
 if (await read(memberViewToggle + '.getAttribute("aria-expanded")') === 'true') await click('js:' + memberViewToggle)
 await until('!' + groupViews, 'Narrow public reading returns to the quiet collapsed header')
 await verifyReadingChrome()
 const viewport = panel + '.querySelector(".mote-group__timeline")'
 const latest = panel + '.querySelector(".mote-group__latest [data-message-tool-control]")'
 await read(viewport + '.scrollTop=' + viewport + '.scrollHeight')
 await until('!' + latest, 'The physical bottom has no latest action')
 const atTail = await read(viewport + '.clientHeight')
 await read(viewport + '.scrollTop=0')
 await until(latest + '?.checkVisibility()', 'Leaving the tail exposes the common latest action')
 assert.equal(await read(viewport + '.clientHeight'), atTail, 'The latest action does not reserve a reading row')
 await capture('group-floating-latest-narrow-light', panel, false)
 const firstOffset = panel + '.querySelector("[data-group-message-id=initial]").getBoundingClientRect().top - ' + viewport + '.getBoundingClientRect().top'
 const beforeEarlier = await read(firstOffset)
 await click(named('更早的消息'))
 await until(panel + '.querySelector("[data-group-message-id=earlier]")', 'Earlier loads the original group history')
 assert.ok(Math.abs(await read(firstOffset) - beforeEarlier) <= 2, 'Earlier keeps the first visible message at its reading offset')
 const earlierInspections = await read('window.moteNativeGroupsCapture.calls.filter(call => call.method === "space.mote.group.inspect" && call.input.beforeSequence !== undefined)')
 assert.equal(earlierInspections.at(-1)?.input.beforeSequence, 2, 'Earlier requests the original group cursor')
 await click('js:' + latest)
 await until('!' + latest, 'Returning to the latest exact message dismisses the action')
 await read(panel + '.querySelector("[data-group-message-id=public-reply]").scrollIntoView({block:"start"})')
 await capture('group-structured-reply-narrow-light', panel, false)
 await read(panel + '.querySelector(".mote-group__timeline").scrollTop=' + panel + '.querySelector(".mote-group__timeline").scrollHeight')
 await capture('06-group-public-narrow-light')
 await click(rail('创建群聊'))
 await until(panel + '.querySelector(".mote-group__create")?.checkVisibility()', 'Actual create entry in IM rail')
 await type('.mote-group__field input', '第二个独立群')
 const firstMember = 'js:' + panel + '.querySelector(".mote-group__candidate input")'
 await until(panel + '.querySelector(".mote-group__candidate input")?.checkVisibility()', 'Confirmed eligible Mote can be selected')
 await click(firstMember)
 await capture('07-group-create-narrow-light')
 await click(named('创建群聊'))
 await until(panel + '.querySelector(".mote-group__header h2")?.textContent==="第二个独立群"', 'Fresh group opens with a separate identity')
 const creations = await read('window.moteNativeGroupsCapture.calls.filter(call=>call.method==="space.mote.group.create")')
 assert.equal(creations.length, 1)
 assert.equal(creations[0].input.members.length, 1)
 await click(named('返回'))
 await until(panel + '.innerText.includes("把协作体验补完整")', 'Returns to retained original Mote conversation')
 await openOriginalThread()
}
