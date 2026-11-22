const assert = require('node:assert/strict')

module.exports = async function captureCompactDiscussion({win,read,click,frame,until,settle,result,key}) {
  const menu = '[data-focus-project-preferences]'
  const preview = '[data-prompt-preview="analyze"]'
  const editor = '[data-prompt-editor="analyze"] textarea'
  const analyze = '[data-mote-task-action-id="analyze"]'
  const previewLayout = () => read(`(()=>{
    const panel = document.querySelector('${preview}')
    if (!panel) return null
    const row = panel.parentElement, sheet = panel.firstElementChild
    const rect = e => { const r = e.getBoundingClientRect(); return { top:r.top,bottom:r.bottom,height:r.height,width:r.width } }
    return { panel:rect(panel), row:rect(row), sheet:rect(sheet), next:rect(row.nextElementSibling.firstElementChild),
      activeTransitions:panel.getAnimations().length, styles:[panel,row,sheet].map(e=>[getComputedStyle(e).blockSize,getComputedStyle(e).contain]) }
  })()`)
  const bounds = selector => read(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return{width:r.width,x:r.x+r.width/2,y:r.y+r.height/2}})()`)
  const move = async selector => {
    const {x,y} = await bounds(selector)
    await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',x,y})
  }
  const holdPromptMotion = () => read(`(async()=>{
    const panel = document.querySelector('${menu}')
    const reveal = document.getElementById(document.querySelector('${analyze}').getAttribute('aria-controls'))
    const transitions = [...panel.getAnimations(), ...reveal.getAnimations()].filter(item => item instanceof CSSTransition)
    for (const item of transitions) { item.pause(); item.currentTime = item.effect.getTiming().duration * .32 }
    await new Promise(requestAnimationFrame)
    window.focusPromptFixtureMotion = transitions
    return { width: panel.getBoundingClientRect().width, height: reveal.getBoundingClientRect().height,
      opacity: Number(getComputedStyle(reveal).opacity), properties: transitions.map(item => item.transitionProperty).sort() }
  })()`)
  const resumePromptMotion = () => read('window.focusPromptFixtureMotion.forEach(animation => animation.play())')
  let openedAt
  const close = async () => { await key('Escape'); await until('original menu closes',()=>read(`!document.querySelector('${menu}')`)) }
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
  await open()
  assert.equal(await read(`document.querySelectorAll('${menu} input,${menu} [data-focus-project-appearance],${menu} .focus-project-preferences__actions').length`),0,'Default actions are not a settings form')
  assert.equal(await read(`document.querySelector('${menu} [aria-label="Project appearance"]').getAttribute('aria-expanded')`),'false')
  await frame('dark-compact-default-1440.png','Compact original actions beside the actual selected card','menu')
  const compactWidth = (await bounds(menu)).width
  assert.ok(compactWidth < 230, 'Collapsed menu follows its actual item labels')
  assert.equal(await read(`document.querySelector('${analyze}').title`),'','Full prompt replaces the native tooltip')
  await move(analyze)
  await until('full prompt expands in the same menu', () => read(`Boolean(document.querySelector('${menu} ${preview}'))`))
  const capturePromptMotion = async (phase, file) => {
    const motion = await holdPromptMotion()
    assert.deepEqual(motion.properties, ['height', 'opacity', 'width'], 'Actual width and reveal transitions for ' + phase)
    assert.ok(motion.width > compactWidth && motion.width < 410, 'Actual intermediate width for ' + phase)
    assert.ok(motion.height > 0 && motion.opacity > 0 && motion.opacity < 1, 'Actual intermediate reveal for ' + phase)
    result.scenarios.push({ label: 'Actual prompt ' + phase + ' motion', ...motion })
    await frame(file, 'Actual painted prompt ' + phase + ' within the original menu', 'menu', true, { pausedMotion: true })
    await resumePromptMotion()
  }
  await capturePromptMotion('opening', 'dark-prompt-opening-1440.png')
  await until('wide preview width settles',async()=> (await bounds(menu)).width >= 400)
  await until('reveal motion settles', async()=>{const layout=await previewLayout();return layout&&!layout.activeTransitions})
  const wideLayout = await previewLayout()
  assert.ok(wideLayout.next.top - wideLayout.sheet.bottom < 10, 'The next action directly follows the preview: ' + JSON.stringify(wideLayout))
  await move(`${preview} .mote-task-prompt__body`)
  await frame('dark-prompt-hover-1440.png','The pointer moves from the action into the complete prompt','menu',true)
  const hoveredText = await read(`document.querySelector('${preview} .mote-task-prompt__body').textContent`)
  assert.ok(hoveredText.length > 45,'The same menu contains the full production prompt rather than the short action description')
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1437, y: 450 })
  await until('the pointer leaves the original prompt', () => read(`!document.querySelector('${preview}')`))
  await capturePromptMotion('closing', 'dark-prompt-closing-1440.png')
  await until('the menu reaches its original collapsed width', async () => (await bounds(menu)).width === compactWidth)
  await move(analyze)
  await until('the original prompt reopens for editing', async () => {
    const layout = await previewLayout()
    return layout && !layout.activeTransitions
  })
  await move(`${preview} .mote-task-prompt__body`)
  await click(`${preview} button`)
  await until('original prompt opens the exact task editor',()=>read(`document.activeElement.matches('${editor}')`))
  assert.equal(await read(`document.querySelector('${editor}').value`),hoveredText)
  assert.ok(Object.values((await read('window.appearanceProof.discussionFacts()')).controls).every(value=>value===0),'Reading and editing produce no Runtime operations')
  await frame('dark-prompt-editor-1440.png','Clicking the prompt enters a focused editor without sending','menu',true)
  await close();win.setContentSize(420,900);await read("window.appearanceProof.theme('light')");await settle()
  await click(selected)
  await until('narrow selected original card is reachable',()=>read(`(()=>{const e=document.querySelector('${selected}'),r=e.getBoundingClientRect();return e.classList.contains('is-selected')&&e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()`))
  await frame('light-selected-cards-420.png','Actual selected card remains distinct in the narrow original board','selected')
  await open()
  await click('[aria-label="Project appearance"]')
  await until('personal preference editor explicitly expanded',()=>read(`Boolean(document.querySelector('${menu} [data-focus-project-appearance]'))`))
  const note = await read(`document.querySelector('${menu} [aria-label="Project note"]').value`)
  await click('[aria-label="Project appearance"]');await click('[aria-label="Project appearance"]')
  assert.equal(await read(`document.querySelector('${menu} [aria-label="Project note"]').value`),note,'Collapsing the original editor retains its draft')
  await frame('light-compact-expanded-420.png','Personal preferences appear only on explicit expansion','menu')
  await click('[aria-label="Project appearance"]')
  win.setContentSize(360,260);await settle()
  await read(`document.querySelector('${menu} [data-mote-task-action-id=learn]').scrollIntoView({block:'nearest'})`);await settle()
  const short = await read(`(()=>{const e=document.querySelector('${menu}'),r=e.getBoundingClientRect();return{top:r.top,bottom:r.bottom,scroll:e.scrollHeight,client:e.clientHeight}})()`)
  assert.ok(short.top>=8&&short.bottom<=252,'Original compact menu fits the short viewport')
  result.scenarios.push({label:'Short original menu geometry',...short})
  await frame('light-compact-short.png','Short viewport retains ordinary actions and their natural scrollport','menu')
  await close();win.setContentSize(420,900);await read("window.appearanceProof.theme('dark')");await settle();await open()
  await click('[aria-label^="Choose recipient:"]');await choice('.composer-menu [role="menuitem"]','Research Mote')
  await click('[data-mote-task-action-id="analyze"]')
  await until('honest preview unavailable receipt',()=>read(`Boolean(document.querySelector('${menu} .mote-task-action__result'))`))
  await click('.mote-task-action__result summary')
  const task = await read(`(()=>{const e=document.querySelector('${menu} .mote-task-action__result');return{prompt:e.querySelector('pre').textContent,status:e.querySelector('[role=status]').textContent}})()`)
  assert.equal(task.prompt,hoveredText,'The full preview is the exact body supplied by the original action');assert.ok(task.status.includes('preview'))
  assert.ok(!task.prompt.includes('Group reference data (JSON):')&&!task.prompt.includes('alpha-working'),'Task body contains intent rather than card facts')
  result.scenarios.push({label:'Reference-first task details with original unavailable reply',...task})
  await frame('dark-compact-task-details-420.png','Task details retain the consultation body without a card snapshot','menu')
  await close();await open(true);await click('[aria-label^="Choose recipient:"]');await choice('.composer-menu [role="menuitem"]','新 Agent')
  assert.equal(await read(`document.querySelector('${menu} [aria-label="Project appearance"]')===null`),true,'Collection has no Project editor')
  const projectChoice='[aria-label="Project for new Agent"]'
  assert.equal(await read(`document.querySelector(${JSON.stringify(projectChoice)}).dataset.value`),'','Collection does not infer an active Project')
  await click('[aria-label="Project for new Agent"]');await choice('[role="option"]','Design Systems')
  const target = JSON.parse(await read(`document.querySelector(${JSON.stringify(projectChoice)}).dataset.value`))
  assert.deepEqual(target.slice(0,2),['local','beta'])
  assert.ok(target[2].endsWith('/focus-composable/beta'), 'Collection keeps the exact project directory')
  await read("window.appearanceProof.theme('light')");await settle()
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]})
  const focusedAction = () => read('document.activeElement?.dataset.moteTaskActionId')
  for (let tabs = 0; tabs < 12 && await focusedAction() !== 'analyze'; tabs++) await key('Tab')
  assert.equal(await focusedAction(), 'analyze', 'Native Tab reaches the exact original action')
  await until('keyboard opens the exact narrow prompt',()=>read(`!!document.querySelector('${preview}')`))
  assert.equal(await read(`document.querySelector('${preview}').getAnimations().length`),0)
  const narrowLayout = await previewLayout()
  assert.ok(narrowLayout.next.top - narrowLayout.sheet.bottom < 10, 'The narrow prompt does not reserve extra height: ' + JSON.stringify(narrowLayout))
  await frame('light-prompt-reduced-420.png','The same menu keeps the whole prompt accessible at narrow width with reduced motion','menu',true)
  await key('Tab')
  assert.equal(await read(`document.activeElement.matches('${preview} button')`), true, 'Native Tab reaches the revealed prompt')
  await key('Enter')
  await until('Project prompt editor opens without a Launcher',()=>read(`document.activeElement.matches('${editor}')`))
  result.scenarios.push({ label: 'Native keyboard opens and edits the reduced-motion prompt', input: ['Tab to action', 'Tab to prompt', 'Enter to edit'] })
  const edited = '从旁分析这个组\n\n优先梳理链接关系的验收证据。'
  await read(`document.querySelector('${editor}').select()`)
  await win.webContents.debugger.sendCommand('Input.insertText',{text:edited});await settle()
  assert.equal(await read(`document.querySelector('${editor}').value`),edited)
  await read(`(()=>{const button=[...document.querySelectorAll('[data-prompt-editor] button')].find(e=>e.textContent==='Back');button.dataset.backToPrompt=''})()`)
  await click('[data-back-to-prompt]')
  await until('leaving the editor returns to its original action',()=>read(`document.activeElement.matches('${analyze}')`))
  await click(analyze)
  await until('a saved edit reopens rather than sending the default prompt',()=>read(`document.activeElement.matches('${editor}')`))
  assert.equal(await read(`document.querySelector('${editor}').value`),edited)
  await read(`(()=>{const button=[...document.querySelectorAll('[data-prompt-editor] button')].find(e=>e.textContent==='Prepare task');button.dataset.prepareEditedTask=''})()`)
  assert.ok(Object.values((await read('window.appearanceProof.discussionFacts()')).controls).every(value=>value===0),'Typing still performs no Runtime operation')
  win.setContentSize(1440,900);await settle();await click('[data-prepare-edited-task]')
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
  await until('same prepared Launcher reopens', () => read(`window.appearanceProof.facts().mainSurface==='workbench'&&Boolean(document.querySelector(${JSON.stringify(exactLauncher)}))`))
  const reopened = await read('window.appearanceProof.discussionFacts()')
  assert.deepEqual(reopened.launchers, facts.launchers, 'Reopening retains the same Launcher, original task and reference without creating another')
  const preservation=await read('window.appearanceProof.preservation()')
  assert.equal(reopened.originalTabsPreserved,true);assert.equal(reopened.originalDraft,facts.originalDraft);assert.ok(facts.originalDraft.includes('Original unsent draft'))
  assert.equal(preservation.sameQueues,true);assert.equal(preservation.sameRuns,true)
  assert.ok(Object.values(reopened.controls).every(value=>value===0),'Preparing and reopening perform no Agent lifecycle or input action')
  result.scenarios.push({label:'Original Launcher and work preserved with no replay',prepared,facts,reopened,displayedDestination,preservation})
}
