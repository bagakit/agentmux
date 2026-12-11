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
    const { read, until, settle, click, type } = nativeRendererInput(win, result.interactions, '')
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
          const reads = 'window.conversationChannelsProof.calls.filter(c=>/^(automation|context)\\./.test(c.method)).length'
          const before = await read(reads)
          const preview = '.hook-source:first-child .hook-preview'
          for (const [i, name, outcome] of [
            [1, 'group', '240 characters'], [2, 'mention', 'Mote main conversation'], [3, 'direct', 'Existing internal Thread']
          ]) {
            await click(preview + ' button:nth-child(' + i + ')')
            await until('document.querySelector("' + preview + ' [role=status]").textContent.includes("' + outcome + '")')
            await read('document.querySelector(".hook-source").scrollIntoView({block:"start"})')
            await capture('automation-preview-' + name + '-' + suffix)
            if (name === 'group') {
              await read('window.conversationChannelsProof.theme("light")')
              await capture('automation-preview-light-' + suffix)
              await read('window.conversationChannelsProof.theme("dark")')
            }
          }
          await click(preview + ' button:first-child')
          await read('document.querySelector(".hook-source:last-child").scrollIntoView({block:"start"})')
          await until('document.querySelector(".hook-source:last-child .hook-preview [role=status]").textContent.includes("Receiving is off")')
          await capture('automation-preview-off-' + suffix)
          assert.equal(await read(reads), before, 'Examples only change the preview')
          if (!narrow) await click(control)
          await until('document.querySelector("' + control + '")?.checked')
          const manage = '[data-settings-pane=automation-hooks] [aria-label^="Allow Main"]'
          for (const state of [true, false]) {
            await until('document.querySelector(`' + manage + '`)?.checked === ' + state)
            await read('document.querySelector(`' + manage + '`).scrollIntoView({block:"center"})')
            await capture('automation-delegation-' + (state ? 'on-' : 'off-') + suffix)
            await click(manage)
          }
          await until('document.querySelector(`' + manage + '`)?.checked')
          const direct = '[aria-label="Edit Direct messages"]'
          const address = '[aria-label="Hook destination ID"]'
          if (!await read('!!document.querySelector(`' + address + '`)')) await click(direct)
          await read('document.querySelector(`' + address + '`).scrollIntoView({block:"center"})')
          await capture('automation-target-' + suffix)
          await click('js:[...document.querySelector(`' + address + '`).closest("fieldset").querySelectorAll("button")].find(b=>b.textContent==="Cancel")')
          const edit = '[aria-label="Edit Group messages"]'
          if (!await read('!!document.querySelector(".hook-rule fieldset")')) await click(edit)
          await until('document.querySelector(".hook-rule textarea")?.value.includes("Summarize")')
          await read('document.querySelector(".hook-rule fieldset").scrollIntoView({block:"center"})')
        }
        await capture(page + '-' + suffix)
      }
      const button = (pane, text) => 'js:[...document.querySelectorAll("[data-settings-pane=' + pane + '] button")].find(b => b.textContent === "' + text + '")'
      const theme = mode => read('window.conversationChannelsProof.theme("' + mode + '")')
      for (const page of ['human-lark', 'human-lark-cli', 'human-slack', 'context-sources', 'context-access', 'context-subscriptions', 'context-sharing']) {
        const checks = await read('window.conversationChannelsProof.calls.filter(call=>call.method==="context.account").length')
        if (page.startsWith('human-')) {
          await navigate('human-connectors', narrow)
          await until('document.querySelector("[data-settings-pane=human-connectors] [data-connector-instance]")')
          if (page === 'human-lark') {
            await capture('human-directory-' + suffix)
            await theme('light')
            await capture('human-directory-light-' + suffix)
            await theme('dark')
          }
          if (page === 'human-lark-cli') await read('window.conversationChannelsProof.requireCliSetup()')
          await click('[data-settings-pane=human-connectors] [data-connector-type=' + page + ']')
        } else await navigate(page, narrow)
        assert.equal(await read('window.conversationChannelsProof.calls.filter(call=>call.method==="context.account").length'), checks)
        const panel = '[data-settings-pane=' + page + ']'
        if (page.startsWith('human-') || page === 'context-sources')
          await read('document.querySelector("' + panel + ' .context-scene img").decode()')
        if (page.startsWith('human-')) {
          if (page === 'human-lark') {
            for (const location of ['default', 'custom']) {
              await read('window.conversationChannelsProof.requireAccountSetup("' + location + '")')
              await click(button(page, 'Check token file'))
              await until('document.querySelector("' + panel + ' [role=alert]")')
              if (location === 'default') await click(panel + ' .human-token-note summary')
              assert.equal(await read('!!document.querySelector("' + panel + ' input[type=password]")'), location === 'default')
              await capture('account-' + location + '-' + suffix)
            }
            await click(button(page, 'Check again'))
          } else if (page === 'human-lark-cli') {
            await until('!!document.querySelector("' + panel + ' [role=alert]")')
            await click(panel + ' .human-setup-help summary')
            await capture('account-cli-setup-' + suffix)
            await click(button(page, 'Refresh profiles'))
            await until('!!document.querySelector("' + panel + ' select")')
            assert.equal(await read('!!document.querySelector("' + panel + ' input[type=password]")'), false)
            await capture('account-cli-' + suffix)
            await theme('light')
            await capture('account-cli-light-' + suffix)
            await theme('dark')
            await click(button(page, 'Check account'))
          } else {
            const account = '[data-settings-pane=human-connectors] [data-connector-instance^=slack]'
            await click('[data-connector-identity=human].settings-content__back')
            await until('document.querySelector(' + JSON.stringify(account) + ')')
            await click(account)
            await click(button(page, 'Check account'))
          }
          await until('document.querySelector("' + panel + ' [role=status] code")')
          assert.equal(await read('document.querySelector("' + panel + ' .human-token-setup") === null'), true)
        } else {
          await until('document.querySelector("' + panel + ' .context-settings li")')
          if (page === 'context-access') {
            if (!await read('!!document.querySelector("' + panel + ' [role=status] code")')) {
              const newAccount = 'js:[...document.querySelectorAll("' + panel + ' button")].find(b=>b.textContent==="Check a new account")'
              if (await read('!!(' + newAccount.slice(3) + ')')) await click(newAccount)
              const connector = panel + ' [data-connector-instance^=slack]'
              if (await read('!!document.querySelector("' + connector + '")')) {
                await click(connector)
                await click(button(page, 'Check account'))
              }
            }
            await until('document.querySelector("' + panel + ' fieldset input")')
          }
        }
        await read('document.querySelector("' + panel + '").scrollTop = 0')
        await theme('dark')
        await capture(page + '-' + suffix)
        await theme('light')
        await capture(page + '-light-' + suffix)
        await theme('dark')
        if (page === 'context-sources') {
          const sourceRow = panel + ' [data-personal-source=oc_design_history]'
          const subscribeCalls = 'window.conversationChannelsProof.calls.filter(call=>call.method==="context.subscribe").length'
          const deliveryCalls = 'window.conversationChannelsProof.calls.filter(call=>call.method==="context.delivery").length'
          const beforeSubscribe = await read(subscribeCalls)
          const beforeDelivery = await read(deliveryCalls)
          await until('!!document.querySelector("' + sourceRow + '")')
          await click('js:[...document.querySelectorAll("' + sourceRow + ' button")].find(b=>b.textContent==="Grant this source to a Mote")')
          await until('document.querySelector("[data-settings-pane=context-access]:not([hidden])")')
          const access = '[data-settings-pane=context-access]:not([hidden])'
          await until('document.querySelector("' + access + '").textContent.includes("oc_design_history")')
          assert.equal(await read('document.querySelector("' + access + '").textContent.includes("feishu:work:cli_demo:ou_11111111111111111111111111111111")'), true)
          assert.equal(await read('document.querySelector("' + access + '").textContent.includes("Retention changed")'), true)
          assert.equal(await read('document.querySelector("' + access + '").textContent.includes("Current source retention is full messages")'), true)
          assert.equal(await read('document.querySelector("' + access + ' select")?.selectedOptions[0]?.textContent.includes("Mote")'), true)
          assert.equal(await read(subscribeCalls), beforeSubscribe)
          assert.equal(await read(deliveryCalls), beforeDelivery)
          await capture('source-grant-' + suffix)
          await theme('light')
          await capture('source-grant-light-' + suffix)
          await theme('dark')
          await navigate('context-sources', narrow)
          await until('!!document.querySelector("' + sourceRow + '")')
          await click(button(page, 'Add source'))
          await click(panel + ' [data-connector-type=human-lark-cli]')
          await until('!!document.querySelector("' + panel + ' [data-account-editor] select")')
          await click(button(page, 'Check account'))
          async function showSource(name) {
            await capture(name + '-' + suffix)
            await theme('light')
            await capture(name + '-light-' + suffix)
            await theme('dark')
          }
          await until('!!document.querySelector("' + panel + ' .verified-account")')
          await until('!!document.querySelector("' + panel + ' .source-policy [data-option=metadata][aria-checked=true]")')
          await showSource('source-ready')
          await click(panel + ' .source-policy [data-option=full]')
          await click(button(page, 'Browse conversations'))
          await until('document.querySelectorAll("' + panel + ' [role=option]").length === 5')
          await showSource('source-cli')
          await win.webContents.insertText('design')
          await until('document.querySelectorAll("' + panel + ' [role=option]").length === 3')
          await showSource('source-search')
          await click(panel + ' [role=option]:nth-child(2)')
          await until('!!document.querySelector("' + panel + ' .source-setup__actions .primary-button")')
          assert.equal(await read('!!document.querySelector("' + panel + ' option[value=background]")'), false)
          assert.equal(await read('!!document.querySelector("' + panel + ' .source-policy [data-option=full][aria-checked=true]")'), true)
          await showSource('source-keep')
          await click(button(page, 'Change conversation'))
          await until('!!document.querySelector("' + panel + ' [role=option][aria-selected=true]")')
          await capture('source-change-' + suffix)
          for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: 'Escape' })
          await until('document.activeElement?.textContent === "Change conversation"')
          await click(button(page, 'Change account'))
          await click(panel + ' [data-connector-type=human-lark]')
          await until('document.querySelector("' + panel + ' input[type=password]")')
          await capture('source-setup-' + suffix)
          await theme('light')
          await capture('source-setup-light-' + suffix)
          await theme('dark')
          await click(panel + ' input[type=password]')
          await win.webContents.insertText('illustration-only')
          await click(button(page, 'Verify and connect'))
          await until('document.querySelector("' + panel + ' [role=status] code")')
          assert.equal(await read('!!document.querySelector("' + panel + ' input[type=password]")'), false)
          await click(button(page, 'Enter ID'))
          await until('document.activeElement?.getAttribute("aria-label") === "Conversation ID"')
          await click(panel + ' .human-setup-help summary')
          await capture('source-manual-' + suffix)
          await click(button(page, 'Browse conversations'))
          await until('!!document.querySelector("' + panel + ' [role=option]")')
          await win.webContents.insertText('review')
          for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: 'Enter' })
          await until('!!document.querySelector("' + panel + ' .source-setup__actions .primary-button")')
          await capture('source-edit-' + suffix)
          await click(button(page, 'Save source'))
          await until('document.querySelector("' + panel + ' [role=status]")?.textContent.startsWith("Saved ")')
          await capture('source-saved-' + suffix)
          await click(button(page, 'Backfill dates'))
          await capture('source-backfill-' + suffix)
          await click(button(page, 'Backfill dates'))
          await click('js:[...document.querySelectorAll("' + panel + ' [data-personal-source=C0821RTL6W] button")].find(b => b.textContent === "History")')
          await click(button(page, 'View message'))
          await read('document.querySelector("' + panel + ' .context-history").scrollIntoView({block:"center"})')
          await capture('source-history-' + suffix)
          await click(button(page, 'Close history'))
        }
        if (page === 'context-access') {
          const picker = panel + ' select[aria-label="Saved source"]'
          const useSavedExpression = '[...document.querySelectorAll("' + panel + ' button")].find(b => b.textContent === "Use a saved source")'
          const changeSourceExpression = '[...document.querySelectorAll("' + panel + ' button")].find(b => b.textContent === "Change source")'
          const useSaved = 'js:' + useSavedExpression
          const changeSource = 'js:' + changeSourceExpression
          if (await read('!!(' + useSavedExpression + ')')) await click(useSaved)
          const selectSource = async key => {
            if (!await read('!!document.querySelector(`' + picker + '`)')) {
              if (await read('!!(' + changeSourceExpression + ')')) await click(changeSource)
              if (await read('!!(' + useSavedExpression + ')')) await click(useSaved)
            }
            await until('!!document.querySelector(`' + picker + '`)')
            await read('document.querySelector(`' + picker + '`).focus()')
            for (const type of ['keyDown', 'char', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: type === 'char' ? key : key.toUpperCase() })
            await until('!!document.querySelector("' + panel + ' fieldset [role=switch]")')
            await read('document.querySelector("' + panel + ' fieldset").scrollIntoView({block:"center"})')
          }
          await selectSource('l')
          await until('document.querySelector("' + panel + ' fieldset").textContent.includes("oc_design_history")')
          assert.equal(await read('document.querySelectorAll("' + panel + ' fieldset input[type=datetime-local]").length'), 2)
          await until('document.querySelector("' + panel + ' fieldset").textContent.includes("Retention changed")')
          await capture('context-retention-' + suffix)
          await theme('light')
          await capture('context-retention-light-' + suffix)
          await theme('dark')
          await click(button(page, 'Use current retention'))
          await capture('context-grant-cli-' + suffix)
          await click(button(page, 'Change source'))
          await selectSource('s')
          await capture('context-grant-' + suffix)
          await click(panel + ' fieldset [role=switch]')
          await until('document.querySelector("' + panel + ' fieldset [role=switch]").checked')
          await capture('context-grant-on-' + suffix)
          await click(button(page, 'Change source'))
          await click(button(page, 'Check a new account'))
          await click(button(page, 'Message approval'))
          await read('document.querySelector("' + panel + ' [data-subscription]").scrollIntoView({block:"start"})')
          await capture('context-approval-' + suffix)
          await read('document.querySelector(".context-approval select").focus()')
          for (const type of ['keyDown', 'char', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: type === 'char' ? 's' : 'S' })
          await until('document.querySelector(".context-approval select").value === "archive-preview"')
          await click(button(page, 'Browse messages'))
          await click('[data-original="8"]')
          await click('.context-approval textarea')
          await win.webContents.insertText('The release notes are in the project folder. Screenshot review is scheduled for this afternoon.')
          await read('document.querySelector(".context-approval").scrollIntoView({block:"center"})')
          await capture('context-disclose-' + suffix)
          await click(button(page, 'Allow disclosure'))
          await until('document.querySelector(".context-receipt")')
          await read('document.querySelector(".context-receipt").scrollIntoView({block:"center"})')
          await capture('context-confirm-' + suffix)
          await click('.context-lookup summary')
          await read('document.querySelector(".context-lookup").scrollIntoView({block:"center"})')
          await capture('context-lookup-' + suffix)
          await type('.context-lookup .context-policy label:nth-child(1) input', 'preview-subscription')
          for (const [state, title] of [['unknown', 'Delivery unknown'], ['revoked', 'Permission revoked']]) {
            const operationId = state + '-op'
            await type('.context-lookup .context-policy label:nth-child(2) input', operationId)
            await click(button(page, 'Look up receipt'))
            const receipt = 'document.querySelector(".context-lookup .context-receipt")'
            await until(receipt + '?.querySelector("h3")?.textContent.includes("' + title + '")')
            assert.ok(await read(receipt + '.textContent.includes("' + operationId + '")'))
            await read(receipt + '.scrollIntoView({block:"center"})')
            await capture('context-lookup-' + state + '-' + suffix)
          }
          await click('.context-lookup summary')
          await click(button(page, 'Revoke…'))
          await read('document.querySelector("[data-subscription]").scrollIntoView({block:"center"})')
          await capture('context-revoke-' + suffix)
          await click(button(page, 'Cancel'))
        }
      }
      if (narrow) {
        await click('[aria-label="Settings section"]')
        await until('document.querySelector("[role=menuitemradio][data-settings-target=human-connectors]")')
        await read('document.querySelector("[role=menuitemradio][data-settings-target=human-connectors]").scrollIntoView({block:"center"})')
        await capture('connector-picker')
        await click('[role=menuitemradio][data-settings-target=human-connectors]')
      }
      await navigate('mobile', narrow)
      await until('window.conversationChannelsProof.calls.some(call=>call.method==="device.ls")')
      assert.equal(await read('window.conversationChannelsProof.calls.some(call=>call.method==="device.link")'), width !== 1380)
      if (width === 1380) await click('js:[...document.querySelectorAll("[data-settings-pane=mobile] button")].find(node=>node.textContent.includes("Copy connection link"))')
      await capture('mobile-' + (narrow ? 'narrow' : 'wide'))
      await navigate('agent-connectors', narrow)
      await until('document.querySelector("[data-connector-type=lark]")')
      await capture('agent-directory-' + suffix)
      await click('[data-connector-type=lark]')
      if (narrow) {
        // The original setup survives leaving this settings page.
        await until('!!document.querySelector("[data-enrollment-stage=unknown]")')
        await click('[data-connector-settings] > .connector-back')
      }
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
        await click('[data-connector-settings] > .connector-back')
        await until('!!document.querySelector("[data-connection=preview-bot]")')
      }
    }
    const facts = await read('({calls:window.conversationChannelsProof.calls,errors:window.conversationChannelsProof.errors})')
    assert.deepEqual(facts.errors, [])
    assert.equal(facts.calls.filter(call => call.method === 'fixture.connected').length, 2)
    assert.equal(JSON.stringify(facts).includes('illustration-only'), false)
    assert.equal(facts.calls.filter(call => call.method === 'context.source').length, 2)
    assert.deepEqual([...new Set(facts.calls.map(call => call.method).filter(name => name.startsWith('context.')))].sort(),
      ['context.account', 'context.accounts', 'context.connectors', 'context.disclose', 'context.discover', 'context.events', 'context.history', 'context.inspect', 'context.item', 'context.ls', 'context.read', 'context.sharing', 'context.source', 'context.sources'])
    assert.deepEqual(facts.calls.filter(call => call.method === 'context.inspect').map(call => call.input),
      ['unknown-op', 'revoked-op', 'unknown-op', 'revoked-op'].map(operationId => ({ subscriptionId: 'preview-subscription', operationId })))
    assert.deepEqual(facts.calls.filter(call => call.method === 'automation.hook').map(call => call.input.delegated),
      [undefined, false, true, false, true])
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
