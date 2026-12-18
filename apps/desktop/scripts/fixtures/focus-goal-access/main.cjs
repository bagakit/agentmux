const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { setTimeout: pause } = require('node:timers/promises')
const { app, BrowserWindow } = require('electron')

const [html, temporary, evidence] = process.argv.slice(2)
const paths = { home: process.env.HOME, appData: join(temporary, 'app-data'), userData: process.env.AGENTMUX_DESKTOP_USER_DATA,
  sessionData: join(temporary, 'session-data') }
for (const [name, directory] of Object.entries(paths)) {
  mkdirSync(directory, { recursive: true })
  app.setPath(name, directory)
  assert.equal(app.getPath(name), directory)
}
if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
const result = { paths, pid: process.pid, frames: [], actions: [] }
const expected = {
  staging: 'Marked done · Needs closeout', legacy: 'Closed · Historical Goal',
  reports: 'Accepted · Finished · Historical Goal', rollout: 'Cancelled · Historical Goal'
}
let win
app.whenReady().then(async () => {
  win = new BrowserWindow({ show: false, width: 1200, height: 900, useContentSize: true,
    webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } })
  const contents = win.webContents
  contents.on('console-message', details => { if (details.level === 'error') console.error(details.message) })
  contents.on('render-process-gone', (_event, details) => console.error(details))
  const send = (method, params) => contents.debugger.sendCommand(method, params)
  const read = code => contents.executeJavaScript(code)
  const until = async expression => {
    const deadline = Date.now() + 10000
    while (!await read(expression)) {
      if (Date.now() >= deadline) throw Error(`Missing ${expression}`)
      await pause(40)
    }
  }
  const key = async (name, code) => {
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code })
    result.actions.push(name)
  }
  const pointer = async (expression, click = false) => {
    await until(`Boolean(${expression})`)
    const point = await read(`(() => {
      const node = ${expression}
      const bounds = node.getBoundingClientRect()
      const left = bounds.left + bounds.width / 2, top = bounds.top + bounds.height / 2
      if (!node.contains(document.elementFromPoint(left, top))) throw Error('Control covered ' + node.outerHTML.slice(0, 140))
      return { x: left, y: top }
    })()`)
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
    if (click) for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, ...point })
    result.actions.push({ expression, click, point })
  }
  const capture = async (surface, selector, theme) => {
    await until(`document.querySelectorAll('${selector} [data-goal-id]').length === 4`)
    await read('document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))')
    await pause(240)
    const facts = await read(`(() => {
      const panel = document.querySelector('${selector}')
      const rows = [...panel.querySelectorAll('[data-goal-id]')].map(row => {
        const label = row.querySelector('small')
        const bounds = label.getBoundingClientRect()
        const visible = bounds.width > 0 && bounds.height > 0 && bounds.top >= 0 && bounds.bottom <= innerHeight &&
          bounds.left >= 0 && bounds.right <= innerWidth && label.scrollWidth <= label.clientWidth + 1 &&
          row.contains(document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2))
        return { id: row.dataset.goalId, text: label.innerText, visible, role: row.querySelector('[data-goal-roles]').innerText }
      })
      return { width: innerWidth, height: innerHeight, theme: document.documentElement.dataset.appearance, rows, preserved: window.focusGoals.preserved() }
    })()`)
    const file = `${surface}-${theme}.png`
    const bytes = (await contents.capturePage({ stayHidden: true, stayAwake: true })).toPNG()
    writeFileSync(join(evidence, file), bytes)
    result.frames.push({ file, sha256: createHash('sha256').update(bytes).digest('hex'), ...facts })
    assert.equal(facts.theme, theme)
    assert.equal(facts.preserved, true)
    assert.deepEqual(Object.fromEntries(facts.rows.map(row => [row.id, row.text])), expected)
    assert.ok(facts.rows.every(row => row.visible && row.role === 'Discussion'), JSON.stringify(facts.rows))
  }
  for (const [theme, width] of [['dark', 1200], ['light', 760]]) {
    win.setContentSize(width, 900)
    await win.loadFile(html)
    result.actions.push({ loaded: theme, width })
    if (!contents.debugger.isAttached()) contents.debugger.attach()
    await send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await until('Boolean(window.focusGoals && document.querySelector(".focus-goal__trigger"))')
    await read(`void window.focusGoals.theme('${theme}')`)
    await pause(250)
    await pointer('document.querySelector(".focus-goal__trigger")')
    await capture('menu', '.focus-goal__menu', theme)
    await key('Escape', 27)
    await until('!document.querySelector(".focus-goal__menu")')
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 })
    await read(`document.querySelector('.focus-context[data-session-id="release"]').focus()`)
    await key('ArrowDown', 40)
    await until('Boolean(document.querySelector(".agent-information-reader__facts"))')
    await pause(240)
    await pointer('document.querySelector(".agent-information-reader__facts")', true)
    await pointer('[...document.querySelectorAll(".agent-information-details__tabs button")].find(button => button.textContent === "Goals")', true)
    await capture('profile', '.agent-information-relations__goals', theme)
  }
}).catch(async error => {
  result.failure = error.stack
  if (win && !win.isDestroyed()) writeFileSync(join(evidence, 'failure.png'), (await win.webContents.capturePage()).toPNG())
}).finally(() => {
  writeFileSync(join(evidence, 'actual.json'), JSON.stringify(result, null, 2))
  if (win && !win.isDestroyed()) win.destroy()
  app.exit(result.failure ? 1 : 0)
})
