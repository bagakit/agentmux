const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises'), path = require('node:path'), { createHash } = require('node:crypto')
const [html, privateRoot, evidence, probe] = process.argv.slice(2)
app.setPath('userData', path.join(privateRoot, 'user-data')); app.setPath('sessionData', path.join(privateRoot, 'session-data'))
const result = { schema: 'agentmux.terminal-region-menu-render.v1', passed: false, frames: [], scenarios: [], consoleErrors: [], userRunTouched: false }
let win
const evaluate = expression => win.webContents.executeJavaScript(expression)
const delay = ms => new Promise(done => setTimeout(done, ms))
const region = `document.querySelector('[data-workbench-region-id="region-actions-target"]')`
const body = `${region}.querySelector('.xterm-screen')`, textarea = `${region}.querySelector('.xterm-helper-textarea')`
const menu = `document.querySelector('.agent-region-menu[role="menu"][data-state="open"]')`
const item = label => `([...${menu}.querySelectorAll('[role="menuitem"]')].find(node=>(node.getAttribute('aria-label')??node.querySelector('span')?.textContent??node.textContent).trim()===${JSON.stringify(label)}))`
const tools = `${menu}.querySelector('[data-terminal-menu-tools]')`
const sharedItems = `[...${menu}.querySelectorAll('[role="menuitem"]')].filter(node=>!${tools}?.contains(node)).map(node=>(node.getAttribute('aria-label')??node.textContent).trim())`
async function waitFor(expression) {
  for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await delay(25) }
  throw new Error('Timed out: '+expression)
}
async function painted(target = menu) {
  await evaluate(`(async()=>{const popup=${target};if(popup){popup.getBoundingClientRect();await Promise.all(popup.getAnimations().map(animation=>animation.finished.catch(()=>{})))}await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))})()`)
}
async function point(expression) { return evaluate(`(()=>{const r=${expression}.getBoundingClientRect();return{x:r.left+Math.min(20,r.width/2),y:r.top+Math.min(8,r.height/2)}})()`) }
async function key(key, code, windowsVirtualKeyCode, modifiers = 0) {
  await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyDown',key,code,windowsVirtualKeyCode,modifiers})
  await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode,modifiers})
}
async function click(expression) {
  const p=await point(expression)
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mousePressed',...p,button:'left',clickCount:1})
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseReleased',...p,button:'left',clickCount:1})
}
async function touch(expression, release = true, target = expression) {
  const candidates = `(() => {
    const element=${expression}, owner=${target}, bounds=element?.getBoundingClientRect()
    if (!bounds) return []
    return [[.125,.125],[.5,.5],[.25,.25],[.75,.5]].map(([inline,block]) => {
      const x=Math.round(bounds.left+bounds.width*inline), y=Math.round(bounds.top+bounds.height*block), hit=document.elementFromPoint(x,y)
      return {x,y,inside:Boolean(hit&&owner?.contains(hit)),hit:hit?.className,bodyPointerEvents:getComputedStyle(document.body).pointerEvents}
    })
  })()`
  await waitFor(`${candidates}.some(candidate=>candidate.inside)`).catch(async error => {
    result.touchHitTests = await evaluate(candidates)
    throw error
  })
  const {x,y} = (await evaluate(candidates)).find(candidate=>candidate.inside)
  await win.webContents.debugger.sendCommand('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] })
  if (release) await endTouch()
}
async function endTouch() {
  await win.webContents.debugger.sendCommand('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}
async function close() { if(await evaluate(`Boolean(${menu})`)){await key('Escape','Escape',27);await waitFor(`!${menu}`);await painted()} }
async function seed(width, appearance='dark', height=780) {
  await close()
  await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride',{width:width*2+1,height,deviceScaleFactor:1,mobile:false})
  await evaluate(`identityMenu.appearance(${JSON.stringify(appearance)});terminalMenu.seed()`)
  await waitFor(`Boolean(${body})&&!${region}.querySelector('.terminal-view__xterm--hydrating')`)
  await evaluate('terminalMenu.prepare()');await painted()
}
async function opened(entry = 'context', terminalBody = entry === 'context') {
  await waitFor(`Boolean(${menu})`);await painted()
  assert.equal(await evaluate(`${menu}.classList.contains('agent-region-menu')`),true,'The actual terminal body reaches the shared Agent menu')
  assert.equal(await evaluate(`${menu}.dataset.menuEntry`),entry)
  assert.equal(await evaluate(`document.querySelectorAll('[role="menu"][data-state="open"]').length`),1,'One original Root owns the popup')
  assert.equal(await evaluate(`Boolean(${tools})`),terminalBody,'The actual terminal source contributes its original tools only for the terminal gesture')
  for(const label of ['Session details','Stop Agent','Move or open','Split Right','Copy Agent Link','Copy Region Link'])
    assert.equal(await evaluate(`Boolean(${item(label)})`),true,'The original root exposes its named Agent action: '+label)
  assert.equal(await evaluate(`${menu}.querySelectorAll('[aria-label="Copy Agent Link"]').length`),1,'The exact Agent identity is present once')
}
async function openConversation() {
  const toggle = `${region}.querySelector('.composer-tool--view-toggle')`
  await click(toggle)
  await waitFor(`${toggle}.getAttribute('aria-label')==='Show Terminal'`)
  const activity = `${region}.querySelector('.agent-session-reading-surface, .activity-feed')`
  await waitFor(`Boolean(${activity}?.checkVisibility())`)
  const p = await point(activity)
  for (const type of ['mousePressed','mouseReleased']) await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...p, button:'right', clickCount:1 })
  await opened('context', false)
}
async function openBody(blank = false) {
  const p=await point(body)
  if(blank)p.y=await evaluate(`(()=>{const r=${body}.getBoundingClientRect(),rows=terminalMenu.facts().terminal.rows;return r.top+(Math.min(5,rows-1)+.5)*r.height/rows})()`)
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mousePressed',...p,button:'right',clickCount:1})
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseReleased',...p,button:'right',clickCount:1})
  await opened()
}
async function frame(file) {
  const bounds=await evaluate(`(()=>{const e=${menu},r=e.getBoundingClientRect(),style=getComputedStyle(e);return{left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:innerWidth,height:innerHeight,scrollWidth:e.scrollWidth,clientWidth:e.clientWidth,opacity:Number(style.opacity),transform:style.transform,transformSettled:style.transform==='none'||new DOMMatrixReadOnly(style.transform).isIdentity}})()`)
  const png=(await win.webContents.capturePage()).toPNG();await fs.writeFile(path.join(evidence,file+'.png'),png)
  result.frames.push({file:file+'.png',png:createHash('sha256').update(png).digest('hex'),bounds})
  assert.equal(bounds.opacity,1,'Capture waits for the actual menu entry animation opacity')
  assert.equal(bounds.transformSettled,true,'Capture waits for the actual menu entry animation transform')
  assert.ok(bounds.left>=0&&bounds.right<=bounds.width&&bounds.top>=0&&bounds.bottom<=bounds.height,'Menu remains inside the actual viewport: '+JSON.stringify(bounds))
  assert.ok(bounds.scrollWidth<=bounds.clientWidth,'The actual shared menu has no horizontal overflow')
}
async function splitFromTerminalBody(retainedSource = false) {
  await seed(640)
  await openBody()
  await evaluate('identityMenu.focusNeighbor()')
  const before = await evaluate('terminalMenu.facts()')
  assert.equal(before.active, 'region-actions-survivor')
  if (retainedSource) await evaluate('terminalMenu.retainLocalSource()')
  await click(item('Split Down'))
  await waitFor(`!${menu}`)
  await painted()
  const after = await evaluate('terminalMenu.facts()')
  const original = 'region-actions-target', neighbor = 'region-actions-survivor'
  const root = after.tab.layout.root
  assert.equal(Object.keys(after.tab.regions).length, 3, 'Terminal-body Split opens one new Region: ' + await evaluate('terminalMenu.lastError()'))
  assert.equal(root.type, 'split')
  assert.deepEqual(root.second, { type: 'leaf', regionId: neighbor })
  assert.equal(root.first.type, 'split')
  assert.equal(root.first.direction, 'vertical')
  assert.deepEqual(root.first.first, { type: 'leaf', regionId: original })
  const added = root.first.second.regionId
  assert.equal(after.tab.regions[added].kind, 'launcher')
  await waitFor(`Boolean(document.querySelector('[data-workbench-region-id="${added}"]'))`)
  for (const id of [original, neighbor]) assert.deepEqual(after.tab.regions[id], before.tab.regions[id])
  assert.deepEqual(after.sessions, before.sessions)
  assert.equal(after.terminal.id, before.terminal.id)
  assert.equal(after.draft, before.draft)
  result.scenarios.push({ kind: 'split', retainedSource, before: before.tab.layout, after: after.tab.layout })
}
app.whenReady().then(async()=>{
  try {
    await fs.mkdir(evidence,{recursive:true});win=new BrowserWindow({show:false,width:1281,height:780,webPreferences:{backgroundThrottling:false,sandbox:false}})
    win.webContents.on('console-message',details=>{if(details.level==='error')result.consoleErrors.push(details.message)})
    await win.loadFile(html);win.webContents.debugger.attach('1.3');await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true})
    await waitFor('Boolean(window.terminalMenu)')
    if (probe === 'split-only') {
      await splitFromTerminalBody()
      await splitFromTerminalBody(true)
      assert.deepEqual(result.consoleErrors, [])
      result.passed = true
      return
    }
    await splitFromTerminalBody()
    for(const appearance of ['dark','light'])for(const width of [640,320]){
      await seed(width,appearance);const before=await evaluate('terminalMenu.facts().terminal')
      await openBody()
      assert.ok(await evaluate(`Boolean(${body}.closest('[aria-hidden="true"]'))`),'The original screen is isolated from assistive technology')
      await evaluate('terminalMenu.appendOutput()');await waitFor(`terminalMenu.facts().outputLine==='Fresh output while the menu is open'`);await painted()
      assert.equal(await evaluate(`Boolean(${menu}.querySelector('[data-terminal-menu-tools]'))`),true,'Normal output keeps the original context tools after modal isolation')
      for(const label of ['Copy','Paste','Select all','Find'])assert.equal(await evaluate(`${item(label)}.querySelector('span').textContent`),label,'Common terminal action has a visible label')
      const pathAction = `${tools}.querySelector('[title*="src/original.txt"]')`, information = item('Terminal info')
      assert.equal(await evaluate(`(() => {const path=${pathAction}.getBoundingClientRect(), info=${information}.getBoundingClientRect();return path.top===info.top&&path.right<=info.left})()`),true,'Path and Terminal info share a row when both fit')
      await frame(`${width}-${appearance}-body`)
      const { cursor: beforeCursor, ...beforeSurface }=before
      const { cursor: afterCursor, ...afterSurface }=await evaluate('terminalMenu.facts().terminal')
      assert.deepEqual(afterSurface,beforeSurface,'Body disclosure and normal output preserve the original terminal and geometry')
      const originalItems = await evaluate(sharedItems), originalTarget = await evaluate(`${menu}.dataset.agentSessionId`)
      await close();await evaluate(`${region}.querySelector('.agent-region-header__more').focus()`);await key('ArrowDown','ArrowDown',40);await opened('more')
      assert.deepEqual(await evaluate(sharedItems), originalItems, 'More exposes the same first-level Agent actions')
      await frame(`${width}-${appearance}-more`);await close()
      await openConversation()
      assert.equal(await evaluate(`${menu}.dataset.agentSessionId`),originalTarget,'Both body gestures refer to the same Agent')
      assert.deepEqual(await evaluate(sharedItems),originalItems,'Conversation and PTY have identical named Agent actions at the root')
      await frame(`${width}-${appearance}-conversation`);await close()
    }
    // A modal can isolate the source before the first layout effect. Exercise
    // that order on the actual context owner, independent of xterm's own ARIA.
    await seed(320)
    const source = `${body}.closest('.terminal-context-source')`
    const previous = await evaluate(`${source}.getAttribute('aria-hidden')`)
    await evaluate(`${source}.setAttribute('aria-hidden','true')`)
    try {
      assert.ok(await evaluate(`${body}.checkVisibility() && !${source}.closest('[inert],[hidden]')`))
      await openBody()
      await evaluate('terminalMenu.select()')
      await waitFor(`terminalMenu.facts().selected==='src/original.txt'`)
      await painted()
      assert.equal(await evaluate(`Boolean(${menu}.querySelector('[data-terminal-menu-tools]'))`),
        true,'Selection changes keep the original context tools after modal isolation')
      await close()
    } finally {
      await evaluate(previous === null ? `${source}.removeAttribute('aria-hidden')` : `${source}.setAttribute('aria-hidden',${JSON.stringify(previous)})`)
    }
    await seed(320);await evaluate('terminalMenu.mouseReporting(true)');await openBody(true)
    assert.equal(await evaluate(`${item('Copy')}.hasAttribute('data-disabled')`),true,'No selection keeps Copy disabled')
    assert.equal(await evaluate(`Boolean(${menu}.querySelector('[role="note"]'))`),false,'Long terminal explanations do not occupy the root menu')
    const information=item('Terminal info')
    await evaluate(`${information}.focus()`);await key('ArrowRight','ArrowRight',39)
    const details=`document.getElementById(${information}.getAttribute('aria-controls'))`
    await waitFor(`Boolean(${details})`)
    assert.equal(await evaluate(`${details}.querySelector('[role="note"]').textContent.toLowerCase().includes('drag')`),true,'Actual mouse reporting keeps its complete selection escape hint on demand')
    await painted(details)
    assert.equal(await evaluate(`getComputedStyle(${details}).opacity`),'1','Terminal information is fully visible')
    await frame('320-dark-mouse-reporting')
    await key('ArrowLeft','ArrowLeft',37);await waitFor(`!${details}`)
    assert.equal(await evaluate(`document.activeElement===${information}`),true,'Terminal information returns to its original menu entry')
    await close()
    await evaluate('(async()=>{await terminalMenu.mouseReporting(false);terminalMenu.select()})()');await painted();await openBody()
    assert.equal(await evaluate(`${item('Copy')}.hasAttribute('data-disabled')`),false,'The actual original selection remains copyable')
    await frame('320-dark-selection');await click(item('Copy'));await waitFor(`!${menu}`)
    assert.equal(await evaluate('terminalMenu.facts().clipboard.at(-1)'),'src/original.txt')
    for(const chord of [{key:'ContextMenu',code:'ContextMenu',vk:93,modifiers:0},{key:'F10',code:'F10',vk:121,modifiers:8}]){
      if(chord.key==='F10')await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',x:1,y:1})
      await evaluate(`${textarea}.focus();terminalMenu.clearInputs()`);await key(chord.key,chord.code,chord.vk,chord.modifiers);await opened()
      const facts=await evaluate('terminalMenu.facts()')
      assert.equal(facts.inputs.length,0,'A real context-menu chord never reaches PTY input')
      assert.ok(facts.gestures.some(event=>event.type==='keydown'&&event.trusted&&event.key===chord.key),'The original menu key was trusted browser input')
      assert.equal(await evaluate(`Boolean(${menu}.querySelector('[data-terminal-menu-tools]'))`),true)
      assert.equal(await evaluate(`Boolean(${menu}.querySelector('[title*="src/original.txt"]'))`),false,'A keyboard request does not reuse the prior pointer path')
      assert.equal(await evaluate(`${menu}.contains(document.activeElement) && getComputedStyle(document.activeElement).outlineStyle !== 'none'`),true,
        'Keyboard focus stays distinct from a stationary pointer')
      await frame(chord.key==='ContextMenu'?'320-dark-keyboard-pointer':'320-dark-keyboard')
      result.scenarios.push({kind:'keyboard',chord,inputs:facts.inputs,gestures:facts.gestures});await close()
    }
    await evaluate(`(() => {
      terminalMenu.clearInputs()
      globalThis.terminalTouchEvents=[]
      for (const type of ['pointerdown','pointermove','pointercancel','pointerup','touchstart','touchmove','touchcancel','touchend','contextmenu']) {
        document.addEventListener(type, event => {
          if (event.pointerType && event.pointerType !== 'touch') return
          terminalTouchEvents.push({type, trusted:event.isTrusted, target:event.target.className,
            x:event.clientX ?? event.changedTouches?.[0]?.clientX, y:event.clientY ?? event.changedTouches?.[0]?.clientY,
            terminal:Boolean(event.target.closest('.terminal-context-source'))})
        }, true)
      }
    })()`)
    await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1})
    await touch(body,false,`${region}.querySelector('.terminal-context-source')`)
    await opened();await frame('320-dark-touch');await endTouch()
    assert.equal(await evaluate(`Boolean(${item('Session details')}) && Boolean(${item('Copy visible output')})`),true,'Long press exposes both sets of named actions in its root')
    await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled',{enabled:false})
    const touchFacts=await evaluate('terminalMenu.facts()');assert.equal(touchFacts.inputs.length,0,'A touch menu gesture does not type into the original Run')
    assert.ok(touchFacts.gestures.some(event=>event.type==='pointerdown'&&event.trusted&&event.pointerType==='touch'))
    result.scenarios.push({kind:'touch',inputs:touchFacts.inputs,gestures:touchFacts.gestures,events:await evaluate('terminalTouchEvents')});await close()
    await seed(320,'dark',260);await evaluate('terminalMenu.select()');await openBody()
    await frame('320-dark-short-start')
    await evaluate(`${item('Paste')}.focus()`)
    await key('End','End',35)
    const last = `[...${menu}.querySelectorAll('[role="menuitem"]:not([data-disabled])')].at(-1)`
    await waitFor(`document.activeElement===${last}`)
    assert.equal(await evaluate(`document.activeElement===${last}`),true,'End reaches the last named command in the short menu')
    assert.equal(await evaluate(`(() => {const item=${last}.getBoundingClientRect(), popup=${menu}.getBoundingClientRect();return item.bottom<=popup.bottom&&item.top>=popup.top&&${menu}.scrollTop>0})()`),true,'Keyboard focus brings the last command fully into the scrollable viewport')
    await frame('320-dark-short-end')
    await key('Home','Home',36)
    await waitFor(`document.activeElement===${item('Copy')}`)
    assert.equal(await evaluate('terminalMenu.facts().selected'),'src/original.txt','Returning to Copy preserves the original terminal selection')
    await close();await seed(320)
    await openBody();await evaluate('identityMenu.focusNeighbor()');const exact=await evaluate('terminalMenu.facts()')
    await click(item('Copy Agent Link'));await waitFor(`!${menu}`);let after=await evaluate('terminalMenu.facts()')
    assert.equal(after.clipboard.at(-1),`amux://agent/${encodeURIComponent(exact.tab.regions['region-actions-target'].sessionId)}`)
    assert.equal(after.active,'region-actions-survivor');assert.deepEqual(after.sessions,exact.sessions);assert.equal(after.draft,exact.draft)
    await openBody();await click(item('Copy visible output'));await waitFor(`!${menu}`);after=await evaluate('terminalMenu.facts()')
    assert.ok(after.clipboard.at(-1).includes('Original retained terminal output'),'Output copy uses the original actual terminal buffer')
    await openBody();await evaluate('identityMenu.focusNeighbor()')
    const labeledAgent = await evaluate(`${region}.querySelector('.agent-region-header__name').textContent`)
    const beforeStop = await evaluate('terminalMenu.facts()'), confirmation = `document.querySelector('[role="dialog"]')`
    await click(item('Stop Agent'));await waitFor(`Boolean(${confirmation})`)
    assert.equal(await evaluate(`${confirmation}.textContent.includes(${JSON.stringify(labeledAgent)})`),true,'Stop confirmation names the Agent under the invoking terminal')
    const cancel = `[...${confirmation}.querySelectorAll('button')].find(node=>node.textContent.trim()==='Cancel')`
    await click(cancel);await waitFor(`!${confirmation}`)
    const afterStop = await evaluate('terminalMenu.facts()')
    assert.deepEqual(afterStop.sessions,beforeStop.sessions,'Cancel preserves the exact Sessions and Runs')
    assert.deepEqual(afterStop.drafts,beforeStop.drafts,'Cancel preserves the original drafts')
    assert.equal(result.frames.length,19);assert.equal(new Set(result.frames.map(frame=>frame.file)).size,19);assert.equal(result.scenarios.length,4);assert.deepEqual(result.consoleErrors,[])
    result.passed=true
  } catch(error) { result.failure={name:error.name,message:error.message,stack:error.stack};result.failureFacts=await evaluate('window.terminalMenu?.facts()').catch(()=>null);result.touchEvents=await evaluate('window.terminalTouchEvents').catch(()=>null) }
  finally { await fs.writeFile(path.join(evidence,'render.json'),JSON.stringify(result,null,2));win?.destroy();app.exit(result.passed?0:1) }
})
