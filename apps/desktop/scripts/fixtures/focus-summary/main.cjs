const assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path')
const { app, BrowserWindow } = require('electron')
const [html, privateRoot, evidence] = process.argv.slice(2)
app.setPath('userData', path.join(privateRoot, 'user-data')); app.setPath('sessionData', path.join(privateRoot, 'session-data'))
const result = { schema: 'agentmux.focus-summary-actual.v1', passed: false, frames: [], operations: [], rendererConsole: [], boundary: 'Actual Global/Store/projection/Row/keyboard reader and full CSS over maintained typed preview data. No user Runtime, real Run/PID, OS input, restart or installation.' }
const workingIcon = process.argv.includes('--working-icon-style')
if ((workingIcon || process.argv.includes('--title-layout')) && process.platform === 'darwin') app.setActivationPolicy('prohibited')
let win
app.whenReady().then(async () => { try {
  win = new BrowserWindow({ width: 1200, height: 820, useContentSize: true, show: false, webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } })
  const read = code => win.webContents.executeJavaScript(code)
  win.webContents.on('console-message', (_event, level, message) => { if (level >= 2) result.rendererConsole.push(String(message).slice(0, 1000)) })
  const pause = ms => new Promise(done => setTimeout(done, ms))
  const until = async (label, condition) => { const end = Date.now() + 10000; do { if (await condition()) return; await pause(30) } while (Date.now() < end); throw new Error('Scene did not settle: ' + label) }
  const row = id => `.global-focus-main .focus-context[data-session-id="${id}"]`
  const key = async value => { for (const type of ['keyDown', 'keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key: value, code: value }); result.operations.push({ kind: 'key', key: value }) }
  const stable = async () => { await read('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))'); await pause(100) }
  const shot = async (file, label, settle = true) => { if (settle) await stable(); await fs.writeFile(path.join(evidence, file), (await win.webContents.capturePage()).toPNG()); result.frames.push({ file, label, ...await read('({width:innerWidth,height:innerHeight,appearance:document.documentElement.dataset.appearance,focus:document.activeElement?.getAttribute("aria-label")})') }) }
  async function verifyRecoveryDensity() {
    const stop = `${row('offline')} ~ .agent-operation-feedback [data-operation-action="details"]`
    const boxes = () => read(`Object.fromEntries([...document.querySelectorAll('.global-focus-main [data-focus-presentation-session]')].map(card=>{const r=card.getBoundingClientRect();return [card.dataset.focusPresentationSession,{top:r.top,height:r.height}]}))`)
    await read("window.cardInteractionScene.recoveryDensity(); window.cardInteractionScene.theme('dark')")
    win.setContentSize(1200, 700)
    await until('wide recovery cards are mounted', () => read(`Boolean(document.querySelector(${JSON.stringify(row('unobserved') + ' .focus-context__recap')}))`))
    await stable()
    const before = await boxes()
    await read('window.cardInteractionScene.recoveryFeedback()')
    await until('original stop feedback', () => read(`Boolean(document.querySelector(${JSON.stringify(stop)}))`))
    await stable()
    const after = await boxes()
    const other = Object.keys(before).filter(id => id !== 'offline' && before[id].top === before.offline.top)
    const unobserved = await read(`(()=>{const card=document.querySelector(${JSON.stringify(row('unobserved'))});return {excerpt:card.querySelector('.focus-context__recap')?.textContent,
      diagnostic:card.querySelector('.focus-context__activity')?.textContent,label:card.parentElement.querySelector('.focus-context__footer-status')?.textContent,accessibleReason:card.getAttribute('aria-label')}})()`)
    result.density = { before, after, other, unobserved }
    await key('Tab')
    await read(`document.querySelector(${JSON.stringify(stop)}).focus()`)
    await shot('focus-density-dark.png', 'Mixed recovery cards with a retained stop operation')
    const target = await read(`(()=>{const r=document.querySelector(${JSON.stringify(stop)}).getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`)
    for (const type of ['mousePressed', 'mouseReleased']) await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...target, button: 'left', clickCount: 1 })
    await until('the original stop details open', async () => {
      result.operation = await read(`(()=>{const trigger=document.querySelector(${JSON.stringify(stop)}), panel=document.querySelector('.agent-operation-feedback__popover');
        return {expanded:trigger.getAttribute('aria-expanded'),role:document.activeElement?.getAttribute('role'),
          placement:panel?.style.visibility==='visible' ? {trigger:trigger.getBoundingClientRect().left, panel:panel.getBoundingClientRect().left} : null}})()`)
      return result.operation.expanded === 'true' && result.operation.placement
    })
    assert.deepEqual(await boxes(), after, 'Opening the detail has no layout cost')
    await shot('focus-density-operation.png', 'Original stop details open on their own card')
    await key('Escape')
    await until('focus returns to the stop receipt', () => read(`document.activeElement.matches(${JSON.stringify(stop)})`))
    await read(`document.activeElement.blur();window.cardInteractionScene.theme('light')`)
    win.setContentSize(620, 700)
    await shot('focus-density-narrow.png', 'Mixed recovery cards in a narrow light window')
    assert.ok(other.length, 'The wide recovery row includes a peer next to the original operation')
    assert.ok(after.offline.height > before.offline.height, 'The stop receipt is visible in its original card')
    for (const id of other) assert.equal(after[id].height, before[id].height, `Independent card height: ${id}`)
    assert.ok(Math.abs(result.operation.placement.trigger - result.operation.placement.panel) <= 1, 'Card details open under the start of the original trigger')
    assert.ok(unobserved.excerpt.includes('历史摘录'))
    assert.equal(unobserved.diagnostic, undefined, 'A single body holds the excerpt')
    assert.equal(unobserved.label, 'Run not observed')
    assert.ok(unobserved.accessibleReason.includes('不创建替代会话'), 'Complete cause remains available')
  }
  if (html.startsWith('http://127.0.0.1:')) await win.loadURL(html)
  else await win.loadFile(html)
  win.webContents.debugger.attach('1.3'); await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
  await until('original typed population', () => read('window.cardInteractionScene?.summaryReady&&document.querySelectorAll(".global-focus-main .focus-context").length>=5'))
  if (workingIcon || process.argv.includes('--title-layout')) {
    if (workingIcon) await require('./working-icon-style.cjs').verifyWorkingIcon({ win, read, until, stable, shot, result })
    else await require('./title-layout.cjs').verifyTitleLayout({ win, read, until, stable, shot, row, key, result })
    assert.deepEqual(result.rendererConsole.filter(message => !message.includes('Electron Security Warning')), [])
    result.passed = true
    return
  }
  if (process.argv.includes('--recovery-density')) {
    await verifyRecoveryDensity()
    assert.equal(result.rendererConsole.filter(message => !message.includes('Electron Security Warning')).length, 0, 'No active Renderer errors')
    result.passed = true
    return
  }
  result.before = await read('window.cardInteractionScene.summaryFacts()')
  for (const width of [1200, 620]) for (const appearance of ['dark', 'light']) {
    await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 }); await read('document.activeElement?.blur()'); await key('Escape'); await key('Escape'); await until('reader closed before next presentation', () => read('!document.querySelector(".focus-context-hover")')); win.setContentSize(width, 820); await read(`window.cardInteractionScene.theme(${JSON.stringify(appearance)})`); await pause(250); await stable(); assert.equal(await read('document.querySelectorAll(".focus-context-hover").length'), 0, 'Card overview has no unintended preview')
    const interrupted = await read(`(()=>{const c=document.querySelector(${JSON.stringify(row('offline'))});const footer=c.parentElement.querySelector('[data-focus-card-footer]');const route=footer.querySelector('.focus-context__recovery-route');return{excerpt:c.querySelector('.focus-context__recap')?.textContent,cause:c.querySelector('.focus-context__activity')?.textContent,state:route?.querySelector('[data-focus-state-icon]')?.getAttribute('data-focus-state-icon'),marks:footer.querySelectorAll('[data-focus-state-icon]').length,routeText:route?.textContent,nested:c.parentElement.querySelectorAll('button button').length,time:c.querySelector('.focus-context__identity time')?.dateTime,route:route?.getAttribute('aria-label')}})()`)
    assert.ok(interrupted.excerpt.includes('历史摘录')); assert.equal(interrupted.cause, undefined); assert.equal(interrupted.state, 'interrupted'); assert.equal(interrupted.marks, 1); assert.equal(interrupted.routeText, ''); assert.equal(interrupted.nested, 0); assert.ok(interrupted.time); assert.match(interrupted.route, /^Open session to view recovery options/)
    await shot(`focus-summary-${appearance}-${width}.png`, 'Actual Focus excerpts, activity clocks and compact status in ' + appearance)
    if (appearance === 'dark') {
      const target = width === 1200 ? 'offline' : 'recap-b'
      await read(`document.querySelector(${JSON.stringify(row(target))}).focus()`); await key('ArrowDown')
      await until('original keyboard reader', () => read('!!document.querySelector(".focus-context-hover")'))
      if (target === 'recap-b') {
        const point = await read(`(()=>{const r=document.querySelector('.agent-information-reader__status').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`)
        for (const type of ['mousePressed', 'mouseReleased']) await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 })
        await until('original source details', () => read('!!document.querySelector(".agent-information-reader__metadata .agent-information-reader__source")'))
      }
      const complete = await read('document.querySelector(".focus-context-hover").innerText')
      if (target === 'offline') assert.ok(complete.includes('不创建替代会话'))
      else assert.ok(complete.includes('No current work signal'))
      await shot(`focus-summary-reader-${width}.png`, 'Original keyboard reader gives the complete original cause without selecting an Agent')
      assert.equal((await read('window.cardInteractionScene.summaryFacts()')).selected, result.before.selected)
    }
  }
  await key('Escape'); await key('Escape')
  win.setContentSize(1200, 820)
  await read('window.cardInteractionScene.theme("dark")')
  const workPen = `${row('recap-a')} .semantic-icon-work-pen`
  await until('visible Working pen animates', () => read(`(()=>{const pen=document.querySelector(${JSON.stringify(workPen)});return pen&&getComputedStyle(pen).animationName==='semantic-icon-work-pen'})()`))
  const penFrame = await read(`(()=>{const pen=document.querySelector(${JSON.stringify(workPen)});const animation=pen.getAnimations()[0];animation.pause();animation.currentTime=720;return {name:getComputedStyle(pen).animationName,transform:getComputedStyle(pen).transform}})()`)
  assert.notEqual(penFrame.transform, 'none')
  result.penFrame = penFrame
  await shot('focus-working-motion.png', 'Working pen during a confirmed work animation', false)
  await read('window.cardInteractionScene.showFocus(false)')
  await until('hidden Focus stops the original Working animation', () => read(`!document.querySelector(${JSON.stringify(workPen)})`))
  await read('window.cardInteractionScene.showFocus(true)')
  await until('original Working animation resumes on return', () => read(`!!document.querySelector(${JSON.stringify(workPen)})`))
  await read(`document.querySelector(${JSON.stringify(row('offline'))}).focus()`); await key('ArrowDown')
  await until('intermediate reader frame', () => read('!!document.querySelector(".focus-context-hover")'))
  const readerFrame = await read(`(()=>{const preview=document.querySelector('.focus-context-hover');const animation=preview.getAnimations().find(a=>a.animationName==='focus-context-hover-enter');if(!animation)return null;animation.pause();animation.currentTime=54;return {name:animation.animationName,opacity:getComputedStyle(preview).opacity,transform:getComputedStyle(preview).transform}})()`)
  assert.ok(readerFrame && Number(readerFrame.opacity) > 0 && Number(readerFrame.opacity) < 1)
  result.readerFrame = readerFrame
  await shot('focus-reader-motion.png', 'Reader during the anchored entrance transition', false)
  await key('Escape'); await key('Escape')
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await stable()
  assert.equal(await read(`getComputedStyle(document.querySelector(${JSON.stringify(workPen)})).animationName`), 'none')
  await shot('focus-reduced-motion.png', 'Reduced-motion Focus scan with the same status and time')
  await key('Escape')
  const point = await read(`(()=>{const e=document.querySelector(${JSON.stringify(row('recap-b'))}),r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`)
  for (const type of ['mousePressed', 'mouseReleased']) await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 })
  await until('original exact-SID card selection', () => read('window.cardInteractionScene.summaryFacts().selected==="recap-b"'))
  result.after = await read('window.cardInteractionScene.summaryFacts()'); assert.deepEqual(result.after.sessions, result.before.sessions); assert.equal(result.after.draft, result.before.draft); assert.equal(result.after.sessionRefsPreserved, true); assert.equal(result.after.timelineRefsPreserved, true)
  const transport = await read('window.cardInteractionScene.facts()'); result.transport = { reads: transport.reads, controls: transport.controls, clipboard: transport.clipboard }; assert.deepEqual(result.transport.controls, { stop: 0, resume: 0, launchAgent: 0, write: 0, interrupt: 0 })
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 })
  await read('document.activeElement?.blur(); window.cardInteractionScene.crowded()')
  win.setContentSize(620, 820)
  await until('remote card and actual Goal action', () => read(`Boolean(document.querySelector(${JSON.stringify(row('remote-summary'))})?.parentElement.querySelector('.focus-goal__trigger'))`))
  await read(`document.querySelector(${JSON.stringify(row('remote-summary'))}).scrollIntoView({ block: 'center' })`)
  await shot('focus-crowded-remote.png', 'Narrow card with a long name, execution device, Goal action and activity age')
  assert.equal(result.rendererConsole.filter(message => !message.includes('Electron Security Warning')).length, 0, 'No active Renderer errors')
  result.passed = true
} catch (error) { result.failure = { name: error.name, message: error.message, stack: error.stack }; if (win && !win.isDestroyed()) await fs.writeFile(path.join(evidence, 'failure.png'), (await win.webContents.capturePage()).toPNG()) }
finally { await fs.writeFile(path.join(evidence, 'actual.json'), JSON.stringify(result, null, 2) + '\n'); if (win && !win.isDestroyed()) win.destroy(); app.exit(result.passed ? 0 : 1) } })
