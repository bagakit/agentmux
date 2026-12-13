const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { app, BrowserWindow } = require('electron')
const [html, privateRoot, evidence, phase] = process.argv.slice(2)
const paths = { home: 'home', appData: 'app-data', userData: 'user-data', sessionData: 'session-data' }
for (const [key, directory] of Object.entries(paths)) {
  const fullPath = path.join(privateRoot, directory)
  app.setPath(key, fullPath)
  assert.equal(app.getPath(key), fullPath)
}
const result = { phase, pid: process.pid, passed: false, frames: [], warnings: [] }
const hour = 3600000
let win
app.whenReady().then(async () => {
  try {
    const { fixtureTime } = await import('../../lib/fixture-values.mjs')
    const step = ['seed', 'restore', 'follow'].indexOf(phase)
    assert.ok(step >= 0)
    const now = fixtureTime((36 + step) * hour), anchor = fixtureTime(32 * hour), visit = anchor - hour
    const date = instant => new Date(instant).toISOString().slice(0, 16)
    result.now = now
    win = new BrowserWindow({ width: 1440, height: 960, useContentSize: true, show: false,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } })
    const contents = win.webContents
    contents.on('console-message', event => { if (['warning', 'error'].includes(event.level)) result.warnings.push(event.message.slice(0, 1000)) })
    const read = expression => contents.executeJavaScript(expression)
    const settle = () => read('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    const click = async label => {
      const point = await read(`(() => {
        const button = document.querySelector(${JSON.stringify('[aria-label="' + label + '"]')})
        const box = button.getBoundingClientRect(), x = box.x + box.width / 2, y = box.y + box.height / 2
        if (!button.contains(document.elementFromPoint(x, y))) throw new Error('Control is obscured')
        return { x, y }
      })()`)
      for (const type of ['mousePressed', 'mouseReleased']) {
        await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 })
      }
      await settle()
    }
    const check = async (hours, fixed) => {
      const facts = await read('timelineRestart.facts()'), instant = fixed ?? now
      assert.deepEqual(facts.errors, [])
      assert.deepEqual(facts.controls, [])
      assert.deepEqual(facts.choice, { hours, anchor: fixed })
      assert.equal(facts.hours, String(hours))
      assert.equal(facts.following, String(fixed === null))
      assert.equal(facts.date, date(instant))
      assert.equal(facts.start, instant - hours * hour * 3 / 4)
      assert.equal(facts.end, instant + hours * hour / 4)
      const { workspace, history, session, control, pane, draft } = facts.identity
      assert.equal(workspace, 'history-project')
      assert.equal(control.agentSessionId, session)
      assert.deepEqual(facts.startup, [{ control, workspacePath: history[0].identity.workspacePath, request: { trigger: 'startup' } }])
      assert.ok(control.run.runId)
      assert.equal(pane.fixtureSession, session)
      assert.equal(pane.ownerTab, 'history-tab')
      assert.equal(pane.ownerRegion, 'history-region')
      assert.equal(draft, 'Retain the unsent review')
      assert.ok(history.some(entry => entry.focusedAt === visit && entry.sessionId === session))
      if (hours === 12) assert.ok(facts.visible.includes(visit), 'Original visit still rendered in the restored window')
      return facts
    }
    const frame = async label => {
      const file = label + '.png'
      // A hidden window's surface can still hold the frame before the input event.
      // Request a fresh compositor frame after the restored range is laid out.
      await settle()
      const { data } = await contents.debugger.sendCommand('Page.captureScreenshot', { format: 'png', fromSurface: true })
      await fs.writeFile(path.join(evidence, file), Buffer.from(data, 'base64'))
      result.frames.push({ label, file })
    }
    await win.loadFile(html, { query: { phase, now: String(now), visit: String(visit) } })
    result.rendererPid = contents.getOSProcessId()
    contents.debugger.attach('1.3')
    const end = Date.now() + 15000
    while (!await read('window.timelineRestart?.ready()')) {
      if (Date.now() > end) throw new Error('Original workface did not mount')
      await new Promise(done => setTimeout(done, 80))
    }
    await settle()
    result.seedCount = await read('timelineRestart.seedCount')
    result.before = await check(step ? 12 : 4, phase === 'restore' ? anchor : null)
    if (step) assert.deepEqual(await read('timelineRestart.initial'), result.before.choice)
    if (phase === 'seed') {
      for (let index = 0; index < 3; index++) await click('Zoom out Focus timeline')
      await frame('seed-noon')
      await read(`(() => {
        const input = document.querySelector('.recent-focus input[type=datetime-local]')
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '${date(anchor)}')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })()`)
      await settle()
    } else if (phase === 'restore') {
      await frame('restored-fixed')
      await click('Return to current focus window')
    }
    result.after = await check(12, phase === 'seed' ? anchor : null)
    assert.deepEqual(result.after.identity, result.before.identity)
    await frame(['seed-fixed', 'returned-now', 'restored-now'][step])
    result.saved = await read('timelineRestart.flush()')
    assert.deepEqual(result.saved, result.after.choice)
    contents.session.flushStorageData()
    result.passed = true
  } catch (error) {
    result.failure = { message: error.message, stack: error.stack }
    if (win && !win.isDestroyed()) {
      result.current = await win.webContents.executeJavaScript('({facts:window.timelineRestart?.facts(),body:document.body.innerText.slice(0,600)})').catch(() => null)
      await fs.writeFile(path.join(evidence, phase + '-failure.png'), (await win.webContents.capturePage()).toPNG())
    }
  } finally {
    await fs.writeFile(path.join(evidence, phase + '.json'), JSON.stringify(result, null, 2) + '\n')
    if (result.passed) app.quit()
    else app.exit(1)
  }
})
