const assert = require('node:assert/strict')

module.exports = async ({ win, result, panel, read, until, click, press, capture, settle, theme }) => {
 const frame = () => read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
 const activate = async selector => {
  const point = await read(`(()=>{const node=${selector};if(!node)return null;node.scrollIntoView({block:'nearest',inline:'nearest'});const r=node.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,hit=document.elementFromPoint(x,y);return{visible:node.checkVisibility(),hit:hit===node||node.contains(hit),x,y}})()`)
  assert.ok(point?.visible && point.hit, 'Native activation hits the exact visible target')
  const before = await read('window.__connectionsTrustedEvents.length')
  win.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, x: Math.round(point.x), y: Math.round(point.y) })
  win.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, x: Math.round(point.x), y: Math.round(point.y) })
  await frame()
  const events = await read(`window.__connectionsTrustedEvents.slice(${before})`)
  assert.ok(events.some(event => event.type === 'click' && event.trusted), 'Native activation creates a trusted click')
  result.interactions.push({ kind: 'native-renderer-click', selector, point, events })
 }
 result.stage = 'reading-column'
 win.setContentSize(1440, 900)
 await settle()
 const metrics = await read(`(()=>{const root=${panel},feed=root.querySelector('.activity-feed[data-mote-conversation="true"]'),thread=feed?.querySelector('.mote-conversation > .conversation-native-thread');if(!feed||!thread)return null;const f=feed.getBoundingClientRect(),t=thread.getBoundingClientRect();return{feedWidth:f.width,threadWidth:t.width,centerDelta:Math.abs((f.left+f.width/2)-(t.left+t.width/2))}})()`)
 assert.ok(metrics && metrics.threadWidth > 0, 'The actual Mote reading column is visible')
 assert.ok(metrics.threadWidth <= Math.min(920, metrics.feedWidth) + 1 && metrics.centerDelta < 2, 'Mote reading column stays bounded and centered')
 const navigation = await read(`(()=>{const root=${panel}.querySelector('.mote-workface__navigation'),team=root?.querySelector('.mote-cooperation'),trigger=root?.querySelector('.mote-cooperation__team'),pages=root?.querySelector('.surface-mode-switch');if(!root||!team||!trigger||!pages)return null;const style=node=>getComputedStyle(node);return{teamBackground:style(team).backgroundColor,teamBorder:style(team).borderBottomWidth,triggerBorder:style(trigger).borderTopColor,pagesBackground:style(pages).backgroundColor}})()`)
 assert.ok(navigation, 'The actual quiet Mote navigation is visible')
 assert.equal(navigation.teamBackground, 'rgba(0, 0, 0, 0)', 'Cooperation chrome does not become a competing card')
 assert.equal(navigation.teamBorder, '0px', 'Cooperation chrome has no extra divider')
 assert.equal(navigation.triggerBorder, 'rgba(0, 0, 0, 0)', 'The team action stays quiet until interaction')
 assert.equal(navigation.pagesBackground, 'rgba(0, 0, 0, 0)', 'Page selection stays subordinate to the messages')
 await capture('01-discussion-wide-dark')

 result.stage = 'process-expanded'
 const relatedSummary = panel + '.querySelector(".mote-conversation__related > summary")'
 const workSummary = panel + '.querySelector(".mote-conversation__related .mote-work-event__summary")'
 assert.ok(await read('!!' + relatedSummary), 'A real related-work summary is available')
 await click('js:' + relatedSummary)
 await until('!!' + workSummary, 'The original work summary is mounted')
 await click('js:' + workSummary)
 await until(workSummary + '.getAttribute("aria-expanded") === "true"', 'The original work expands in place')
 await capture('02-process-expanded-wide-dark')
 await click('js:' + workSummary)
 await click('js:' + relatedSummary)

 result.stage = 'narrow-resize'
 await read('window.moteDiscussionCapture.longNames()')
 win.setContentSize(760, 720)
 win.webContents.sendInputEvent({ type: 'mouseMove', x: 740, y: 24 })
 await settle()
 await capture('03-discussion-long-name-narrow-dark')
 await theme(true)
 await capture('04-discussion-long-name-narrow-light')

 result.stage = 'completion-wide'
 win.setContentSize(1440, 900)
 win.webContents.sendInputEvent({ type: 'mouseMove', x: 1420, y: 24 })
 await frame()
 const originalDraft = await read('window.moteDiscussionCapture.facts().drafts["mote-primary"]')
 assert.equal(typeof originalDraft, 'string', 'The original Main draft is retained before completion')
 const editor = `Array.from(${panel}.querySelectorAll('.tiptap')).find(node=>node.checkVisibility())`
 win.focus(); win.webContents.focus()
 await until('document.hasFocus()', 'The actual capture window has focus')
 await click('js:' + editor)
 win.webContents.selectAll()
 win.webContents.sendInputEvent({ type: 'keyDown', keyCode: '@' })
 win.webContents.sendInputEvent({ type: 'char', keyCode: '@' })
 win.webContents.sendInputEvent({ type: 'keyUp', keyCode: '@' })
 const agentGroup = 'document.querySelector(".composer-completion-popover .composer__suggestion-group[aria-label=\\"Agents\\"]")'
 const agentOptions = 'Array.from(document.querySelectorAll(".composer-completion-popover .composer__suggestion-group[aria-label=\\"Agents\\"] [role=\\"option\\"]"))'
 await until(agentGroup + '?.checkVisibility()', 'Actual Agent completion opens')
 const completion = await read(`(()=>{const group=${agentGroup},options=${agentOptions};if(!group||!options.length)return null;const rows=options.map(node=>{const r=node.getBoundingClientRect();return{left:r.left,right:r.right,top:r.top,bottom:r.bottom,height:r.height,text:node.innerText}});const files=document.querySelector('.composer-completion-popover .composer__suggestion-group[aria-label="Files / Folders"]');return{layout:group.dataset.completionLayout,columns:getComputedStyle(group).gridTemplateColumns,rows,fileLayout:files?.dataset.completionLayout}})()`)
 assert.ok(completion && completion.rows.length >= 2, 'Actual Agent completion has multiple nonempty choices')
 assert.equal(completion.layout, 'list', 'Actual Agent group keeps its list semantics')
 assert.equal(completion.columns.trim().split(/\s+/).length, 1, 'Agent choices use one readable column')
 assert.ok(completion.rows.every((row, index) => row.height >= 44 && row.left === completion.rows[0].left && row.right === completion.rows[0].right && (!index || row.top >= completion.rows[index - 1].bottom)), 'Every Agent identity keeps a full row')
 assert.notEqual(completion.fileLayout, 'list', 'File candidates retain their original layout')
 await capture('05-agent-completion-wide-light')
 press('Down')
 await until('document.activeElement?.getAttribute("role") === "option"', 'Native ArrowDown reaches an actual Agent option')
 await capture('06-agent-completion-keyboard-wide-light')
 press('Return')
 await until('!document.querySelector(".composer-completion-popover")', 'Enter dismisses only the completion popover')
 await until('document.activeElement===' + editor, 'Completion preserves Composer focus')
 assert.deepEqual((await read('window.moteDiscussionCapture.facts()')).writes, [], 'Completion never sends a message')
 win.webContents.selectAll()
 await win.webContents.insertText(originalDraft)
 await until('window.moteDiscussionCapture.facts().drafts["mote-primary"]===' + JSON.stringify(originalDraft), 'The exact original Main draft is restored')

 result.stage = 'space-reading'
 await activate(panel + '.querySelector("[aria-label=\\"Open Mote in Space\\"]")')
 const space = 'document.querySelector("[data-mote-space]")'
 await until(space + '?.querySelector(".mote-space-frame__header")?.checkVisibility()', 'The original Mote Space navigation is visible')
 const close = `(()=>{const p=${panel};return p&&[...p.querySelectorAll('button')].find(n=>n.checkVisibility()&&(/close/i.test(n.getAttribute('aria-label')||'')||/close/i.test(n.title||'')))})()`
 if (await read('!!' + close)) await activate(close)
 await until('!document.querySelector("[data-pmo-teams-topic-floating]:popover-open")', 'The floating shell closes over the retained Space')
 await frame()
 const spaceMetrics = await read(`(()=>{const root=${space},feed=root.querySelector('.activity-feed[data-mote-conversation="true"]'),thread=feed?.querySelector('.mote-conversation > .conversation-native-thread');if(!feed||!thread)return null;const f=feed.getBoundingClientRect(),t=thread.getBoundingClientRect();return{feedWidth:f.width,threadWidth:t.width,centerDelta:Math.abs((f.left+f.width/2)-(t.left+t.width/2))}})()`)
 assert.ok(spaceMetrics && spaceMetrics.feedWidth > 920, 'The complete Space exercises a genuinely wide reading surface')
 assert.ok(spaceMetrics.threadWidth <= 921 && spaceMetrics.centerDelta < 2, 'Mote reading column stays bounded and centered')
 await capture('07-space-reading-wide-light', space, false)
}
