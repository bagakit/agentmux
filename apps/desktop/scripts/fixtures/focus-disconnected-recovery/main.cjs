const assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path')
const { app, BrowserWindow } = require('electron')
const [html, privateRoot, evidence, mode] = process.argv.slice(2)
app.setPath('userData', path.join(privateRoot, 'user-data')); app.setPath('sessionData', path.join(privateRoot, 'session-data'))
let win; const result = { passed: false, frames: [], errors: [], boundary: 'Actual GlobalFocusSurface/Store/projection/card/common menu/SessionStop/navigation/CSS. Typed preview transport; PTY/editor paint isolated. No user App, true Runtime/PID, original user Stop, native restart or installation proof.' }
app.whenReady().then(async () => { try {
  win = new BrowserWindow({ width: 1200, height: 820, useContentSize: true, show: false, webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } })
  win.webContents.on('console-message', (_event, level, message) => { if (level >= 2) result.errors.push(message) })
  await win.loadFile(html)
  const read = js => win.webContents.executeJavaScript(js, true)
  const until = async (name, js) => { const end = Date.now() + 12000; while (Date.now() < end) { if (await read(js)) return; await new Promise(resolve => setTimeout(resolve, 40)) } throw Error('Unconfirmed scene: ' + name) }
  const click = async selector => { await until(selector, `Boolean(document.querySelector(${JSON.stringify(selector)}))`); await read(`document.querySelector(${JSON.stringify(selector)}).click()`) }
  const shot = async file => {
    await read('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    await win.webContents.capturePage()
    const frame = await win.webContents.capturePage()
    await fs.writeFile(path.join(evidence, file), frame.toPNG())
    result.frames.push({ file, width: await read('innerWidth') })
  }
  const openStop = async () => {
    await read(`(()=>{const node=document.querySelector('button[data-session-id="original-retained"]');node.focus();node.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:120,clientY:160}))})()`)
    await until('common original Stop menu', `[...document.querySelectorAll('[role="menuitem"]')].some(node=>node.textContent==='Stop Agent')`)
    await read(`[...document.querySelectorAll('[role="menuitem"]')].find(node=>node.textContent==='Stop Agent').click()`)
    await until('original Stop confirmation', `Boolean(document.querySelector('[role="dialog"]'))`)
  }
  if (mode === 'resume-marks') {
    await until('original Focus ready', 'window.recoveryProof?.ready')
    win.setContentSize(1200, 820)
    await read('window.recoveryProof.showResumeMarks("cards")')
    await until('original result and idle keep separate pending recovery marks', `document.querySelector('button[data-session-id="saved-result"]')?.dataset.bucket === 'results' &&
      document.querySelector('button[data-session-id="saved-idle"]')?.dataset.bucket === 'idle' && document.querySelectorAll('[data-recovery="pending"]').length >= 2`)
    await shot('pending-resume-cards-wide.png')
    win.setContentSize(480, 760)
    await read('window.recoveryProof.showResumeMarks("list")')
    await until('compact Result row shows its own pending mark', `Boolean(document.querySelector('button[data-session-id="saved-result"] [data-recovery="pending"]'))`)
    await until('the List view selector is painted', `[...document.querySelectorAll('button[aria-pressed="true"]')].some(node => node.textContent.trim() === 'List')`)
    await shot('pending-resume-list-narrow.png')
    const mark = 'button[data-session-id="saved-result"] [data-recovery="pending"]'
    const point = await read(`(() => { const rect = document.querySelector(${JSON.stringify(mark)}).getBoundingClientRect()
      return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) } })()`)
    win.webContents.sendInputEvent({ type: 'mouseMove', ...point })
    const hasPrompt = `[...document.querySelectorAll('[role="tooltip"]')].some(node => node.textContent.includes('Pending resume') && node.textContent.includes('confirmed idle window has expired'))`
    await until('hover explains the original pending decision', hasPrompt)
    await shot('pending-resume-list-hover.png')
    await read(`document.querySelector('button[data-session-id="saved-result"]').blur()`)
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
    await until('the keyboard can dismiss the tooltip', `!(${hasPrompt})`)
    win.webContents.sendInputEvent({ type: 'mouseMove', x: 2, y: 2 })
    await read(`document.querySelector('button[data-bucket="working"][data-session-id]').focus()`)
    const debuggerApi = win.webContents.debugger
    debuggerApi.attach('1.3')
    await debuggerApi.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
    await debuggerApi.sendCommand('Input.dispatchKeyEvent', {
      type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40
    })
    try { await until('keyboard focus exposes the same reason', hasPrompt) } catch (error) {
      result.keyboard = await read(`({ active: document.activeElement?.outerHTML.slice(0, 400),
        documentFocused: document.hasFocus(), focusVisible: document.activeElement?.matches(':focus-visible'),
        tooltips: [...document.querySelectorAll('[role="tooltip"]')].map(node => node.textContent) })`)
      throw error
    } finally {
      debuggerApi.detach()
    }
    result.passed = true
    return
  }
  await until('retained Session ready', `window.recoveryProof?.ready&&Boolean(document.querySelector('[data-focus-open-placeless]'))`)
  await shot('exited-placeless-wide.png')
  await click('[data-focus-open-placeless]')
  await until('original Session view opened', `window.recoveryProof.facts().regions.some(region=>region.sessionId==='original-retained')`)
  result.opened = await read('window.recoveryProof.facts()')
  assert.equal(result.opened.calls.length, 0); assert.ok(result.opened.draftsKept)
  assert.ok(result.opened.regions.every(region => region.sessionId === 'original-retained'))
  await read('window.recoveryProof.reset(false)'); await until('reset exact retained view', `Boolean(document.querySelector('[data-focus-open-placeless]'))`)
  await openStop(); await until('exited close intent', `Boolean(document.querySelector('[data-confirm-label="Close Agent"]'))`)
  await shot('exited-close-wide.png')
  await click('[data-confirm-label="Close Agent"]'); await until('persistent original continuation', `Boolean(document.querySelector('[data-confirm-label="Continue Stop"]'))`)
  win.setContentSize(420, 760); await shot('exited-stop-unconfirmed-narrow.png')
  await click('[data-confirm-label="Continue Stop"]'); await until('original Stop completed', `!document.querySelector('[role="dialog"]')`)
  await read('window.recoveryProof.reset(true)'); await until('unknown exact retained view', `document.querySelector('.focus-location-recovery')?.textContent.includes('current Run state is unknown')`)
  await openStop(); await until('unknown preserves Stop', `Boolean(document.querySelector('[data-confirm-label="Stop Agent"]'))`)
  await click('[data-confirm-label="Stop Agent"]'); await until('unknown continuation', `Boolean(document.querySelector('[data-confirm-label="Continue Stop"]'))`)
  const text = await read(`document.querySelector('[role="dialog"]').textContent`)
  assert.ok(text.includes('current state is unknown')); assert.ok(!text.includes('Current Run: exited'))
  await shot('unknown-stop-unconfirmed-narrow.png')
  await click('.confirmation-dialog__cancel'); await until('explicit observer dismissal', `!document.querySelector('[role="dialog"]')`)
  result.after = await read('window.recoveryProof.facts()'); assert.equal(result.after.calls.length, 3)
  assert.ok(result.after.calls.every(control => control.hostId === 'local' && control.agentSessionId === 'original-retained' && control.run.runId === 'original-exited-run'))
  assert.deepEqual(result.after.controlEffects, { resume: 0, launchAgent: 0, write: 0, interrupt: 0 }); assert.ok(result.after.draftsKept)
  result.passed = true
} catch(error) { result.failure = { message: error.message, stack: error.stack }; if (win && !win.isDestroyed()) await fs.writeFile(path.join(evidence, 'failure.png'), (await win.webContents.capturePage()).toPNG()) }
finally { await fs.writeFile(path.join(evidence, 'actual.json'), JSON.stringify(result, null, 2)+'\n'); if (win && !win.isDestroyed()) win.destroy(); app.exit(result.passed ? 0 : 1) } })
