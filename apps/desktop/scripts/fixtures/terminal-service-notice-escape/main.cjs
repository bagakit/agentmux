const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path')
const [html, root, evidence, proof = 'complete'] = process.argv.slice(2)
app.setPath('userData', path.join(root, 'user-data')); app.setPath('sessionData', path.join(root, 'session-data'))
let win
const report = { passed: false, scenarios: [], frames: [], userRunTouched: false }
async function evaluate(source) {
  const result = await win.webContents.executeJavaScript(`(async () => {
    try { return { value: await eval(${JSON.stringify(source)}) } }
    catch (error) { return { error: error.stack ?? String(error) } }
  })()`)
  if (result.error) throw new Error(result.error)
  return result.value
}
const surface = `(document.querySelector('[data-workbench-region-id="result-input-owner"] .agent-surface') ?? document.querySelector('.agent-surface'))`
const track = `${surface}?.querySelector('.terminal-service-window')`
const trigger = `${track}?.querySelector('.service-disclosure__trigger')`
const panel = `${track}?.querySelector('[popover]')`
const textarea = `${surface}?.querySelector('.xterm-helper-textarea')`
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
async function wait(expression, limit = 5000) {
  const end = Date.now() + limit
  while (Date.now() < end) { if (await evaluate(expression)) return; await delay(30) }
  assert.fail('Actual Renderer fact absent: ' + expression)
}
async function paint() { await evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))'); await delay(75) }
async function click(expression) {
  const point = await evaluate(`(()=>{const e=${expression};if(!e)throw new Error('Actual control missing');const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`)
  for (const type of ['mousePressed','mouseReleased']) await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type,...point,button:'left',clickCount:1 })
}
async function key(key, text) {
  for (const type of ['keyDown','keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
    type,key,code:key==='Escape'?'Escape':'Key'+key.toUpperCase(),windowsVirtualKeyCode:key==='Escape'?27:key.toUpperCase().charCodeAt(0),...(type==='keyDown'&&text?{text,unmodifiedText:text}:{}) })
}
async function typed(text) {
  await evaluate(`${textarea}.focus()`)
  const before = await evaluate('terminalNotice.facts().writes.length')
  for (const letter of text) await key(letter,letter)
  await paint()
  const writes = await evaluate('terminalNotice.facts().writes.slice('+before+')')
  assert.ok(writes.length > 0,'Actual trusted Terminal keyboard reaches sessions.write')
  assert.equal(writes.map(i=>i.data).join(''),text,'Original Terminal input bytes remain exact')
  assert.ok(writes[0].control.agentSessionId,'Input retains an actual Agent target')
  const events = await evaluate('terminalNotice.facts().inputs.filter(i=>i.type==="keydown"&&i.terminal)')
  assert.ok(events.length > 0); assert.equal(events.at(-1).trusted,true)
}
async function facts() {
  return evaluate(`(()=>{const s=${surface},t=${track},r=s.querySelector('.terminal-view__xterm').getBoundingClientRect();return{
    terminal:terminalNotice.terminal(),height:r.height,width:r.width,trackHeight:t?.getBoundingClientRect().height??0,
    focusedTerminal:document.activeElement===${textarea},unread:t?.dataset.unread??null,nativeOpen:${panel}?.matches(':popover-open')??false,
    count:t?.querySelectorAll('.service-window').length??0,identity:terminalNotice.facts(),caption:t?.querySelector('.service-disclosure__summary')?.textContent??null}})()`)
}
async function frame(width,name) {
  const file = `${width}-${name}.png`, png=(await win.webContents.capturePage()).toPNG()
  assert.ok(png.length>0);await fs.writeFile(path.join(evidence,file),png);report.frames.push({width,name,file})
}
async function open() { await click(trigger);await wait(`${panel}.matches(':popover-open')`);await wait('terminalNotice.facts().nativeOverlays===1') }
async function folded() { await wait(`!${panel}.matches(':popover-open') && terminalNotice.facts().nativeOverlays===0`) }
function retained(before,after) {
  assert.equal(after.terminal.id,before.terminal.id,'Disclosure retains the original actual xterm')
  assert.equal(after.height,before.height,'Closing details keeps Terminal geometry stable')
  assert.equal(after.terminal.rows,before.terminal.rows,'Closing details keeps actual xterm rows')
  for(const field of ['sessions','tab','layout','drafts']) assert.deepEqual(after.identity[field],before.identity[field],'Original '+field+' stays unchanged')
}
async function scene(width,mode,readonly=false) {
  report.stage={width,mode,readonly}
  await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride',{width:readonly?width:2*width+1,height:740,deviceScaleFactor:1,mobile:false})
  await evaluate(`terminalNotice.seed(${JSON.stringify(mode)},${readonly})`)
  await wait(`Boolean(${textarea})`)
  await wait(`!${surface}.querySelector('.terminal-view__xterm--hydrating')`,mode==='reveal'?9000:5000)
  if(mode==='history') {
    await evaluate('terminalNotice.historyFailure()');await wait(`${track}?.textContent.includes('Retained history read unconfirmed')`)
    const { historyAttachment, historyReads } = await evaluate('terminalNotice.observation()')
    assert.ok(historyAttachment?.afterByte > 0, 'Retained output belongs to a nonempty original attachment')
    assert.deepEqual(historyReads,[historyAttachment],'Terminal reads retained output from the original attachment and cursor')
  }
  let healthy = null
  if(mode==='combined') {
    await click(`${surface}.querySelector('.terminal-view__xterm')`);await evaluate(`${textarea}.focus()`);await paint()
    healthy = await facts()
    await evaluate('terminalNotice.failResume()')
    await evaluate('terminalNotice.observed(true)')
    report.combinedObservation = await evaluate('terminalNotice.observation()')
  }
  await wait(`Boolean(${trigger})`)
  await paint()
  if(mode==='attachment') {
    await open();await click(`Array.from(${panel}.querySelectorAll('button')).find(b=>b.textContent==='Refresh observation')`)
    await wait(`${track}.textContent.includes('Private observation failure')`);await key('Escape');await folded()
  }
  await click(`${surface}.querySelector('.terminal-view__xterm')`);await evaluate(`${textarea}.focus()`);const before=await facts()
  assert.ok(before.trackHeight<=30 && await evaluate(`getComputedStyle(${track}).position === 'absolute'`),'All passive facts share one floating compact track')
  assert.ok(before.height>400,'Compact notice leaves a real Terminal reading/input area')
  assert.ok(before.terminal.rows>15,'Actual xterm still has a nonempty usable grid')
  assert.equal(before.nativeOpen,false,'Passive notices never automatically open their details')
  const expected={continuation:'Restoring terminal state',geometry:'Confirming replay geometry',viewport:'Synchronizing terminal size',session:'Checking terminal capabilities',attachment:'Private observation failure',reveal:'Restoring this terminal',gap:'Earlier scrollback is unavailable',history:'Retained history read unconfirmed',all:'Restoring terminal state',combined:'The recovery service did not return the original receipt.'}[mode]
  assert.ok(await evaluate(`${track}.textContent.includes(${JSON.stringify(expected)})`),'Production TerminalView wires the actual '+mode+' fact')
  if(!readonly&&mode!=='reveal') await typed('a')
  if(mode==='combined') {
    retained(healthy,before)
    assert.equal(await evaluate(`${surface}.querySelectorAll('.session-status-float').length`),1)
    assert.equal(await evaluate(`${surface}.querySelectorAll('.agent-resume-notice [popover]').length`),0)
    assert.equal(before.caption,null)
  }
  if(mode==='all'||mode==='continuation'||mode==='combined'||readonly) await frame(width,(readonly?'readonly-':'')+mode+'-compact')
  await open();await paint()
  if(mode==='all'||mode==='continuation'||mode==='combined'||readonly) await frame(width,(readonly?'readonly-':'')+mode+'-details')
  const originalText=await evaluate(`${panel}.innerText`)
  assert.ok(originalText.length>80,'Original diagnostic and recovery text remain nonempty')
  if(mode==='continuation') assert.equal(originalText.includes('Live input remains available.'),!readonly,
    'Only the writable terminal can advertise live input in continuation details')
  const contentGeometry=await evaluate(`(()=>{const c=${panel}.querySelector('.service-disclosure__content'),b=c.getBoundingClientRect(),style=getComputedStyle(c);return {clientWidth:c.clientWidth,scrollWidth:c.scrollWidth,scrollbarGutter:style.scrollbarGutter,textRects:[...c.querySelectorAll('.service-window__step,.service-window__mode,.service-window__restore')].flatMap(e=>{const nodes=document.createTreeWalker(e,NodeFilter.SHOW_TEXT),out=[];while(nodes.nextNode()){const n=nodes.currentNode;for(const m of n.textContent.matchAll(/\\S/g)){const r=document.createRange();r.setStart(n,m.index);r.setEnd(n,m.index+1);out.push(...[...r.getClientRects()].map(x=>({left:x.left,right:x.right})))}}return out}),left:b.left,right:b.left+c.clientWidth-parseFloat(style.paddingRight)}})()`)
  ;(report.contentGeometries??=[]).push({width,mode,contentGeometry})
  assert.ok(contentGeometry.textRects.length>0,'Actual original diagnostic text has painted fragments')
  assert.ok(contentGeometry.scrollWidth<=contentGeometry.clientWidth,'Details wrap without horizontal overflow')
  assert.ok(contentGeometry.textRects.every(r=>r.left>=contentGeometry.left-1&&r.right<=contentGeometry.right+1),'Every original text fragment stays inside the scroll viewport')
  assert.ok(await evaluate(`${panel}.getBoundingClientRect().height<=innerHeight*.71`),'Details have a bounded actual viewport')
  const bounds = await evaluate(`(()=>{const p=${panel}.getBoundingClientRect(),s=${surface}.getBoundingClientRect(),t=${surface}.querySelector('.terminal-view__xterm').getBoundingClientRect(),c=${surface}.querySelector('.composer')?.getBoundingClientRect();return {panel:{left:p.left,right:p.right,bottom:p.bottom},owner:{left:s.left,right:s.right},terminalBottom:t.bottom,composerTop:c?.top??null}})()`)
  assert.ok(bounds.panel.left>=bounds.owner.left && bounds.panel.right<=bounds.owner.right,'Details stay inside their original Region')
  assert.ok(bounds.panel.bottom<=bounds.terminalBottom-28,'Details keep the original Terminal input line visible')
  if(bounds.composerTop!==null) assert.ok(bounds.panel.bottom<=bounds.composerTop,'Details keep the entire unsent Composer draft visible')
  if(mode==='combined') {
    assert.ok(originalText.includes('Checking terminal capabilities'))
    assert.ok(originalText.includes('Retry Resume'))
    retained(before,await facts())
  }
  if(mode==='all') {
    const point=await evaluate(`(()=>{const p=${panel}.getBoundingClientRect();return{x:p.x+p.width/2,y:p.y+p.height/2}})()`)
    await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseWheel',...point,deltaX:0,deltaY:3000})
    await wait(`${panel}.querySelector('.service-disclosure__content').scrollTop>0`)
    await paint()
    const tail=await evaluate(`(()=>{const p=${panel},e=[...p.querySelectorAll('.service-window__restore')].at(-1),r=e.getBoundingClientRect(),b=p.querySelector('.service-disclosure__content').getBoundingClientRect();return{text:e.textContent,top:r.top,bottom:r.bottom,panelTop:b.top,panelBottom:b.bottom}})()`)
    assert.ok(tail.text.length>20,'The final original recovery fact is nonempty')
    assert.ok(tail.top>=tail.panelTop && tail.bottom<=tail.panelBottom,'A real wheel scroll reveals the final original recovery fact')
    assert.ok(await evaluate(`(()=>{const p=${panel}.getBoundingClientRect(),c=${panel}.querySelector('.service-disclosure__heading .service-disclosure__close'),r=c.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return r.top>=p.top&&r.bottom<=p.bottom&&(hit===c||c.contains(hit))})()`),'The actual close control stays visible and hit-testable at the bottom of long details')
    await frame(width,'all-details-tail')
  }
  await click(`${panel}.querySelector('.service-disclosure__close')`);await folded();await paint()
  const after=await facts();retained(before,after)
  assert.equal(after.unread,'false','Collapse acknowledges the problem without deleting its facts')
  assert.ok(after.count>0,'The original failure/unknown facts remain available after collapse')
  assert.equal(after.focusedTerminal,true,'Collapse returns to the original Terminal caret')
  if(!readonly&&mode!=='reveal') await typed('b')
  await open();assert.ok(await evaluate(`${panel}.innerText.length>80`),'Review reopens full original facts')
  await key('Escape');await folded()
  if(mode==='combined') {
    await evaluate('terminalNotice.confirmResume()')
    await wait(`!${track}.textContent.includes('Resuming this Session did not complete')`)
    assert.ok(await evaluate(`${track}.textContent.includes('Checking terminal capabilities')`))
    retained(before,await facts())
  }
  if(mode==='reveal') {
    await evaluate('terminalNotice.releaseReveal()')
    await wait(`!(${track})?.textContent.includes(${JSON.stringify(expected)})`)
    await typed('r')
  }
  if(readonly) {
    const writes=await evaluate('terminalNotice.facts().writes.length');await evaluate(`${textarea}.focus()`);await key('z','z');await paint()
    assert.equal(await evaluate('terminalNotice.facts().writes.length'),writes,'Read-only remains read-only while disclosure is escapable')
  }
  report.scenarios.push({width,mode,readonly,before,after,completeText:originalText,contentGeometry})
}
async function identity() {
  await evaluate("terminalNotice.seed('session')");await wait(`Boolean(${trigger})`);await wait(`!${surface}.querySelector('.terminal-view__xterm--hydrating')`);await paint()
  await open();await click(`${panel}.querySelector('.service-disclosure__close')`);await paint()
  await evaluate('terminalNotice.observed(true)');await paint();assert.equal((await facts()).unread,'false','Observation metadata alone cannot reopen a collapsed notice')
  await evaluate('terminalNotice.visible(false)');await paint();await evaluate('terminalNotice.visible(true)');await paint()
  assert.equal((await facts()).unread,'false','Hidden/remounted work surface retains its receipt')
  await evaluate('terminalNotice.newCause()');await paint();assert.equal((await facts()).unread,'true','A real new cause remains discoverable')
  await open();await evaluate('terminalNotice.newRun()');await paint();await folded()
  assert.equal((await facts()).unread,'true','Closing an old Run popover cannot acknowledge an unseen new Run')
  await open();await click(`${panel}.querySelector('.service-disclosure__close')`);await evaluate('terminalNotice.newRun()');await paint()
  assert.equal((await facts()).unread,'true','A new Run is isolated from the old acknowledgement')
  await evaluate("terminalNotice.seed('session')");await wait(`Boolean(${trigger})`);await paint()
  await open();await click(`${panel}.querySelector('.service-disclosure__close')`)
  await evaluate('terminalNotice.observed(false)');await paint();assert.equal(await evaluate(`Boolean(${track})`),false,'All facts resolved allocates no empty notice track')
  await evaluate('terminalNotice.observed(true)');await paint();assert.equal((await facts()).unread,'true','Resolved then recurring notice is discoverable again')
  await open();await evaluate('terminalNotice.visible(false)');await wait('terminalNotice.facts().nativeOverlays===0')
  await evaluate('terminalNotice.visible(true)');await paint();assert.equal((await facts()).nativeOpen,false,'Hidden Tab releases the native disclosure')
  report.identity={passed:true}
}
async function stopEscape() {
  report.stage = { mode: 'stop-escape' }
  await evaluate('terminalNotice.stopUnconfirmed()')
  const button = `document.querySelector('#original-focus-card [data-operation-action="details"]')`
  const reader = `document.querySelector('.agent-operation-feedback__popover[data-kind=stop]')`
  const close = `${reader}.querySelector('[aria-label="关闭操作详情"]')`
  await wait(`Boolean(${button})`)
  const before = await facts(), original = await evaluate('terminalNotice.stopFacts()')
  await click(button)
  await wait(`${reader}?.style.visibility==='visible'`)
  assert.ok(await evaluate(`${reader}.textContent.includes('fixture-original-stop')`))
  await frame(320, 'stop-unconfirmed-details')
  await key('Escape'); await wait(`!${reader}`)
  await wait(`document.activeElement===${button}`)
  await click(button); await wait(`${reader}?.style.visibility==='visible'`)
  await click(close); await wait(`!${reader}`)
  await click(button); await wait(`${reader}?.style.visibility==='visible'`)
  await click(`${surface}.querySelector('.terminal-view__xterm')`); await wait(`!${reader}`)
  await typed('c')
  assert.deepEqual(await evaluate('terminalNotice.stopFacts()'), original, 'Leaving the details never resends or settles the original Stop')
  assert.equal(original.calls, 1)
  retained(before, await facts())
  report.stopEscape = { passed: true, operationId: 'fixture-original-stop' }
}
app.whenReady().then(async()=>{
  try {
    await fs.mkdir(evidence,{recursive:true});win=new BrowserWindow({show:false,width:1281,height:740,webPreferences:{backgroundThrottling:false,sandbox:false}})
    await win.loadFile(html);win.webContents.debugger.attach('1.3');await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true})
    await wait('Boolean(window.terminalNotice)')
    if(proof==='readonly') await scene(320,'continuation',true)
    else for(const width of proof==='complete'||proof==='combined'?[640,320]:[320]) {
      for(const mode of proof==='combined'?['combined']:proof==='gap'?['gap']:proof==='identity'?['session']:proof!=='complete'?['all']:['combined','continuation','geometry','viewport','session','attachment','reveal','gap','history','all']) await scene(width,mode)
    }
    if(proof==='complete') await scene(320,'continuation',true); if(proof==='complete'||proof==='identity') await identity()
    if(proof==='combined') await stopEscape()
    assert.ok(report.scenarios.length>0);report.passed=true
  } catch(error) {
    report.failure={name:error.name,message:error.message,stack:error.stack,stage:report.stage}
    if (win) report.renderer = await evaluate(`({ observation: window.terminalNotice?.observation(),
      surfaces: [...document.querySelectorAll('.agent-surface')].map(node => ({ mode: node.dataset.agentSurfaceMode,
        region: node.closest('[data-workbench-region-id]')?.dataset.workbenchRegionId,
        notices: [...node.querySelectorAll('.service-disclosure__trigger')].map(notice => notice.getAttribute('aria-label')) })) })`).catch(() => null)
  }
  finally {await fs.writeFile(path.join(evidence,'render.json'),JSON.stringify(report,null,2));win?.destroy();app.exit(report.passed?0:1)}
})
