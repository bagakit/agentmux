const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { app, BrowserWindow } = require('electron')
const { nativeRendererInput } = require('../settings-connections/native-input.cjs')
const [html, privateRoot, evidence] = process.argv.slice(2)
app.commandLine.appendSwitch('force-device-scale-factor', '1')
app.setPath('userData', path.join(privateRoot, 'user-data'))
app.setPath('sessionData', path.join(privateRoot, 'session-data'))
const result = { passed: false, frames: [], interactions: [], boundary: 'Actual SurfaceSwitch and Human Context and production CSS with controlled typed device/application/original-request DTOs. No user App, device authorization, tenant sign-in, platform HTTP or Runtime claim.' }
let win
app.whenReady().then(async () => {
  try {
    win = new BrowserWindow({ width: 1380, height: 940, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } })
    await win.loadFile(html)
    const { read, until, settle, click } = nativeRendererInput(win, result.interactions, '')
    const launcher = '[aria-label="Human Context"]'
    const button = name => 'js:[...document.querySelectorAll(".human-context-dialog button")].find(b=>b.textContent.trim()===' + JSON.stringify(name) + ')'
    await until('window.inboxProof && document.querySelector(' + JSON.stringify(launcher) + ')')
    await read('window.__connectionsTrustedEvents=[];for(const type of ["click","keydown","input"])document.addEventListener(type,event=>window.__connectionsTrustedEvents.push({type,trusted:event.isTrusted}),true)')
    win.showInactive(); win.focus(); win.webContents.focus()
    await until('document.hasFocus()')
    assert.deepEqual(await read('window.inboxProof.calls'), [])
    for (const width of [1360, 480]) {
      win.setContentSize(width, 890)
      await until('innerWidth===' + width)
      await read('window.inboxProof.reset()')
      async function capture(name) {
        for (const theme of ['dark', 'light']) {
          await read('window.inboxProof.theme("' + theme + '")')
          await until('[...document.querySelectorAll(".human-connector-icon img")].every(img => img.complete && img.naturalWidth > 0)')
          await settle()
          const file = name + '-' + theme + '-' + width + '.png'
          fs.writeFileSync(path.join(evidence, file), (await win.webContents.capturePage()).toPNG())
          result.frames.push(file)
        }
      }
      await capture('footer')
      await click(launcher)
      await until('document.querySelectorAll(".hi-row").length===4')
      await capture('conversations')
      await click('.hi-row')
      await until('document.querySelector(".hi-hook summary")')
      await click('.hi-hook summary')
      await capture('timeline')
      await click(button('Hook matches'))
      assert.equal(await read('document.querySelectorAll(".hi-message").length'), 1)
      await capture('matches')
      if (width < 720) await click('[aria-label="Back to conversations"]')
      await click('.hi-find')
      await until('document.querySelector(\'[data-connector-instance="feishu:file"]\')')
      await click('[data-connector-type="human-slack"]')
      await until('document.querySelector(".context-account-picker")?.textContent.includes("Looking for saved accounts")')
      await capture('delayed')
      await click(button('Change account'))
      await until('document.querySelector(\'[data-connector-instance="feishu:file"]\')')
      await click('[data-connector-instance="feishu:file"]')
      await capture('account')
      await click(button('Check account'))
      await click(button('Browse conversations'))
      await until('document.querySelector(".inbox-find [role=option]")')
      await capture('directory')
      await click('.inbox-find [role=option]')
      await capture('collect')
      await click(button('Save and collect'))
      await until('document.querySelector(".hi-log")?.textContent.includes("First import")')
      await capture('collected')
      const calls = await read('window.inboxProof.calls')
      // Directory, one outstanding unconfirmed platform, then a fresh directory. No fourth read for the file.
      assert.equal(calls.filter(method => method === 'context.accounts').length, 3 + 1 + 3)
      assert.deepEqual(calls.filter(method => /^(context\.collect|context\.source)$/.test(method)), ['context.source', 'context.collect'])
      await click('[aria-label="Close Human Context"]')
      await until('!document.querySelector(".human-context-dialog")')
    }
    assert.deepEqual(await read('window.inboxProof.errors'), [])
    result.passed = true
  } catch (error) {
    result.failure = { name: error.name, message: error.message, stack: error.stack }
    if (win && !win.isDestroyed()) fs.writeFileSync(path.join(evidence, 'failure.png'), (await win.webContents.capturePage()).toPNG())
  } finally {
    fs.writeFileSync(path.join(evidence, 'render.json'), JSON.stringify(result, null, 2))
    win?.destroy(); app.exit(result.passed ? 0 : 1)
  }
})
