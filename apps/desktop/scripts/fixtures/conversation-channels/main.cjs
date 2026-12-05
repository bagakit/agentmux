const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { app, BrowserWindow } = require('electron')
const { nativeRendererInput } = require('../settings-connections/native-input.cjs')
const [html, privateRoot, evidence] = process.argv.slice(2)
app.commandLine.appendSwitch('force-device-scale-factor', '1')
app.setPath('userData', path.join(privateRoot, 'user-data'))
app.setPath('sessionData', path.join(privateRoot, 'session-data'))
const result = { passed: false, frames: [], interactions: [], boundary: 'Actual SettingsPanel and production CSS with controlled typed device/application/original-request DTOs. No user App, device authorization, tenant sign-in, platform HTTP or Runtime claim.' }
let win
app.whenReady().then(async () => {
  try {
    win = new BrowserWindow({ width: 1380, height: 940, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } })
    await win.loadFile(html)
    const { read, until, settle, click } = nativeRendererInput(win, result.interactions, '')
    await until('window.conversationChannelsProof?.ready && document.querySelector("[data-settings-overview]")')
    await read('window.__connectionsTrustedEvents=[];for(const type of ["click","keydown","input"])document.addEventListener(type,event=>window.__connectionsTrustedEvents.push({type,trusted:event.isTrusted,key:event.key}),true)')
    async function capture(name) {
      await settle()
      const file = name + '.png'
      fs.writeFileSync(path.join(evidence, file), (await win.webContents.capturePage()).toPNG())
      result.frames.push(file)
    }
    async function navigate(id, narrow) {
      if (narrow) {
        await click('[aria-label="Settings section"]')
        await until('document.querySelector("[role=menu]")')
        await click('[role=menuitemradio][data-settings-target="' + id + '"]')
      } else await click('nav [data-settings-target="' + id + '"]')
      await until('document.querySelector("[data-settings-pane=' + id + ']:not([hidden])")')
    }
    win.showInactive(); win.focus(); win.webContents.focus()
    await until('document.hasFocus()')
    await capture('overview-wide')
    await read('document.querySelector("[data-settings-overview] [data-settings-group=connectors]").scrollIntoView({block:"center"})')
    await capture('overview-connectors')
    for (const width of [1380, 520]) {
      win.setContentSize(width, 940); await until('innerWidth===' + width)
      const narrow = width === 520
      const beforeConversation = await read('window.conversationChannelsProof.calls.filter(call=>call.method.startsWith("device.")).length')
      await navigate('inapp-conversation', narrow)
      assert.equal(await read('window.conversationChannelsProof.calls.filter(call=>call.method.startsWith("device.")).length'), beforeConversation, 'Conversation navigation does not observe devices')
      if (!narrow) {
        await read('document.querySelector("[data-settings-field=input-preferences] button").scrollIntoView({block:"center"})')
        await settle()
        await click('js:[...document.querySelectorAll("[data-settings-pane=inapp-conversation] button")].find(node=>node.textContent==="Open User Input")')
        await until('document.querySelector("[data-settings-pane=message-tool]:not([hidden]) [data-message-tool-settings]")')
        await navigate('inapp-conversation', false)
      }
      await read('document.querySelector("[data-settings-pane=inapp-conversation] .conversation-settings").scrollIntoView({block:"start"})')
      await capture('conversation-' + (narrow ? 'narrow' : 'wide'))
      const suffix = narrow ? 'narrow' : 'wide'
      for (const page of ['automation', 'automation-hooks', 'automation-progress', 'automation-continuation', 'automation-check-in']) {
        await navigate(page, narrow)
        if (page === 'automation-hooks') {
          const control = '[data-settings-pane=automation-hooks] [role=switch]'
          await until('document.querySelector("' + control + '")')
          if (!narrow) await click(control)
          await until('document.querySelector("' + control + '")?.checked')
        }
        await capture(page + '-' + suffix)
      }
      const checks = await read('window.conversationChannelsProof.calls.filter(call=>call.method==="context.account").length')
      await navigate('human-lark', narrow)
      assert.equal(await read('window.conversationChannelsProof.calls.filter(call=>call.method==="context.account").length'), checks)
      await click('[data-settings-pane=human-lark] .context-line button')
      await until('document.querySelector("[data-settings-pane=human-lark] [role=status] code")')
      await capture('human-lark-' + suffix)
      if (narrow) {
        await click('[aria-label="Settings section"]')
        await until('document.querySelector("[role=menuitemradio][data-settings-target=human-lark]")')
        await read('document.querySelector("[role=menuitemradio][data-settings-target=human-lark]").scrollIntoView({block:"center"})')
        await capture('connector-picker')
        await click('[role=menuitemradio][data-settings-target=human-lark]')
      }
      for (const page of ['context-access', 'context-sources', 'context-subscriptions']) {
        await navigate(page, narrow)
        await until('document.querySelector("[data-settings-pane=' + page + '] .context-settings li")')
        if (page === 'context-access') {
          await click('[data-settings-pane=context-access] fieldset button')
          await until('document.querySelector("[data-settings-pane=context-access] fieldset input")')
        }
        await capture(page + '-' + suffix)
      }
      await navigate('mobile', narrow)
      await until('window.conversationChannelsProof.calls.some(call=>call.method==="device.ls")')
      assert.equal(await read('window.conversationChannelsProof.calls.some(call=>call.method==="device.link")'), width !== 1380)
      if (width === 1380) await click('js:[...document.querySelectorAll("[data-settings-pane=mobile] button")].find(node=>node.textContent.includes("Copy connection link"))')
      await capture('mobile-' + (narrow ? 'narrow' : 'wide'))
      await navigate('lark', narrow)
      await until('document.querySelector("[data-connection=preview-bot]")')
      await capture('lark-' + (narrow ? 'narrow' : 'wide'))
      if (width === 1380) {
        await click('[data-enrollment-new]')
        await click('.connector-enrollment__history summary')
        await click('[data-enrollment-history="original-preview-setup"]')
        await until('document.querySelector("[data-enrollment-stage=unknown]")')
        await capture('lark-original-unknown')
        await click('[data-enrollment-inspect]')
        await until('window.conversationChannelsProof.calls.some(call=>call.method==="connection.enrollment.inspect")')
        await click('.connector-back')
      }
    }
    const facts = await read('({calls:window.conversationChannelsProof.calls,errors:window.conversationChannelsProof.errors})')
    assert.deepEqual(facts.errors, [])
    assert.equal(facts.calls.filter(call => call.method === 'automation.hook').length, 1)
    assert.equal(facts.calls.filter(call => call.method === 'device.link').length, 1)
    assert.equal(facts.calls.some(call => /(?:begin|advance|configure|revoke)$/u.test(call.method)), false, 'Navigation and original inspection create no new side effects')
    result.facts = facts; result.passed = true
  } catch (error) {
    result.failure = { name: error.name, message: error.message, stack: error.stack }
    if (win && !win.isDestroyed()) fs.writeFileSync(path.join(evidence, 'failure.png'), (await win.webContents.capturePage()).toPNG())
  } finally {
    fs.writeFileSync(path.join(evidence, 'render.json'), JSON.stringify(result, null, 2))
    win?.destroy(); app.exit(result.passed ? 0 : 1)
  }
})
