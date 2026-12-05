const assert = require('node:assert/strict')

module.exports = async function captureCompactDiscussion({win,read,click,frame,until,settle,result,key}) {
  const menu = '[data-focus-project-preferences]'
  const agentMenu = '.focus-context-menu[data-state="open"]'
  const preview = '[data-prompt-preview="analyze"]'
  const editor = '.agent-task-review textarea'
  const analyze = '[data-mote-task-action-id="analyze"]'
  const settleReview = async () => {
    await read("Promise.all(document.querySelector('.agent-task-review').getAnimations({subtree:true}).filter(a=>a.effect.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{})))")
    await settle()
  }
  const previewLayout = () => read(`(()=>{
    const panel = document.querySelector('${preview}')
    if (!panel) return null
    const columns = panel.closest('.derive-panel__columns')
    const actions = columns.querySelector('.derive-panel__actions')
    const rect = e => { const r = e.getBoundingClientRect(); return { x:r.x, right:r.right, top:r.top, bottom:r.bottom, width:r.width } }
    return { actions:rect(actions), preview:rect(panel) }
  })()`)
  const bounds = selector => read(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return{width:r.width,x:r.x+r.width/2,y:r.y+r.height/2}})()`)
  const menuWidth = selector => read(`(()=>{const {left,width}=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return{left,width}})()`)
  const move = async selector => {
    const {x,y} = await bounds(selector)
    await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',x,y})
  }
  const deriveLook = selector => read(`(()=>{
    const menu = document.querySelector(${JSON.stringify(selector)})
    const heading = menu?.querySelector('.tab-context-menu__heading'), columns = menu?.querySelector('.derive-panel__columns')
    const row = columns?.querySelector('[data-derive-previewing] > .tab-context-menu__item')
    if (!heading || !row) return null
    const style = getComputedStyle(row), title = getComputedStyle(heading)
    return { width: menu.offsetWidth, columns: getComputedStyle(columns).gridTemplateColumns,
      heading: [title.paddingInlineStart, heading.getBoundingClientRect().height, title.fontSize, title.textTransform,
        getComputedStyle(heading, '::after').borderBlockStartWidth],
      row: [style.fontSize, style.lineHeight, style.columnGap, style.minHeight, style.borderRadius, style.backgroundColor, style.color] }
  })()`)
  const waitForMenu = selector => until(`${selector} has reached its resting appearance`,()=>read(`(()=>{
    const menu = document.querySelector(${JSON.stringify(selector)})
    if (!menu) return false
    for (let node=menu;node;node=node.parentElement) {
      if (getComputedStyle(node).opacity !== '1' || node.getAnimations().some(animation=>animation.playState==='running')) return false
    }
    return true
  })()`))
  const openAgentMenu = async selector => {
    const {x,y} = await bounds(selector)
    for (const type of ['mousePressed','mouseReleased']) await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type,button:'right',x,y,clickCount:1})
    await waitForMenu(`${agentMenu} .derive-panel__action-row`)
  }
  const closeAgentMenu = async () => { await key('Escape'); await until('original Agent menu closes',()=>read(`!document.querySelector(${JSON.stringify(agentMenu)})`)) }
  let openedAt
  const close = async () => {
    await key('Escape')
    await until('original menu or review closes',()=>read(`!document.querySelector('${menu}, .agent-task-review')`))
  }
  const open = async (collection=false) => {
    openedAt=Date.now()
    await click(`[aria-label="${collection?'Collection preferences · Research':'Project preferences · AgentMux'}"]`)
    await until('one original discussion owner',()=>read(`document.querySelectorAll('${menu} [data-mote-task-action]').length===1`))
    assert.equal(await read(`document.querySelectorAll('${menu} [data-mote-task-action-id]').length`),3)
  }
  const choice = async (selector,text) => {
    await read(`(()=>{const e=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.textContent.includes(${JSON.stringify(text)}));if(!e)throw Error('Exact original choice missing');e.setAttribute('data-compact-proof-choice','')})()`)
    result.scenarios.push({label:'Original recipient choice timing',text,elapsedSincePrefsOpen:Date.now()-openedAt})
    await click('[data-compact-proof-choice]')
  }
  const selected = '.focus-context[data-session-id="alpha-working"]'
  await click(selected)
  await until('original card becomes selected',()=>read(`document.querySelector('${selected}')?.classList.contains('is-selected')`))
  const selection = await read(`(()=>{const e=document.querySelector('${selected}'),other=[...document.querySelectorAll('.focus-context[data-session-id]')].find(n=>n!==e&&!n.classList.contains('is-selected'));return{selected:e.dataset.sessionId,neighbor:other?.dataset.sessionId}})()`)
  assert.ok(selection.neighbor)
  result.scenarios.push({label:'Actual selected card beside an unselected original card',...selection})
  const deriveSource = '[data-focus-presentation-session="alpha-working"] > .focus-derive-selection input'
  const splitIdentity = `${selected} .focus-context__position`
  const visibleIdentity = () => read(`getComputedStyle(document.querySelector('${splitIdentity}')).visibility`)
  await until('the original card has a rendered multi-region identity',()=>read(`Boolean(document.querySelector('${splitIdentity} .workbench-topology'))`))
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',x:1000,y:300})
  assert.equal(await visibleIdentity(),'visible')
  const titleStart = await read(`document.querySelector('${selected} .focus-context__identity strong').getBoundingClientRect().x`)
  await move(selected)
  await frame('dark-derive-selection-hover-1440.png','Focus checkbox is available on hover without changing the open card','selected',true)
  assert.equal(await visibleIdentity(),'hidden','The pointer checkbox replaces the whole workface identity')
  assert.equal(await read(`document.querySelector('${selected} .focus-context__identity strong').getBoundingClientRect().x`),titleStart)
  await click(deriveSource)
  await until('Derive selection remains separate from the open workface', () => read(`document.querySelector('${deriveSource}')?.checked && document.querySelector('${selected}')?.classList.contains('is-selected')`))
  const checkMotion = await read(`(()=>{
    const glyph=document.querySelector('${deriveSource} + span svg')
    const animation=glyph?.getAnimations().find(value=>value.transitionProperty==='clip-path')
    if(!animation)return null
    const duration=animation.effect.getTiming().duration
    animation.pause();animation.currentTime=duration/2
    return {duration,clip:getComputedStyle(glyph).clipPath}
  })()`)
  assert.ok(checkMotion?.duration > 0 && checkMotion.clip !== 'inset(0px)','The catalogue checkmark has a visible intermediate reveal')
  result.scenarios.push({ label:'Focus native checkbox checkmark reveal', ...checkMotion })
  await frame('dark-derive-selection-mid-1440.png','Halfway through the checkmark reveal on the original card','selected',true,{pausedMotion:true})
  await read(`document.querySelector('${deriveSource} + span svg').getAnimations().forEach(animation=>animation.finish())`)
  await frame('dark-derive-selection-1440.png','One checked Derive source among the original cards, with the original workface still open','selected')
  await read(`document.querySelector('${deriveSource}').focus({preventScroll:true})`)
  await key('Space')
  assert.equal(await read(`document.querySelector('${deriveSource}').checked`),false)
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]})
  await key('Space')
  assert.equal(await read(`document.querySelector('${deriveSource}').checked && document.querySelector('${deriveSource} + span svg').getAnimations().length===0`),true)
  await frame('dark-derive-selection-keyboard-1440.png','Keyboard Focus selection with immediate feedback in reduced-motion mode','selected',true)
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[]})
  await click('.focus-view-switch [data-surface-mode="list"]')
  await until('original selection remains on the compact list row',()=>read(`document.querySelector('${selected}').matches('.focus-context--list') && document.querySelector('${deriveSource}').checked`))
  assert.equal(await visibleIdentity(),'hidden','The selected compact row shows one mark in place of the workface identity')
  await frame('dark-derive-selection-list-1440.png','The same selected source in Focus compact list','selected')
  await click('.focus-view-switch [data-surface-mode="cards"]')
  await until('the original card layout returns',()=>read(`!document.querySelector('${selected}').matches('.focus-context--list')`))
  await open()
  assert.equal(await read(`document.querySelector('${menu} .agent-task-source-count').textContent.includes('1 Agent')`), true)
  await click(analyze)
  await until('one source opens the shared task page',()=>read("Boolean(document.querySelector('.agent-task-review [data-derive-target]'))"))
  await settleReview()
  await frame('dark-derive-destination-1440.png','One source and explicitly selectable original destinations','task-review')
  await close()
  const otherSource = `[data-focus-presentation-session="${selection.neighbor}"]`
  await move(`${otherSource} .focus-context`)
  await click(`${otherSource} .focus-derive-selection input`)
  await open()
  assert.equal(await read(`document.querySelector('${menu} .agent-task-source-count').textContent.includes('2 Agents')`), true)
  await frame('dark-derive-multiselect-1440.png','Two checked original cards feed the one group Derive menu','menu')
  await close()
  await click('[aria-label^="Clear Derive selection"]')
  await open()
  assert.equal(await read(`document.querySelectorAll('${menu} input,${menu} [data-focus-project-appearance],${menu} .focus-project-preferences__actions').length`),0,'Default actions are not a settings form')
  assert.equal(await read(`document.querySelector('${menu} [aria-label="Project appearance"]').getAttribute('aria-expanded')`),'false')
  await frame('dark-compact-default-1440.png','Compact original actions beside the actual selected card','menu')
  assert.equal(await read(`Boolean(document.querySelector('${menu} .derive-panel__preview'))`),false,'A pointer-opened Project menu starts without a preview')
  const projectIdle = await menuWidth(menu)
  assert.ok(await read(`document.querySelector('${menu}').textContent.includes('Derive')`), 'The group menu names Derive directly')
  assert.equal(await read(`document.querySelector('${analyze}').title`),'','Full prompt replaces the native tooltip')
  await move(analyze)
  await until('the complete original prompt appears beside the actions', () => previewLayout())
  const wideLayout = await previewLayout()
  assert.ok(wideLayout.preview.x >= wideLayout.actions.right, JSON.stringify(wideLayout))
  assert.deepEqual(await menuWidth(menu),projectIdle,'Opening the right pane keeps the Project menu in place')
  const actionPoint = await bounds(analyze)
  for (const x of [wideLayout.actions.right - 1, wideLayout.preview.x + 2]) {
    await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',x,y:actionPoint.y})
    assert.ok(await previewLayout(),'The pointer has a continuous path across the active row and preview')
  }
  await move(`${preview} .mote-task-prompt__body`)
  await until('one original action remains associated with the right pane', () => read(`(()=>{
    const actions = [...document.querySelectorAll('${menu} .mote-task-action__button')]
    const selected = actions.filter(el => getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)')
    return selected.length === 1 && selected[0].dataset.moteTaskActionId === 'analyze'
  })()`))
  await frame('dark-prompt-hover-1440.png','Pointer moves into the full prompt in the right column','menu',true)
  const projectDerive = await deriveLook(menu)
  const hoveredText = await read(`document.querySelector('${preview} .mote-task-prompt__body').textContent`)
  assert.ok(hoveredText.length > 45,'The right column contains the full production instruction')
  result.scenarios.push({ label:'Actual Derive columns and retained hover target', ...wideLayout })
  await move(`${menu} .tab-context-menu__heading`)
  await until('preview closes when the pointer leaves the rows and reading pane',()=>read(`!document.querySelector('${menu} .derive-panel__preview')`))
  await move(analyze)
  await until('pointer restores the selected instruction',()=>previewLayout())
  const textLine = await read(`(()=>{
    const range=document.createRange(), text=document.querySelector('${preview} .mote-task-prompt__body').firstChild
    range.setStart(text,0);range.setEnd(text,6)
    const r=range.getClientRects()[0];return {start:Math.round(r.x+1),end:Math.round(r.right-1),y:Math.round(r.y+r.height/2)}
  })()`)
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,x:textLine.start,y:textLine.y})
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',button:'left',buttons:1,x:textLine.end,y:textLine.y})
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,x:textLine.end,y:textLine.y})
  const selectedText = await read('String(getSelection())')
  assert.ok(selectedText && hoveredText.startsWith(selectedText),'Dragging selects part of the original instruction')
  assert.equal(await read(`Boolean(document.querySelector('${editor}'))`),false,'Selecting text leaves the preview in place')
  result.scenarios.push({ label:'Native dragging selects the original instruction without editing', selectedText })
  await frame('dark-prompt-selection-1440.png','Native text selection in the reading pane with a separate edit button','menu',true)
  await click(`${preview} button`)
  await until('original prompt opens the exact task editor',()=>read(`document.activeElement.matches('${editor}')`))
  assert.equal(await read(`document.querySelector('${editor}').value`),hoveredText)
  assert.ok(Object.values((await read('window.appearanceProof.discussionFacts()')).controls).every(value=>value===0),'Reading and editing produce no Runtime operations')
  await frame('dark-prompt-editor-enter-1440.png','Opening the shared task editor from a preview','task-review',true)
  await settleReview()
  await frame('dark-prompt-editor-1440.png','The explicit edit button opens a focused editor without sending','task-review',true)
  await close()
  await openAgentMenu(selected)
  assert.equal(await read(`Boolean(document.querySelector('${agentMenu} .derive-panel__preview'))`),false,'A pointer-opened Agent menu starts without a preview')
  const groups = await read(`Array.from(document.querySelectorAll('${agentMenu} .tab-context-menu__heading'), heading => ({
    label: heading.textContent, icon: heading.querySelector('svg').dataset.semanticIcon,
    close: Array.from(heading.parentElement.querySelectorAll('[role="menuitem"]')).at(-1)?.textContent?.trim() === 'Close workface…'
  }))`)
  assert.deepEqual(groups, [
    { label:'Derive', icon:'object.derived-actions', close:false },
    { label:'Session', icon:'object.session', close:false },
    { label:'Workface', icon:'object.workface', close:true },
  ])
  result.scenarios.push({label:'Focus Agent menu groups actions by their original target', groups})
  await frame('dark-derive-agent-idle-1440.png','Agent context menu at rest, with Derive details collapsed','agent-menu')
  const agentIdle = await menuWidth(agentMenu)
  const fork = `${agentMenu} [data-derive-availability]`
  const forkReason = 'This Provider does not support forking its current conversation.'
  assert.equal(await read(`document.querySelector('${agentMenu} [data-current-fork-action]') === null`),true)
  assert.equal(await read(`document.querySelector('${agentMenu} .derive-panel__actions').textContent.includes(${JSON.stringify(forkReason)})`),false)
  await move(fork)
  await until('the original unavailable reason is in the right pane',()=>read(`document.querySelector('${agentMenu} .derive-panel__preview')?.textContent.includes(${JSON.stringify(forkReason)})`))
  assert.deepEqual(await menuWidth(agentMenu),agentIdle,'Opening the right pane keeps the Agent menu in place')
  assert.ok(await read(`document.querySelector('${agentMenu} .derive-panel__preview').textContent.includes('Fork current conversation')`))
  await frame('dark-derive-fork-unavailable-1440.png','The reading pane identifies unsupported actions and explains why','agent-menu',true)
  await move(`${agentMenu} .tab-context-menu__heading`)
  await until('the Agent preview closes when the pointer leaves Derive',()=>read(`!document.querySelector('${agentMenu} .derive-panel__preview')`))
  await move(`${agentMenu} .derive-panel__action-row:first-child [data-derive-trigger]`)
  await until('the original enabled Agent action is previewed',()=>read(`Boolean(document.querySelector('${agentMenu} [data-derive-preview="take-over"]'))`))
  await until('the previewed row has reached its resting color',()=>read(`!document.querySelector('${agentMenu} [data-derive-previewing] > [data-derive-trigger]').getAnimations().length`))
  await frame('dark-derive-agent-1440.png','Agent menu uses the same title, action density and reading layout as its project','agent-menu',true)
  const agentDerive = await deriveLook(agentMenu)
  assert.deepEqual(agentDerive,projectDerive,'Both Focus menus use the same measured title, width, columns and active row')
  result.scenarios.push({label:'Matched Focus Agent and project Derive geometry',agentDerive,projectDerive})
  await read(`document.querySelector('${agentMenu} [data-derived-customize]').focus()`)
  const keyboardItems = []
  for (const label of ['Restart Session…', 'Stop Agent', 'Split Left']) {
    await key('ArrowDown')
    await until(`menu keyboard reaches ${label}`,()=>read(`(document.activeElement.getAttribute('aria-label') ?? document.activeElement.textContent).trim() === ${JSON.stringify(label)}`))
    keyboardItems.push(label)
  }
  result.scenarios.push({label:'Native keyboard crosses static group headings', keyboardItems})
  await closeAgentMenu()
  win.setContentSize(420,900);await read("window.appearanceProof.theme('light')");await settle()
  await click(selected)
  await until('narrow selected original card is reachable',()=>read(`(()=>{const e=document.querySelector('${selected}'),r=e.getBoundingClientRect();return e.classList.contains('is-selected')&&e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()`))
  await frame('light-selected-cards-420.png','Actual selected card remains distinct in the narrow original board','selected')
  await openAgentMenu(selected)
  await move(fork)
  await settle()
  assert.equal(await deriveLook(agentMenu),null,'Narrow hover keeps the original menu visible')
  const narrowIdle = await menuWidth(agentMenu)
  await click(fork)
  await until('narrow Agent menu shows the unavailable action preview',()=>deriveLook(agentMenu))
  const narrowAgent = await deriveLook(agentMenu)
  assert.equal(await read(`document.querySelector('${agentMenu} .derive-panel__preview').dataset.derivePresentation`),'compact')
  assert.ok(await read(`(()=>{const panel=document.querySelector('${agentMenu} .derive-panel__preview')
    return panel.offsetHeight < panel.querySelector('.derive-panel__reading').offsetHeight + 36})()`),
    'Short availability explanations use their own height')
  assert.ok(narrowAgent.width<=420-16,'Narrow Agent menu stays within the real window')
  await frame('light-derive-agent-420.png','Narrow Agent menu opens the reading pane in place','compact-reader',true)
  await key('Escape')
  await until('Escape returns to the original availability control',()=>read(`document.activeElement.matches('${fork}') && !document.querySelector('${agentMenu} .derive-panel__preview')`))
  assert.deepEqual(await menuWidth(agentMenu),narrowIdle)
  await closeAgentMenu()
  await open()
  await click('[aria-label="Project appearance"]')
  await until('personal preference editor explicitly expanded',()=>read(`Boolean(document.querySelector('${menu} [data-focus-project-appearance]'))`))
  const note = await read(`document.querySelector('${menu} [aria-label="Project note"]').value`)
  await click('[aria-label="Project appearance"]');await click('[aria-label="Project appearance"]')
  assert.equal(await read(`document.querySelector('${menu} [aria-label="Project note"]').value`),note,'Collapsing the original editor retains its draft')
  await frame('light-compact-expanded-420.png','Personal preferences appear only on explicit expansion','menu')
  await click('[aria-label="Project appearance"]')
  win.setContentSize(360,260);await settle()
  await read(`document.querySelector('${analyze}').scrollIntoView({block:'nearest'})`);await settle()
  await move(analyze)
  assert.equal(await previewLayout(),null,'Hover leaves the short action list in place')
  await read(`document.querySelector('${analyze}').focus({preventScroll:true})`)
  await key('ArrowRight')
  await until('short menu keeps the reading pane focused for scrolling',()=>read(`document.activeElement.matches('${preview} [data-derive-preview-focus]')`))
  await read(`document.querySelector('${preview}').scrollIntoView({block:'nearest'})`);await settle()
  const short = await read(`(()=>{const e=document.querySelector('${menu}'),r=e.getBoundingClientRect();return{top:r.top,bottom:r.bottom,scroll:e.scrollHeight,client:e.clientHeight}})()`)
  assert.ok(short.top>=8&&short.bottom<=252,'Original compact menu fits the short viewport')
  result.scenarios.push({label:'Short original menu geometry',...short})
  await frame('light-compact-short.png','Short viewport keeps the instruction and editing action reachable','compact-reader')
  win.setContentSize(420,300); await settle()
  await click(`${preview} button`)
  await until('short prompt editor is focused',()=>read(`document.activeElement.matches('${editor}')`))
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',x:415,y:2})
  await settleReview()
  await read(`document.querySelector('.agent-task-review').scrollBy(0, innerHeight)`);await settle()
  const shortReview = await read(`['.agent-task-review', '${editor}', '[data-task-confirm]'].map(selector=>{
    const element=document.querySelector(selector), rect=element.getBoundingClientRect()
    const xs=[rect.left+5,rect.left+rect.width/2,rect.right-5]
    const ys=[rect.top+4,rect.top+rect.height/2,rect.bottom-4]
    return { selector, left:rect.left, top:rect.top, bottom:rect.bottom, height:rect.height, width:rect.width,
      visible:xs.every(x=>ys.every(y=>element.contains(document.elementFromPoint(x,y)))) }
  })`)
  result.scenarios.push({label:'Short review bounds and hit testing',shortReview})
  assert.ok(shortReview.slice(1).every(item=>item.visible), 'The short editor and its confirmation button are both visible and reachable')
  await frame('light-short-edit-confirm.png','420 × 300 review keeps the editor and confirmation button visible after scrolling','task-review')
  await close();win.setContentSize(420,900);await read("window.appearanceProof.theme('dark')");await settle()
  await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1})
  await until('Electron exposes a coarse pointer',()=>read("matchMedia('(any-pointer: coarse)').matches"))
  const tap = async ({x,y}) => {
    await win.webContents.debugger.sendCommand('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]})
    await win.webContents.debugger.sendCommand('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
  }
  await read(`document.querySelector('${deriveSource}').scrollIntoView({block:'nearest'})`)
  await settle()
  const selectionTarget = await bounds(deriveSource)
  const touchCheckbox = await read(`(()=>{
    const input=document.querySelector('${deriveSource}'),label=input.parentElement,r=input.getBoundingClientRect()
    return {inputWidth:getComputedStyle(input).width,labelWidth:getComputedStyle(label).width,hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===input}
  })()`)
  result.scenarios.push({label:'Focus checkbox touch hit area', ...selectionTarget, ...touchCheckbox})
  assert.ok(selectionTarget.width>=44 && touchCheckbox.hit,'The native checkbox has a 44 px touch target: '+JSON.stringify({ ...selectionTarget, ...touchCheckbox }))
  await tap(selectionTarget)
  await until('touch selects the original card for Derive only',()=>read(`document.querySelector('${deriveSource}')?.checked && document.querySelector('${selected}')?.classList.contains('is-selected')`))
  assert.equal(await visibleIdentity(),'visible','Touch keeps the original multi-region identity in its own slot')
  await until('the checked glyph reaches its touch resting state',()=>read(`document.querySelector('${deriveSource} + span svg').getAnimations().length===0`))
  await frame('dark-derive-selection-touch-420.png','The touch checkbox leaves the source identity visible','selected',true)
  await tap(selectionTarget)
  await until('touch unchecks the original card',()=>read(`!document.querySelector('${deriveSource}')?.checked`))
  await open()
  const touchPreview = '[aria-label^="Preview · 分析问题原因"]'
  const touch = await bounds(touchPreview)
  assert.ok(touch.width >= 44, 'The touch preview has its own usable target')
  await tap(touch)
  await until('touch selects the original instruction without acting',()=>read(`document.activeElement.matches('${preview} [data-derive-preview-focus]')`))
  await until('only the touched preview row is highlighted',()=>read(`Array.from(document.querySelectorAll('${menu} .mote-task-action__button')).filter(button=>getComputedStyle(button).backgroundColor!=='rgba(0, 0, 0, 0)').map(button=>button.dataset.moteTaskActionId).join() === 'analyze'`))
  assert.ok(Object.values((await read('window.appearanceProof.discussionFacts()')).controls).every(value=>value===0),'Touch preview performs no Runtime operation')
  await frame('dark-prompt-touch-420.png','Explicit touch preview shows the original instruction without sending','compact-reader',true)
  await tap(await bounds(`${menu} .derive-panel__back`))
  await until('touch returns to the original action list',()=>read(`!document.querySelector('${preview}')`))
  await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled',{enabled:false})
  await click(analyze)
  await click('[data-derive-target="mote"]')
  await click('[aria-label^="Choose Mote:"]');await choice('.composer-menu [role="menuitem"]','Research Mote')
  await click('[data-task-confirm]')
  await until('honest preview unavailable receipt',()=>read(`Boolean(document.querySelector('.agent-task-review .mote-task-action__result'))`))
  await click('.mote-task-action__result summary')
  const task = await read(`(()=>{const e=document.querySelector('.agent-task-review .mote-task-action__result');return{prompt:e.querySelector('pre').textContent,status:e.querySelector('[role=status]').textContent}})()`)
  assert.equal(task.prompt,hoveredText,'The full preview is the exact body supplied by the original action');assert.ok(task.status.includes('preview'))
  assert.ok(!task.prompt.includes('Group reference data (JSON):')&&!task.prompt.includes('alpha-working'),'Task body contains intent rather than card facts')
  result.scenarios.push({label:'Reference-first task details with original unavailable reply',...task})
  await settleReview()
  await frame('dark-compact-task-details-420.png','Task details retain the consultation body without a card snapshot','task-review')
  await close();await open(true)
  assert.equal(await read(`document.querySelector('${menu} [aria-label="Project appearance"]')===null`),true,'Collection has no Project editor')
  await click(analyze)
  await click('[data-derive-target="new-agent"]')
  const projectChoice='[aria-label="Project for new Agent"]'
  assert.equal(await read(`document.querySelector(${JSON.stringify(projectChoice)}).dataset.value`),'','Collection does not infer an active Project')
  await click('[aria-label="Project for new Agent"]');await choice('[role="option"]','Design Systems')
  const target = JSON.parse(await read(`document.querySelector(${JSON.stringify(projectChoice)}).dataset.value`))
  assert.deepEqual(target.slice(0,2),['local','beta'])
  assert.ok(target[2].endsWith('/focus-composable/beta'), 'Collection keeps the exact project directory')
  await read("window.appearanceProof.theme('light')");await settle()
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]})
  await close();await open(true)
  await waitForMenu(menu)
  await click(`${menu} .derive-panel__action-row:first-child .derive-panel__touch-preview`)
  await until('first Collection preview visible',()=>read("Boolean(document.querySelector('[data-prompt-preview=organize]'))"))
  await key('ArrowLeft')
  await until('keyboard returns from the preview to its trigger',()=>read("document.activeElement.matches('.derive-panel__touch-preview')"))
  const focusedAction = () => read('document.activeElement?.dataset.moteTaskActionId')
  for (let tabs = 0; tabs < 12 && await focusedAction() !== 'analyze'; tabs++) await key('Tab')
  assert.equal(await focusedAction(), 'analyze', 'Native Tab reaches the exact original action')
  assert.equal(await previewLayout(),null,'Keyboard navigation leaves the narrow action list in place')
  await key('ArrowRight')
  await until('keyboard opens the exact narrow prompt',()=>read(`!!document.querySelector('${preview}')`))
  assert.equal(await read(`document.querySelector('${preview}').getAnimations().length`),0)
  const narrowLayout = await previewLayout()
  assert.ok(narrowLayout.preview.x >= 0 && narrowLayout.preview.right <= 420, 'The narrow preview fits the window')
  assert.ok(await read(`(()=>{const button=document.querySelector('${preview} button')
    const r=button.getBoundingClientRect()
    return button.contains(document.elementFromPoint(r.x+r.width/2,r.bottom-2))})()`),
    'The edit button fits below the original prompt without scrolling the reader')
  await frame('light-prompt-reduced-420.png','The same menu keeps the whole prompt accessible at narrow width with reduced motion','compact-reader',true)
  assert.equal(await read(`document.activeElement.matches('${preview} [data-derive-preview-focus]')`), true, 'Native ArrowRight reaches the readable prompt')
  await key('Tab')
  assert.equal(await read(`document.activeElement.matches('${preview} button')`), true, 'Native Tab reaches the separate edit button')
  await key('Enter')
  await until('Project prompt editor opens without a Launcher',()=>read(`document.activeElement.matches('${editor}')`))
  result.scenarios.push({ label: 'Native keyboard opens and edits the reduced-motion prompt', input: ['Tab to action', 'ArrowRight to prompt', 'Tab to edit', 'Enter'] })
  const edited = '从旁分析这个组\n\n优先梳理链接关系的验收证据。'
  await read(`document.querySelector('${editor}').select()`)
  await win.webContents.debugger.sendCommand('Input.insertText',{text:edited});await settle()
  assert.equal(await read(`document.querySelector('${editor}').value`),edited)
  await close()
  await until('leaving the editor returns to its original group trigger',()=>read(`document.activeElement.matches('[aria-label="Collection preferences · Research"]')`))
  await open(true)
  await click(analyze)
  await until('a saved edit reopens rather than sending the default prompt',()=>read(`Boolean(document.querySelector('${editor}'))`))
  assert.equal(await read(`document.querySelector('${editor}').value`),edited)
  assert.ok(Object.values((await read('window.appearanceProof.discussionFacts()')).controls).every(value=>value===0),'Typing still performs no Runtime operation')
  win.setContentSize(1440,900);await settle();await click('[data-task-confirm]')
  await until('exact original Launcher owns the reference note',()=>read(`window.appearanceProof.discussionFacts().launchers.some(e=>e.workspaceId==='beta'&&e.note.includes('read-via="focus read --ref -"'))`))
  const facts=await read('window.appearanceProof.discussionFacts()'),prepared=facts.launchers.filter(e=>e.workspaceId==='beta'&&e.note.includes('read-via="focus read --ref -"'))
  assert.equal(prepared.length,1);assert.equal(prepared[0].prompt,edited,'The exact edited prompt reaches the original Launcher')
  assert.ok(!prepared[0].prompt.includes('Group reference data (JSON):')&&!prepared[0].prompt.includes('organization-second-task'))
  assert.ok(prepared[0].note.includes('local/organization-second-task'),'Original separate note retains exact displayed references')
  assert.equal(await read(`document.querySelectorAll('${menu}').length`),0,'Leaving Focus closes the original menu')
  const launcherRegion = `[data-workbench-region-id=${JSON.stringify(prepared[0].regionId)}] .launch-surface`
  const exactLauncher = `${launcherRegion} [aria-label="Agent prompt"]`
  await until('actual original Launcher composer in the prepared Region', () => read(`Boolean(document.querySelector(${JSON.stringify(exactLauncher)}))`))
  const displayedDestination = await read(`(()=>{
    const header=document.querySelector(${JSON.stringify(launcherRegion + ' .launcher-environment')})
    return { hostId:header.querySelector('[data-host-id]').dataset.hostId, directory:header.querySelector('.launcher-environment__path').title }
  })()`)
  assert.deepEqual(displayedDestination, { hostId: target[0], directory: target[2] })
  const screenshotSource='[aria-label="Choose screenshot source"][aria-expanded=true]'
  if(await read(`Boolean(document.querySelector(${JSON.stringify(screenshotSource)}))`))await key('Escape')
  await frame('light-reference-launcher-1440.png','Exact Project Launcher displays the edited task and awaits explicit Launch','launcher')
  await click('button.surface-navigation__focus')
  await until('original Focus returns with no replayed project menu', () => read(`window.appearanceProof.facts().mainSurface==='agents'&&!document.querySelector('${menu}')`))
  await open(true)
  await click(analyze)
  await until('review offers the original Launcher', () => read("document.querySelector('[data-task-confirm]')?.textContent === 'Open original Launcher'"))
  await click('[data-task-confirm]')
  await until('same prepared Launcher reopens', () => read(`window.appearanceProof.facts().mainSurface==='workbench'&&Boolean(document.querySelector(${JSON.stringify(exactLauncher)}))`))
  const reopened = await read('window.appearanceProof.discussionFacts()')
  assert.deepEqual(reopened.launchers, facts.launchers, 'Reopening retains the same Launcher, original task and reference without creating another')
  const preservation=await read('window.appearanceProof.preservation()')
  assert.equal(reopened.originalTabsPreserved,true);assert.equal(reopened.originalDraft,facts.originalDraft);assert.ok(facts.originalDraft.includes('Original unsent draft'))
  assert.equal(preservation.sameQueues,true);assert.equal(preservation.sameRuns,true)
  assert.ok(Object.values(reopened.controls).every(value=>value===0),'Preparing and reopening perform no Agent lifecycle or input action')
  result.scenarios.push({label:'Original Launcher and work preserved with no replay',prepared,facts,reopened,displayedDestination,preservation})
}
