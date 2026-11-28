const { fixturePath: _hygiene_fixturePath } = require("../../lib/fixture-values.mjs")
const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path')
const [html, profile, evidence, phase, suite = 'full'] = process.argv.slice(2)
app.setPath('userData', path.join(profile, 'user-data')); app.setPath('sessionData', path.join(profile, 'session-data'))
let win
const report = { schema: 'agentmux.launcher-renderer-scenes.v1', passed: false, phase, pid: process.pid, profile, frames: [], scenarios: [], userRunTouched: false }
const evaluate = source => win.webContents.executeJavaScript(source)
const region = 'document.querySelector(\'[data-workbench-region-id="launchpad-input"]\')'
const element = selector => `${region}.querySelector(${JSON.stringify(selector)})`
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
async function wait(expression) { const end = Date.now()+11000; while(Date.now()<end) { if(await evaluate(expression)) return; await delay(40) } assert.fail('Actual Renderer fact absent: '+expression) }
async function paint() { await evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))'); await delay(90) }
async function viewport(width,height) { await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false}); await paint() }
async function click(expression) {
  await evaluate(`(()=>{const e=${expression};if(!e)throw Error('Actual control absent: '+${JSON.stringify(expression)}+'; visible buttons: '+[...document.querySelectorAll('button')].map(b=>b.getAttribute('aria-label')??b.textContent).join('|'));e.scrollIntoView({block:'nearest'})})()`); await paint()
  const point=await evaluate(`(()=>{const e=${expression};if(!e)throw Error('Actual control absent');const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`)
  for(const type of ['mousePressed','mouseReleased'])await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});await paint()
}
async function escape() { for(const type of ['keyDown','keyUp'])await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await paint() }
async function type(expression,text) { await click(expression);await win.webContents.debugger.sendCommand('Input.insertText',{text});await paint() }
async function frame(name) {
  await evaluate(`Promise.all(document.getAnimations().filter(a=>a.effect?.getComputedTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{})))`);await paint()
  const file=name+'.png';await fs.writeFile(path.join(evidence,file),(await win.webContents.capturePage()).toPNG());report.frames.push({name,file,geometry:name.startsWith('settings')?null:await evaluate('launchpad.geometry()')})
}
async function assertGeometry() {
  const facts=await evaluate('launchpad.geometry()');assert.ok(facts.controls.length>8,'The actual Region has populated interactive controls')
  assert.ok(facts.region.width>260);assert.equal(facts.clientWidth,facts.scrollWidth,'Launcher has no horizontal overflow in the real Region')
  for(const control of facts.controls.filter(c=>c.box.width>0)) {
    assert.ok(control.box.x>=facts.region.x-1&&control.box.right<=facts.region.right+1,'Every visible control fits its own Region: '+control.label)
  }
  return facts
}
async function chooseLongOptions(){
 await click(element('[aria-label="Launch options"]'));await wait('getComputedStyle(document.querySelector(".launch-refine__panel")).visibility==="visible"')
 await evaluate(`for(const select of [...document.querySelectorAll('.launch-refine__panel select')].slice(0,2)){const choices=[...select.options].filter(o=>o.value).sort((a,b)=>b.text.length-a.text.length);select.value=choices[0].value;select.dispatchEvent(new Event('change',{bubbles:true}))}`);await escape()
 await wait(`Boolean(${element('.launch-refine__summary')})`);assert.equal(await evaluate(`${element('.launch-refine__summary')}.children.length`),2)
}
async function expandAgentIfCollapsed() {
  if (await evaluate(`Boolean(${element('[aria-label="Expand Agents"]')})`)) await click(element('[aria-label="Expand Agents"]'))
}
async function verifyFooterOrder(width, heights) {
  const footer = element('.launch-surface__footer')
  const surface = element('.launch-surface')
  const editor = element('.launcher-composer [role="textbox"]')
  const controls = ['.launcher-mote__create', 'button.launcher-mote__target', '.launcher-resume-trigger', '.launcher-launch-button']
  await viewport(width, 740)
  const chromeHeight = await evaluate(`innerHeight - ${surface}.getBoundingClientRect().height`)
  const original = await evaluate('launchpad.facts()')
  await evaluate(`window.originalLaunchEditor = ${editor}`)
  const measurements = []
  for (const height of heights) {
    await viewport(width, chromeHeight + height)
    await wait(`${surface}.style.getPropertyValue('--launcher-region-height') === '${height}px'`)
    await evaluate(`${surface}.scrollTop = 0`)
    const facts = await evaluate(`(() => {
      const buttons = ${JSON.stringify(controls)}.map(selector => ${footer}.querySelector(selector))
      const execution = ${element('.launcher-environment__execution')}
      const close = ${element('.workbench-region__close')}
      return { width: ${surface}.getBoundingClientRect().width, density: ${surface}.dataset.density,
        short: ${surface}.dataset.short === 'true', available: buttons.every(button => button && !button.disabled),
        currentEditor: window.originalLaunchEditor === ${editor},
        execution: execution?.getBoundingClientRect().toJSON(), close: close?.getBoundingClientRect().toJSON(),
        rectangles: buttons.map(button => button?.getBoundingClientRect().toJSON()),
        footer: ${footer}.getBoundingClientRect().toJSON() }
    })()`)
    assert.equal(facts.available, true, 'Original Launcher actions all remain available')
    assert.equal(facts.density, height < 520 ? 'compact' : 'normal')
    assert.equal(facts.short, height < 240)
    assert.equal(facts.currentEditor, true)
    assert.ok(facts.close && facts.execution, 'The split uses the original Region close and execution controls')
    assert.ok(facts.execution.right <= facts.close.left || facts.execution.top >= facts.close.bottom,
      'The Region close control leaves the Launcher execution controls readable')
    await evaluate(`${element(controls[0])}.focus({preventScroll:true})`)
    assert.ok(await evaluate(`document.activeElement === ${element(controls[0])}`))
    for (let index = 1; index < facts.rectangles.length; index++) {
      const before = facts.rectangles[index - 1], current = facts.rectangles[index]
      const sharesRow = current.top < before.bottom && before.top < current.bottom
      assert.ok(sharesRow ? current.left >= before.right - 1 : current.top >= before.bottom - 1,
        `Launcher action order must follow Mote, Resume, Launch at ${facts.width}×${height}`)
      for (const type of ['keyDown', 'keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
      assert.ok(await evaluate(`document.activeElement === ${element(controls[index])}`), `Tab reaches ${controls[index]}`)
    }
    const launch = facts.rectangles.at(-1)
    assert.ok(Math.abs(launch.right - facts.footer.right) < 1, 'Launch anchors the right edge')
    await paint()
    assert.ok(await evaluate(`(() => {
      const launch = ${element(controls.at(-1))}, box = launch.getBoundingClientRect()
      return launch.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
    })()`), 'Tab scrolls Launch into the visible Region')
    const current = await evaluate('launchpad.facts()')
    for (const key of ['sourceDraft', 'selectedExecutor', 'moteTopicId', 'drafts', 'warmRun', 'neighborRun']) assert.deepEqual(current[key], original[key])
    assert.equal(current.calls.stops.length, original.calls.stops.length)
    await frame(`launcher-order-${Math.round(facts.width)}-${height}`)
    measurements.push({ height, ...facts })
  }
  report.scenarios.push({ name: 'Launcher action order through density changes', passed: true, measurements })
}
async function capture() {
  await viewport(1180,850);await wait(`Boolean(${element('.launch-terminal__body .xterm')})`);await wait('launchpad.terminalFacts()?.lines.some(line=>line.includes("$"))===true');await wait(`!${element('.terminal-view__xterm--hydrating')}`);await assertGeometry()
  const before=await evaluate('launchpad.facts()');assert.ok(before.warmRun);assert.equal(before.warmRun,before.originalWarmRun)
  await frame('wide-dark-default');await evaluate('launchpad.settings()');await wait('Boolean(document.querySelector(".settings-page"))');await frame('settings-dark-reference');await evaluate('launchpad.scene()');await paint()
  await expandAgentIfCollapsed()
  await click(element('[aria-label="Launch options"]'));await wait('Boolean(document.querySelector(".launch-refine__panel"))');await wait('getComputedStyle(document.querySelector(".launch-refine__panel")).visibility==="visible"')
  assert.equal(await evaluate('Boolean(document.querySelector("[data-overlay-host] .launch-refine__panel"))'),true,'Actual Options belongs to the window overlay host')
  await frame('options-dark');await evaluate(`for(const select of [...document.querySelectorAll('.launch-refine__panel select')].slice(0,2)){const choices=[...select.options].filter(o=>o.value).sort((a,b)=>b.text.length-a.text.length);select.value=choices[0].value;select.dispatchEvent(new Event('change',{bubbles:true}))}`);await escape();await wait('!document.querySelector(".launch-refine__panel")')
  await click(element('[aria-label="Expand Note"]'));await evaluate('launchpad.editNote('+JSON.stringify('## Launch review\nKeep the complete note across layout changes and process restart.')+')');await paint()
  await click(element('[aria-label="Expand Browser"]'));await type(element('[aria-label="Browser address or search"]'),'local agent runtime')
  await frame('wide-dark-note')
  await click(element('[aria-label="Collapse Terminal"]'));await wait(`!${element('.launch-terminal__body')}`)
  const collapsed=await evaluate('launchpad.facts()');assert.equal(collapsed.warmRun,before.warmRun);assert.equal(collapsed.calls.stops.length,0)
  await click(element('[aria-label="Expand Terminal"]'));await wait(`Boolean(${element('.launch-terminal__body .xterm')})`)
  assert.equal((await evaluate('launchpad.facts()')).warmRun,before.warmRun,'The original healthy warm Run is retained')
  await viewport(901,850);await evaluate('launchpad.scene({split:true,long:true})');await paint();await chooseLongOptions();await assertGeometry();await frame('split-long-dark')
  const split=await evaluate('launchpad.facts()');assert.equal(Object.keys(split.tab.regions).length,2);assert.notEqual(split.warmRun,split.neighborRun)
  await evaluate('launchpad.scene({split:true,long:true,theme:"light"})');await paint();await chooseLongOptions();await assertGeometry();await frame('split-long-light')
  await viewport(1180,850);await evaluate('launchpad.scene({split:true,long:true,theme:"dark",ratio:0.272})');await paint();await chooseLongOptions();const small=await assertGeometry();assert.ok(small.region.width<=340)
  await click(element('[aria-label="Close Browser"]'));await click(element('[aria-label="Restore Browser"]'));await click(element('.launcher-resume-trigger'));await wait('Boolean(document.querySelector(".launcher-resume"))');await escape()
  await evaluate(`${element('.primary-button')}.focus()`);await frame('small-320-region-selected-options');report.scenarios.push({name:'Actual small Region controls',passed:true,geometry:small})
  await viewport(720,420);await evaluate('launchpad.scene({split:false,theme:"dark"})');await paint();await assertGeometry()
  const cta=element('.primary-button');await evaluate(`${cta}.scrollIntoView({block:'nearest'})`);await paint()
  const reachable=await evaluate(`(()=>{const e=${cta},r=e.getBoundingClientRect();return{top:r.top,bottom:r.bottom,disabled:e.disabled}})()`)
  assert.ok(reachable.top>=0&&reachable.bottom<=420);assert.equal(reachable.disabled,false);await frame('short-height-launch')
  await click(element('.launcher-resume-trigger'));await wait('Boolean(document.querySelector(".launcher-resume"))')
  assert.ok(await evaluate('document.querySelector(".launcher-resume").innerText.includes("Runtime architecture")'))
  await frame('resume-project-short');await viewport(580,660)
  await click(`[...document.querySelectorAll('.launcher-resume__scope button')].find(e=>e.textContent.includes('All projects'))`)
  assert.equal(await evaluate('document.querySelectorAll(".launcher-resume__row").length'),2);await frame('resume-global-narrow');await escape()
  await viewport(1180,850);await evaluate('launchpad.scene({split:true,theme:"dark"})');await paint()
  const prepare=`[...${region}.querySelectorAll('button')].find(e=>e.textContent.includes('Create with'))`
  await click(prepare);await wait('launchpad.facts().floating?.open===true');await wait('Boolean(document.querySelector("[data-pmo-teams-topic-floating] .launch-surface"))')
  const prepared=await evaluate('launchpad.facts()');assert.equal(prepared.activeWorkspaceId,await evaluate('launchpad.workspaceId'));assert.ok(prepared.calls.launches.some(args=>args[0].prompt.includes('Project: AgentMux')&&args[0].prompt.includes(before.sourceDraft)))
  assert.equal(prepared.sourceDraft,before.sourceDraft);assert.equal(prepared.calls.submissions.length,0);assert.equal(prepared.calls.launches.length,1)
  await frame('mote-explicit-creation')
  await click('document.querySelector('+JSON.stringify('[data-pmo-teams-topic-floating] [aria-label="Close Mote"]')+')');await escape()
  await click(element('[aria-label="Go to Browser address or search"]'));await wait('launchpad.facts().calls.browsers.length>0');assert.equal((await evaluate('launchpad.facts()')).calls.browsers.at(-1)[1],'local agent runtime')
  await evaluate('launchpad.scene({split:true})');await paint();const completeNote=await evaluate('launchpad.facts().drafts.note')
  await click(`[...${region}.querySelectorAll('button')].find(e=>e.textContent.includes('Save & open note'))`);await wait('launchpad.facts().drafts.note===""');const written=await evaluate('launchpad.facts().calls.files.at(-1)');assert.equal(written[1].content,completeNote);assert.equal(written[1].expectedRevision,null)
  await evaluate('launchpad.scene({split:true})');await paint();await evaluate('launchpad.editNote('+JSON.stringify(completeNote)+')');await paint()
  report.scenarios.push({name:'Actual Browser navigation and complete Note file save',passed:true,browserQuery:'local agent runtime',written})
  // Write the actual section and input controls, then a separate Electron process re-reads the same private profile.
  await evaluate('launchpad.scene({split:true})');await paint()
  await click(element('[aria-label="Close Terminal"]'));await wait(`Boolean(${element('[aria-label="Restore Terminal"]')})`)
  await evaluate('launchpad.flush()');const facts=await evaluate('launchpad.facts()');assert.deepEqual(JSON.parse(facts.workbenchStorageBytes).state.restoredWorkbench.tabs['launchpad-tab'],facts.tab);assert.equal(facts.sections.terminal,'hidden');assert.equal(facts.drafts.browser,'local agent runtime');assert.ok(facts.drafts.note.includes('complete note'))
  assert.equal(facts.calls.stops.length,0);report.expectedDurable={sections:facts.sections,drafts:facts.drafts,tab:facts.tab,layout:facts.layout,sourceDraft:facts.sourceDraft,activeWorkspaceId:facts.activeWorkspaceId};report.scenarios.push({name:'Actual utility controls preserve healthy shell and original drafts',passed:true,before,after:facts,collapsed,prepared,reachable})
  await fs.writeFile(path.join(evidence,'expected-durable.json'),JSON.stringify(report.expectedDurable,null,2));await fs.writeFile(path.join(profile,'boot.json'),JSON.stringify(await evaluate('launchpad.bootFacts()')))
}
async function captureContinuity() {
  await viewport(1180,850);await evaluate('launchpad.scene({split:true})')
  await wait(`Boolean(${region}?.querySelector('.launcher-composer [role="textbox"]'))`)
  await paint();await assertGeometry()
  const original=await evaluate('launchpad.facts()');assert.ok(original.warmRun);assert.equal(original.warmRun,original.originalWarmRun)
  await evaluate('launchpad.motes()');await paint();await click(element('[aria-label^="Choose Mote:"]'))
  await wait('Boolean(document.querySelector("[role=menuitem]"))')
  await click(`[...document.querySelectorAll('[role="menuitem"]')].find(e=>e.textContent.includes('Design & implementation'))`)
  await click(`${region}.querySelectorAll('.agent-pick[data-executor-id]')[1]`)
  await type(element('[aria-label="Agent prompt"]'),' The original source remains editable after reopening.')
  await verifyFooterOrder(1489, [521, 520, 519, 239])
  await verifyFooterOrder(861, [519])
  await viewport(1180, 850)
  await click(element('[aria-label="Close Terminal"]'));await paint()
  await evaluate('launchpad.flush()');const facts=await evaluate('launchpad.facts()')
  assert.equal(facts.moteTopicId,'launcher:design');assert.ok(facts.selectedExecutor);assert.equal(facts.warmRun,original.warmRun);assert.equal(facts.calls.stops.length,0)
  assert.match(facts.sourceDraft,/original source remains editable/)
  assert.equal(facts.sections.terminal,'hidden')
  await frame('original-launcher-before-restart')
  report.expectedDurable={sections:facts.sections,drafts:facts.drafts,tab:facts.tab,layout:facts.layout,sourceDraft:facts.sourceDraft,agentDrafts:facts.agentDrafts,activeWorkspaceId:facts.activeWorkspaceId,moteTopicId:facts.moteTopicId,selectedExecutor:facts.selectedExecutor,originalWarmRun:facts.originalWarmRun,originalWarmSession:facts.originalWarmSession,neighborRun:facts.neighborRun}
  report.scenarios.push({name:'Presentation selection and unsent content keep the original workface and healthy Run',passed:true,before:original,after:facts})
  await fs.writeFile(path.join(evidence,'expected-durable.json'),JSON.stringify(report.expectedDurable,null,2));await fs.writeFile(path.join(profile,'boot.json'),JSON.stringify(await evaluate('launchpad.bootFacts()')))
}
async function captureCreation() {
  await viewport(1180,850); await wait(`Boolean(${element('.launch-terminal__body .xterm')})`); await assertGeometry()
  assert.equal(await evaluate(`Boolean(${element('[aria-label="Browser address or search"]')})`),false)
  assert.ok(await evaluate(`Boolean(${element('[aria-label="Expand Browser"]')}) && Boolean(${element('[aria-label="Expand Note"]')})`))
  const original = await evaluate('launchpad.facts()'); await frame('default-executors-dark')
  await expandAgentIfCollapsed()
  await evaluate('launchpad.motes()'); await paint(); await click(element('[aria-label^="Choose Mote:"]'))
  await wait('Boolean(document.querySelector("[role=menuitem]"))'); await frame('mote-chooser-wide')
  await click(`[...document.querySelectorAll('[role="menuitem"]')].find(e=>e.textContent.includes('Design & implementation'))`)
  await viewport(720,660); await evaluate('launchpad.scene({split:true,long:true,theme:"light"})'); await paint(); await assertGeometry(); await frame('selected-mote-narrow-light')
  const before = await evaluate('launchpad.facts()')
  await click(`[...${region}.querySelectorAll('button')].find(e=>e.textContent==='Create with')`)
  await wait('launchpad.facts().calls.launches.length===1'); await wait('launchpad.facts().floating?.open===true')
  const launched = await evaluate('launchpad.facts()'); const input=launched.calls.launches[0][0]
  assert.ok(input.prompt.includes(before.sourceDraft)&&input.prompt.includes('Project: AgentMux')&&input.prompt.includes('Host: local'))
  assert.equal(launched.sourceDraft,before.sourceDraft); assert.equal(launched.activeWorkspaceId,original.activeWorkspaceId)
  for(const [key,text] of Object.entries(before.agentDrafts))assert.equal(launched.agentDrafts[key],text,'Delegation preserves original unsent draft '+key)
  await viewport(1180,850);await paint();await frame('creation-submitted-mote')
  await click('document.querySelector('+JSON.stringify('[data-pmo-teams-topic-floating] [aria-label="Close Mote"]')+')');await escape()
  await evaluate('launchpad.scene({split:true,theme:"dark"})');await paint()
  await click(element('[aria-label="Expand Browser"]'));await type(element('[aria-label="Browser address or search"]'),'local agent runtime')
  await click(element('[aria-label="Close Note"]'));await click(element('[aria-label="Close Terminal"]'));await paint()
  await evaluate('launchpad.flush()');const facts=await evaluate('launchpad.facts()');assert.equal(facts.sections.browser,'expanded');assert.equal(facts.sections.note,'hidden');assert.equal(facts.sections.terminal,'hidden');assert.equal(facts.calls.stops.length,0)
  await frame('explicit-preferences-dark')
  report.expectedDurable={sections:facts.sections,drafts:facts.drafts,tab:facts.tab,layout:facts.layout,sourceDraft:facts.sourceDraft,agentDrafts:facts.agentDrafts,activeWorkspaceId:facts.activeWorkspaceId}
  report.scenarios.push({name:'Creation request uses exact chosen Mote and preserves both drafts',passed:true,before,launched,input,healthyWarmRun:original.warmRun,stops:facts.calls.stops})
  await fs.writeFile(path.join(evidence,'expected-durable.json'),JSON.stringify(report.expectedDurable,null,2));await fs.writeFile(path.join(profile,'boot.json'),JSON.stringify(await evaluate('launchpad.bootFacts()')))
}
async function capturePolish() {
  await viewport(1180, 820)
  await wait(`Boolean(${element('.launch-terminal__body .xterm')})`)
  await wait('launchpad.terminalFacts()?.lines.some(line=>line.includes("$"))===true')
  const original = await evaluate('launchpad.facts()')
  assert.equal(await evaluate(`${element('.launch-surface')}.dataset.agentSection`), 'expanded')
  const expectedExecutors = await evaluate('Object.keys(launchpad.bootFacts().config.executors)')
  const defaultExecutors = await evaluate(`[...${element('.agent-picks')}.querySelectorAll('button[data-executor-id]')].map(button=>button.dataset.executorId)`)
  assert.ok(expectedExecutors.length > 1, 'Fresh preview has a real Executor array')
  assert.deepEqual(defaultExecutors, expectedExecutors, 'Fresh Launcher shows every activated Executor before any disclosure click')
  assert.equal(await evaluate(`Boolean(${element('.launcher-composer')})`), true)
  assert.equal(await evaluate(`Boolean(${element('[aria-label="Browser address or search"]')})`), false)
  assert.equal(await evaluate(`Boolean(${element('.launcher-note-composer')})`), false)
  assert.equal(await evaluate(`Boolean(${element('[aria-label="Launch options"]')})`), true)
  assert.equal(await evaluate(`${element('.launcher-environment__path')}.textContent`), '~/projects/agentmux')
  await assertGeometry(); await frame('polish-default-executors-dark')
  await viewport(780, 710); await evaluate('launchpad.scene({split:true,long:true,theme:"light"})'); await paint()
  assert.deepEqual(await evaluate(`[...${element('.agent-picks')}.querySelectorAll('button[data-executor-id]')].map(button=>button.dataset.executorId)`), expectedExecutors)
  await assertGeometry(); await frame('polish-default-executors-narrow-light')
  await viewport(1180, 760); await evaluate('launchpad.scene({split:true,ratio:0.272})'); await paint()
  await assertGeometry(); await frame('polish-default-executors-small-dark')
  await viewport(1180, 820); await evaluate('launchpad.scene()'); await paint()

  const beforePopup = await evaluate(`${element('.launch-terminal')}.getBoundingClientRect().y`)
  await click(element('[aria-label="Runtime environment"]'))
  await wait('Boolean(document.querySelector(".launcher-environment__panel"))')
  await wait('getComputedStyle(document.querySelector(".launcher-environment__panel")).visibility==="visible"')
  assert.equal(await evaluate(`${element('.launch-terminal')}.getBoundingClientRect().y`), beforePopup, 'Environment disclosure does not push the work surface')
  assert.ok(await evaluate('document.querySelector(".launcher-environment__panel").textContent.includes("~/projects/agentmux")'))
  assert.ok(await evaluate('document.querySelector(".launcher-environment__panel").textContent.includes("Not tested")'))
  await frame('polish-environment-dark')
  await evaluate('launchpad.pathStyle(true)'); await paint()
  assert.equal(await evaluate(`${element('.launcher-environment__path')}.textContent`), _hygiene_fixturePath("Users/preview/projects/agentmux"))
  assert.ok(await evaluate(("document.querySelector(\".launcher-environment__panel\").textContent.includes(\"" + _hygiene_fixturePath("Users/preview/projects/agentmux") + "\")")))
  await frame('polish-environment-absolute-dark'); await escape()
  await evaluate('launchpad.pathStyle(false)'); await paint()

  await evaluate('launchpad.settings()'); await wait('Boolean(document.querySelector(".settings-page"))'); await frame('settings-dark-reference')
  await evaluate('launchpad.scene()'); await paint(); await expandAgentIfCollapsed()
  await assertGeometry(); await frame('polish-agent-expanded-dark')
  await click(element('[aria-label="Launch options"]'))
  await wait('getComputedStyle(document.querySelector(".launch-refine__panel")).visibility==="visible"')
  await frame('polish-options-dark'); await escape()
  await evaluate('launchpad.motes()'); await paint(); await click(element('[aria-label^="Choose Mote:"]'))
  await wait('Boolean(document.querySelector("[role=menuitem]"))'); await frame('polish-mote-chooser-dark')
  await click(`[...document.querySelectorAll('[role="menuitem"]')].find(e=>e.textContent.includes('Design & implementation'))`)
  await evaluate(`(()=>{window.launchpadBrowserMotion=[];const section=${element('[data-section="browser"]')};for(const kind of ['animationstart','transitionrun'])section.addEventListener(kind,event=>{window.launchpadBrowserMotion.push(...event.target.getAnimations().map(a=>({type:a.constructor.name,duration:a.effect.getComputedTiming().duration})))})})()`)
  await click(element('[aria-label="Expand Browser"]'))
  const motion = await evaluate('window.launchpadBrowserMotion')
  assert.ok(motion.length > 0, 'Actual Browser expansion runs a finite spatial transition')
  assert.ok(motion.some(item=>Number(item.duration)>0&&Number(item.duration)<=300), 'Browser motion stays brief')
  await type(element('[aria-label="Browser address or search"]'), 'local agent runtime')
  await escape()
  await evaluate(`${element('[data-section="browser"]')}.scrollIntoView({block:'nearest'})`); await paint()
  const browserRow = await evaluate(`(()=>{const r=${element('[aria-label="Browser address or search"]')}.getBoundingClientRect();return{top:r.top,bottom:r.bottom,height:r.height,viewport:innerHeight}})()`)
  assert.ok(browserRow.height>20&&browserRow.top>=0&&browserRow.bottom<=browserRow.viewport,'Expanded Browser row is fully visible after actual scrolling')
  await assertGeometry(); await frame('polish-browser-row-dark')
  const motionBeforeClose = await evaluate('window.launchpadBrowserMotion.length')
  await click(element('[aria-label="Collapse Browser"]'))
  assert.equal((await evaluate('launchpad.facts()')).sections.browser,'collapsed','Closing intent is saved through the existing durable owner')
  await wait(`!${element('[aria-label="Browser address or search"]')}`)
  const closingMotion = await evaluate(`window.launchpadBrowserMotion.slice(${motionBeforeClose})`)
  assert.ok(closingMotion.length>0,'Actual Browser collapse runs a finite exit transition')
  await click(element('[aria-label="Expand Browser"]')); await paint()
  assert.equal(await evaluate(`${element('[aria-label="Browser address or search"]')}.value`),'local agent runtime')

  await viewport(780, 710); await evaluate('launchpad.scene({split:true,long:true,theme:"light"})'); await paint()
  await assertGeometry(); await frame('polish-narrow-light')
  await click(element('[aria-label="Runtime environment"]'))
  await wait('getComputedStyle(document.querySelector(".launcher-environment__panel")).visibility==="visible"')
  const popup = await evaluate('(()=>{const r=document.querySelector(".launcher-environment__panel").getBoundingClientRect();return{x:r.x,right:r.right,y:r.y,bottom:r.bottom}})()')
  assert.ok(popup.x>=0&&popup.right<=780&&popup.y>=0&&popup.bottom<=710)
  await frame('polish-environment-narrow-light'); await escape()

  await viewport(1180, 760); await evaluate('launchpad.scene({split:true,ratio:0.272})'); await paint()
  await chooseLongOptions()
  const small = await assertGeometry(); assert.ok(small.region.width<=340)
  await evaluate(`${element('.primary-button')}.scrollIntoView({block:'nearest'})`); await paint(); await frame('polish-small-320-region')
  const optionCue = await evaluate(`(()=>{const trigger=${element('[aria-label="Launch options"]')},count=trigger.querySelector('.launch-refine__count');return{trigger:trigger.innerText,count:count?.innerText,display:count?getComputedStyle(count).display:null,summary:trigger.querySelector('.launch-refine__summary')?.innerText}})()`)
  assert.ok(optionCue.display!=='none'&&/\d/.test(optionCue.count??''),'Configured launch choices keep a visible compact cue in the small Region: '+JSON.stringify(optionCue))
  await viewport(720, 410); await evaluate('launchpad.scene()'); await paint()
  await evaluate(`${element('.primary-button')}.scrollIntoView({block:'nearest'})`); await paint(); await assertGeometry()
  await frame('polish-short-height-actions')

  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-motion',value:'reduce'}]})
  await click(element('[aria-label="Collapse Browser"]')); await click(element('[aria-label="Expand Browser"]'))
  assert.equal(await evaluate(`${element('[data-section="browser"]')}.getAnimations({subtree:true}).length`),0,'Reduced motion makes the disclosure immediate')
  assert.equal(await evaluate(`${element('[aria-label="Browser address or search"]')}.value`),'local agent runtime')
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {features:[]})

  await viewport(1180, 820); await evaluate('launchpad.scene({split:true})'); await paint()
  await click(element('[aria-label="Expand Note"]')); await evaluate('launchpad.editNote("## Retained note\\nKeep the complete private draft after restarting.")'); await paint()
  await click(element('[aria-label="Close Note"]')); await click(element('[aria-label="Close Terminal"]'))
  await evaluate('launchpad.flush()'); const facts = await evaluate('launchpad.facts()')
  await click(element('[aria-label="Collapse Agents"]')); await paint(); await frame('polish-explicit-agents-collapsed')
  const durableFacts = await evaluate('launchpad.facts()')
  assert.equal(durableFacts.sections.agents,'collapsed'); assert.equal(facts.sections.browser,'expanded'); assert.equal(facts.sections.note,'hidden'); assert.equal(facts.sections.terminal,'hidden')
  assert.equal(facts.warmRun,original.warmRun); assert.equal(facts.calls.stops.length,0)
  assert.equal(facts.sourceDraft,original.sourceDraft); assert.ok(facts.drafts.note.includes('complete private draft'))
  report.scenarios.push({name:'Launcher default Executor catalog and entry polish on actual production Workbench',passed:true,original,expectedExecutors,defaultExecutors,motion,closingMotion,small,popup,after:durableFacts,reducedMotion:true})
  report.expectedDurable={sections:durableFacts.sections,allSections:durableFacts.allSections,drafts:facts.drafts,tab:facts.tab,layout:facts.layout,sourceDraft:facts.sourceDraft,agentDrafts:facts.agentDrafts,activeWorkspaceId:facts.activeWorkspaceId}
  await fs.writeFile(path.join(evidence,'expected-durable.json'),JSON.stringify(report.expectedDurable,null,2))
  await fs.writeFile(path.join(profile,'boot.json'),JSON.stringify(await evaluate('launchpad.bootFacts()')))
}
async function restart() {
  const expected=JSON.parse(await fs.readFile(path.join(evidence,'expected-durable.json'),'utf8'))
  if(expected.neighborRun)await wait('launchpad.facts().observedNeighborRun==='+JSON.stringify(expected.neighborRun))
  const facts=await evaluate('launchpad.facts()');const beforeSetup=await evaluate('launchpad.readBeforeFixtureSetup');assert.ok(beforeSetup);assert.deepEqual(beforeSetup.tabs[expected.tab.id],expected.tab,'Original Tab/Region split is read before any fixture setup');assert.deepEqual(beforeSetup.layouts[expected.activeWorkspaceId],expected.layout,'Original group and focus are read before any fixture setup');assert.equal(beforeSetup.sourceDraft,expected.sourceDraft);assert.equal(beforeSetup.activeWorkspaceId,expected.activeWorkspaceId);assert.deepEqual(facts.tab,expected.tab);assert.deepEqual(facts.layout,expected.layout);assert.deepEqual(facts.sections,expected.sections,'A new Electron process restores exact section preferences');assert.deepEqual(facts.drafts,expected.drafts,'A new Electron process restores complete Browser/Note drafts');if(expected.agentDrafts){assert.deepEqual(beforeSetup.agentDrafts,expected.agentDrafts,'Both original drafts read before fixture setup');assert.deepEqual(facts.agentDrafts,expected.agentDrafts)}
  if(expected.allSections){assert.deepEqual(beforeSetup.sections,expected.allSections,'Project and Mote explicit preferences are read before setup');assert.deepEqual(facts.allSections,expected.allSections,'All real host explicit section preferences restore')}
  if(expected.moteTopicId){assert.equal(beforeSetup.moteTopicId,expected.moteTopicId);assert.equal(facts.moteTopicId,expected.moteTopicId);assert.equal(beforeSetup.selectedExecutor,expected.selectedExecutor);assert.equal(facts.selectedExecutor,expected.selectedExecutor)}
  if(expected.originalWarmRun){const runtime=await evaluate('launchpad.runtimeFacts()');assert.equal(runtime.warm?.id,expected.originalWarmSession);assert.equal(runtime.warm?.control.run.runId,expected.originalWarmRun);assert.equal(facts.calls.stops.length,0);report.runtimeObservation={warm:runtime.warm,neighbor:runtime.neighbor,boundary:'Original unbound warm Run remains in the external preview API receipt; no cold-start warm rebind or native Runtime claim.'}}
  assert.equal(facts.persistenceIssue,null);assert.ok(await evaluate(`Boolean(${element('[aria-label="Restore Terminal"]')})`));if(expected.drafts?.browser!==undefined)assert.equal(await evaluate(`${element('[aria-label="Browser address or search"]')}.value`),expected.drafts.browser)
  await frame('renderer-profile-restart');report.durable={passed:true,expected,actual:{sections:facts.sections,drafts:facts.drafts,tab:facts.tab,layout:facts.layout,sourceDraft:facts.sourceDraft,activeWorkspaceId:facts.activeWorkspaceId},beforeFixtureSetup:beforeSetup,boundary:'Two separate Electron processes, same private Renderer profile. Original Tab/Region/focus, selected Agent and Mote, section preferences and unsent drafts are read by production initialization; original Run is re-observed through captured preview API facts. Native Core/ctxmux Run continuity is verified separately.'}
}
app.whenReady().then(async()=>{try{
  await fs.mkdir(evidence,{recursive:true});win=new BrowserWindow({show:false,width:1180,height:850,webPreferences:{backgroundThrottling:false,sandbox:false,preload:path.join(__dirname,'preload.cjs'),additionalArguments:phase==='restart'?['--launchpad-boot='+path.join(profile,'boot.json')]:[]}})
  win.webContents.on('console-message', ({ message }) => console.log('RENDERER ' + message))
  await win.loadFile(html,{query:{phase,suite}});
  win.webContents.debugger.attach('1.3')
  win.webContents.debugger.on('message', (_event, method, { exceptionDetails }) => {
    if (method === 'Runtime.exceptionThrown') console.log(exceptionDetails.exception?.description ?? exceptionDetails.text)
  })
  await win.webContents.debugger.sendCommand('Runtime.enable')
  await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});await wait('Boolean(window.launchpad)')
  if(phase==='restart')await restart();else if(suite==='terminal-host-mote')await require('./terminal-host.cjs').mote({win,evaluate,element,delay,wait,paint,viewport,click,escape,type,frame,assertGeometry,report,profile,evidence});else if(suite==='terminal-host')await require('./terminal-host.cjs')({win,evaluate,element,delay,wait,paint,viewport,click,escape,type,frame,assertGeometry,report,profile,evidence,capturePolish});else if(suite==='interaction-motion')await require('./motion.cjs')({win,evaluate,element,delay,wait,paint,viewport,click,escape,type,frame,assertGeometry,report,profile,evidence});else if(suite==='entry-polish')await capturePolish();else if(suite==='creation-handoff')await captureCreation();else if(suite==='presentation-continuity')await captureContinuity();else await capture();report.passed=true
}catch(error){report.failure={name:error.name,message:error.message,stack:error.stack};if(win)try{report.failureFacts=await evaluate('({facts:launchpad?.facts(),text:document.body.innerText})');await frame('failure')}catch{}}
finally{await fs.writeFile(path.join(evidence,phase+'-render.json'),JSON.stringify(report,null,2));win?.webContents.session.flushStorageData();win?.destroy();report.passed?app.quit():app.exit(1)}})
