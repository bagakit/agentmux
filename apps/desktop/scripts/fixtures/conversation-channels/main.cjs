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
    const { read, until, settle, click, type, press, factsOf } = nativeRendererInput(win, result.interactions, '')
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
    if (process.argv[5] === 'source-guide') {
      await read('window.conversationChannelsProof.showSavedSpans()')
      const row = '[data-personal-source="oc_design_history"]'
      const rowButton = text => 'js:[...document.querySelectorAll(' + JSON.stringify(row + ' button') + ')].find(b => b.textContent === ' + JSON.stringify(text) + ')'
      await navigate('context-sources', false)
      const collect = '[data-personal-source="oc_design_history"] .source-collect'
      await click('.sources-guide > summary')
      const step = '.source-guide [aria-label="About Grant access"]'
      await until('document.querySelector(".source-guide img")?.naturalWidth > 0 && document.querySelector(' + JSON.stringify(collect) + ')')
      assert.ok(await read('document.querySelector(' + JSON.stringify(row) + ').textContent.includes("9d 3h")'))
      const baseline = await read('window.conversationChannelsProof.calls.length')
      for (const width of [1380, 520]) {
        win.setContentSize(width, 940)
        await until('innerWidth===' + width)
        for (const mode of ['dark', 'light']) {
          const suffix = '-' + mode + '-' + width
          await read('window.conversationChannelsProof.theme("' + mode + '")')
          await read('document.querySelector(".source-guide").scrollIntoView({block:"center"})')
          await capture('route' + suffix)
          await click(step)
          await until('document.querySelector(".source-guide__note").textContent.includes("OpenAPI")')
          await capture('detail' + suffix)
          await click(step)
          await read('document.querySelector(' + JSON.stringify(collect) + ').scrollIntoView({block:"nearest"})')
          await settle()
          const { x, y, cssHit } = await read(factsOf(collect))
          assert.ok(cssHit)
          win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) })
          await until('document.querySelector("[role=tooltip]")?.textContent.includes("7 days")')
          assert.ok(await read('document.querySelector("[role=tooltip] strong").textContent.includes("Design history")'))
          await capture('hint' + suffix)
          await press('Escape')
          await until('!document.querySelector("[role=tooltip]") && document.querySelector(".source-guide")')
          win.webContents.sendInputEvent({ type: 'mouseMove', x: 1, y: 1 })
          await read('document.querySelector(\'[data-personal-source="oc_design_history"] p .source-hint\').focus()')
          await press('Tab')
          await until('document.activeElement === document.querySelector(' + JSON.stringify(collect) + ') && document.querySelector("[role=tooltip]")?.id === document.activeElement.getAttribute("aria-describedby")')
          await press('Escape')
          await until('!document.querySelector("[role=tooltip]") && document.querySelector(".source-guide")')
          const keep = await read(factsOf('[data-personal-source="oc_design_history"] p .source-hint'))
          assert.ok(keep.cssHit)
          win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(keep.x), y: Math.round(keep.y) })
          await until('document.querySelector("[role=tooltip]")?.textContent.includes("Full message")')
          await capture('retention' + suffix)
          await press('Escape')
          await until('!document.querySelector("[role=tooltip]") && document.querySelector(".source-guide")')
          if (await read('document.querySelector(' + JSON.stringify(row + ' .source-more') + ').getAttribute("aria-expanded")==="false"')) await click(row + ' .source-more')
          await read('document.querySelector(' + JSON.stringify(row + ' .source-more') + ').focus()')
          await press('Tab')
          await until('document.activeElement === document.querySelector(' + JSON.stringify(row + ' .saved-coverage > summary') + ')')
          await click(rowButton('Backfill dates'))
          await click(rowButton('Last 30 days'))
          const editor = 'document.querySelector(' + JSON.stringify(row + ' .context-detail') + ')'
          const dates = await read('[...' + editor + '.querySelectorAll("input[type=datetime-local]")].map(field => Date.parse(field.value))')
          assert.equal(dates[1] - dates[0], 30 * 86400000)
          await read(editor + '.scrollIntoView({block:"center"})')
          await capture('range' + suffix)
          await click(rowButton('Cancel'))
        }
      }
      assert.equal(await read('window.conversationChannelsProof.calls.length'), baseline)
      result.passed = true
      return
    }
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
      const button = (pane, text) => 'js:[...document.querySelectorAll("[data-settings-pane=' + pane + '] button")].find(b => b.textContent === "' + text + '")'
      const theme = async mode => {
        await read('window.conversationChannelsProof.theme("' + mode + '")')
        await settle()
      }
      async function bothThemes(name, selector, block = 'center') {
        await read('document.querySelector(' + JSON.stringify(selector) + ').scrollIntoView({block:"' + block + '"})')
        await capture(name + '-' + suffix)
        await theme('light')
        await capture(name + '-light-' + suffix)
        await theme('dark')
      }
      await navigate('profile', narrow)
      await until('document.querySelector("#profile-sharing-hint")')
      await bothThemes('profile-sharing', '.settings-profile__distribution')
      for (const page of ['automation', 'automation-hooks', 'automation-progress', 'automation-continuation', 'automation-check-in']) {
        await navigate(page, narrow)
        if (page === 'automation-hooks') {
          const control = '[data-settings-pane=automation-hooks] [role=switch]'
          await until('document.querySelector("' + control + '")')
          const reads = 'window.conversationChannelsProof.calls.filter(c=>/^(automation|context)\\./.test(c.method)).length'
          await click(button(page, narrow ? 'Continue hook setup' : 'Set up multiple hooks'))
          const field = '.hook-batch select[aria-label="Batch event"]'
          await until('document.querySelector(`' + field + '`)?.options.length === 5')
          const prompt = 'Tell me privately when the release date changes. Skip routine discussion.'
          if (narrow) {
            assert.equal(await read('document.querySelector(".hook-batch textarea")?.value'), prompt)
          } else {
            await read('document.querySelector(`' + field + '`).focus()')
            for (const type of ['keyDown','char','keyUp']) win.webContents.sendInputEvent({ type, keyCode: type === 'char' ? 'g' : 'G' })
            await until('document.querySelector(".hook-batch textarea")')
            await click('.hook-batch textarea')
            await win.webContents.insertText(prompt)
          }
          await until('document.querySelector(".hook-batch .primary-button")?.textContent === "Enable 2 hooks"')
          const checked = '.hook-batch input[type=checkbox]:checked'
          assert.equal(await read('document.querySelectorAll("' + checked + '").length'), 2)
          assert.ok(await read('document.querySelector("' + checked + '").getBoundingClientRect().width') >= 14)
          const include = '.hook-batch input[aria-label^="Include oc_deployment"]'
          await click(include)
          await until('document.querySelector(".hook-batch .primary-button")?.textContent === "Enable 1 hook"')
          await click(include)
          await until('document.querySelector(".hook-batch .hook-batch-limit")?.textContent.includes("cannot tell what changed")')
          await bothThemes('batch-hooks', '.hook-batch', 'start')
          await bothThemes('batch-confirm', '.hook-batch .primary-button')
          assert.ok(await read('((list) => list.scrollHeight <= list.clientHeight + 1)(document.querySelector(".hook-batch ul"))'))
          await bothThemes('batch-bottom', '.hook-batch ul li:last-child')
          assert.ok(await read('((ul, last) => last.bottom <= ul.bottom + 1 && last.top >= ul.top - 1)(...[".hook-batch ul", ".hook-batch ul li:last-child"].map(s => document.querySelector(s).getBoundingClientRect()))'))
          await click(button(page, 'Close'))
          const before = await read(reads)
          const doc = '.hook-source:nth-child(2)'
          await bothThemes('document-hook', doc, 'start')
          await click('[aria-label="Set up Document edits"]')
          await bothThemes('document-rule', doc + ' [aria-label="Hook prompt"]')
          await click(button(page, 'Cancel'))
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
          if (!await read('document.querySelector(".hook-source .hook-controls").open')) await click('.hook-source .hook-controls summary')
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
          await click(button(page, 'View activity'))
          await until('document.querySelector(".hook-activity details")')
          await click('.hook-activity details summary')
          assert.equal(await read('document.querySelector(".hook-activity").textContent.includes("design-mention")'), true)
          await bothThemes('hook-activity', '.hook-activity')
          await click(button(page, 'Hide activity'))
          const direct = '[aria-label="Edit Direct messages"]'
          const address = '[aria-label="Hook destination ID"]'
          await click(direct)
          await read('document.querySelector(`' + address + '`).scrollIntoView({block:"center"})')
          await capture('automation-target-' + suffix)
          await click(button(page, 'From hooks'))
          await until('document.querySelector(".hook-destination__rows button")')
          await bothThemes('hook-choices', '.hook-destination')
          await click('.hook-destination__rows button')
          assert.equal(await read('document.querySelector(`' + address + '`).value'), 'internal-design')
          await click('js:[...document.querySelector(`' + address + '`).closest("fieldset").querySelectorAll("button")].find(b=>b.textContent==="Cancel")')
          const edit = '[aria-label="Edit Group messages"]'
          await click(edit)
          await until('document.querySelector(".hook-rule textarea")?.value.includes("Summarize")')
          await bothThemes('hook-save', '[data-hook-edit-context-save]')
          await read('document.querySelector("[data-hook-edit-context]").scrollIntoView({block:"center"})')
        }
        await capture(page + '-' + suffix)
        if (page === 'automation-hooks') await click(button(page, 'Cancel'))
      }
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
        if (page === 'context-sources') await read('document.querySelector(".source-guide img").decode()')
        if (page.startsWith('human-'))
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
            await click(button(page, 'Check a new account'))
            if (!narrow) {
              await until('document.querySelector("' + panel + ' [data-connector-instance^=slack]")')
              await click(panel + ' [data-connector-instance^=slack]')
              await click(button(page, 'Check account'))
            }
            await until('document.querySelector("' + panel + ' [role=status] code")?.textContent === "T2G6K170S:U8R752A01"')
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
          const sourceRow = panel + ' [data-personal-source=C0821RTL6W]'
          const subscribeCalls = 'window.conversationChannelsProof.calls.filter(call=>call.method==="context.subscribe").length'
          const deliveryCalls = 'window.conversationChannelsProof.calls.filter(call=>call.method==="context.delivery").length'
          const beforeSubscribe = await read(subscribeCalls)
          if (!narrow) {
            await click(button(page, 'Resume adding sources'))
            await until('document.querySelector("' + panel + ' [data-account-editor=feishu-cli]")')
            assert.equal(await read('document.querySelector("' + panel + '").textContent.includes("oc_sketch")'), false)
            await bothThemes('draft-check', panel + ' .source-setup')
            await click(button(page, 'Check account'))
            await until('document.querySelector("' + panel + ' .source-selection")?.textContent.includes("oc_sketch")')
            await bothThemes('draft-restored', panel + ' .source-selection')
            await click(button(page, 'Cancel'))
          }
          await click(panel + ' [data-personal-source=oc_design_history] .source-more')
          await click(button(page, 'Create separate source…'))
          await bothThemes('background-source', panel + ' [data-personal-source=oc_design_history] .context-detail')
          await click(button(page, 'Cancel'))
          await click('js:[...document.querySelectorAll("' + panel + ' [data-personal-source=D2f9Proposal1] button")].find(b=>b.textContent==="Share with Mote…")')
          const docReview = '[data-settings-pane=context-access] .context-grant-target'
          await until('document.querySelector("' + docReview + '")?.textContent.includes("D2f9Proposal1")')
          await until('document.querySelector("[data-settings-pane=context-access] .context-policy-note")?.textContent.includes("No title")')
          await bothThemes('document-grant', docReview)
          assert.equal(await read(subscribeCalls), beforeSubscribe)
          await navigate('context-sources', narrow)
          const beforeDelivery = await read(deliveryCalls)
          await until('!!document.querySelector("' + sourceRow + '")')
          await click('js:[...document.querySelectorAll("' + sourceRow + ' button")].find(b=>b.textContent==="Collect now")')
          await until('document.querySelector("' + sourceRow + ' [data-collection-page]")?.textContent.includes("2 new or updated")')
          await bothThemes('collect-feedback', sourceRow)
          await click(sourceRow + ' [role=checkbox]')
          await click(panel + ' [data-personal-source=oc_research_design_reviews] [role=checkbox]')
          assert.deepEqual(await read('[...document.querySelectorAll("' + panel + ' .primary-button")].filter(b=>b.checkVisibility()).map(b=>b.textContent)'), ['Review access'])
          await bothThemes('sources-selected', panel + ' .source-grant-actions')
          await click(button(page, 'Review access'))
          const batch = '[data-settings-pane=context-access] section[aria-label="Grant selected sources"]'
          await until('document.querySelector(' + JSON.stringify(batch) + ')?.textContent.includes("C0821RTL6W")')
          await until('document.querySelector(' + JSON.stringify(batch) + ')?.textContent.includes("oc_research_design_reviews")')
          await until('document.querySelector(".grant-operation")?.textContent.includes("Only Release notes")')
          assert.equal(await read('document.querySelector(".grant-batch").innerText.includes("grants confirmed")'), false)
          assert.equal(await read('document.querySelector(".grant-policy + .grant-group").innerText.includes("Research reviews")'), true)
          assert.equal(await read('document.querySelector(".grant-start [role=switch]").checked'), false)
          await bothThemes('sources-batch', batch)
          await navigate('context-sources', narrow)
          await click(panel + ' [data-personal-source=D2f9Proposal1] [role=checkbox]')
          await click(button(page, 'Review access'))
          await until('document.querySelector(".grant-operation summary")?.textContent === "Review 2 sources"')
          await click('.grant-operation summary')
          await bothThemes('sources-confirm', '.grant-operation')
          await navigate('context-sources', narrow)
          await until('!!document.querySelector("' + sourceRow + '")')
          await click(button(page, 'Clear selection'))
          await click('js:[...document.querySelectorAll("' + sourceRow + ' button")].find(b=>b.textContent==="Share with Mote…")')
          await until('document.querySelector("[data-settings-pane=context-access]:not([hidden])")')
          const access = '[data-settings-pane=context-access]:not([hidden])'
          const review = access + ' .context-grant-target'
          await until('document.querySelector("' + access + ' fieldset .primary-button")?.disabled === false')
          assert.deepEqual(await read('[...document.querySelectorAll("' + review + ' code")].map(node=>node.textContent)'), ['C0821RTL6W', 'T2G6K170S:U8R752A01'])
          assert.equal(await read('document.querySelector("' + review + ' strong").textContent'), 'Mote')
          assert.equal(await read('document.querySelector("' + access + ' select").selectedOptions[0].textContent'), 'Mote · topic--launcher--leader')
          assert.equal(await read('document.querySelector("' + access + ' .context-policy-note").textContent.includes("allows full messages")'), true)
          assert.deepEqual(await read('window.conversationChannelsProof.calls.filter(call=>call.method==="context.sources"&&call.input.source).at(-1).input.source'),
            { adapterId: 'slack', accountId: 'T2G6K170S:U8R752A01', channelId: 'C0821RTL6W' })
          assert.equal(await read(subscribeCalls), beforeSubscribe)
          assert.equal(await read(deliveryCalls), beforeDelivery)
          await bothThemes('source-grant', review)
          await navigate('context-sources', narrow)
          await until('!!document.querySelector("' + sourceRow + '")')
          await click(button(page, 'Add source'))
          if (await read('!!document.querySelector("' + panel + ' .verified-account")')) await click(button(page, 'Change account'))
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
          await until('!!document.querySelector("' + panel + ' .source-policy [data-option=full][aria-checked=true]")')
          await showSource('source-ready')
          await click(button(page, 'Browse conversations'))
          await until('document.querySelectorAll("' + panel + ' [role=option]").length === 5')
          await showSource('source-cli')
          await win.webContents.insertText('design')
          await until('document.querySelectorAll("' + panel + ' [role=option]").length === 3')
          await showSource('source-search')
          await click(panel + ' [role=option]:nth-child(2)')
          await until('document.querySelector("' + panel + ' .source-setup__actions .primary-button")?.disabled === false')
          assert.equal(await read('!!document.querySelector("' + panel + ' option[value=background]")'), false)
          assert.equal(await read('!!document.querySelector("' + panel + ' .source-policy [data-option=full][aria-checked=true]")'), true)
          await showSource('source-keep')
          await click(panel + ' [role=option]:first-child')
          await until('document.querySelector("' + panel + ' .source-setup__actions .primary-button").textContent === "Save 2 sources"')
          await bothThemes('sources-multiple', panel + ' .source-selection')
          await until('!!document.querySelector("' + panel + ' [role=option][aria-selected=true]")')
          await capture('source-change-' + suffix)
          for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: 'Escape' })
          await until('document.activeElement?.textContent === "Browse conversations"')
          await click(button(page, 'Save 2 sources'))
          await until('document.querySelectorAll("' + panel + ' [data-just-saved]").length === 2')
          assert.deepEqual(await read('[...document.querySelectorAll("' + panel + ' [data-just-saved]")].map(node => node.dataset.personalSource).sort()'), ['a', 'd'].map(value => 'oc_' + value.repeat(32)))
          await bothThemes('sources-saved', panel + ' [data-saved-batch]')
          assert.equal(await read('document.querySelector("' + panel + ' [data-saved-batch] .primary-button")'), null)
          assert.equal(await read('document.querySelector("' + panel + ' [data-saved-batch] button").textContent'), 'Review access for 2 sources')
          await click(panel + ' [data-just-saved] .source-more')
          await click(button(page, 'Edit source'))
          const label = panel + ' [data-just-saved] .context-detail input'
          await until('document.querySelector("' + label + '")?.value === "Design review"')
          await bothThemes('source-label', label)
          await click(button(page, 'Cancel'))
          await click(button(page, 'Add source'))
          await until('!!document.querySelector("' + panel + ' .verified-account[data-account-editor=feishu-cli]")')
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
          await click(button(page, 'Documents'))
          const docToken = panel + ' [aria-label="Document token"]'
          await type(docToken,'D2f9Proposal1')
          await click(button(page, 'Add document'))
          await bothThemes('document-source', panel + ' .source-selection')
          await click(button(page, 'Clear selection'))
          await click(button(page, 'Chats'))
          await click(button(page, 'Enter ID'))
          await until('document.activeElement?.getAttribute("aria-label") === "Conversation ID"')
          await click(panel + ' .human-setup-help summary')
          await capture('source-manual-' + suffix)
          await click(button(page, 'Browse conversations'))
          await until('!!document.querySelector("' + panel + ' [role=option]")')
          await win.webContents.insertText('review')
          for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: 'Enter' })
          await until('document.querySelector("' + panel + ' .source-setup__actions .primary-button")?.disabled === false')
          await capture('source-edit-' + suffix)
          await click(panel + ' .source-policy [data-option=metadata]')
          await click(button(page, 'Save source'))
          await until('document.querySelector("' + panel + ' [data-just-saved] .source-receipt")?.textContent.startsWith("Saved ")')
          await showSource('source-saved')
          await click(panel + ' [data-just-saved] .source-more')
          await click(button(page, 'Backfill dates'))
          await capture('source-backfill-' + suffix)
          await click(button(page, 'Backfill dates'))
          await click('js:[...document.querySelectorAll("' + panel + ' [data-personal-source=C0821RTL6W] button")].find(b => b.textContent === "History")')
          await click(button(page, 'View message'))
          await read('document.querySelector("' + panel + ' .context-history").scrollIntoView({block:"center"})')
          await showSource('source-history')
          await click(button(page, 'Close history'))
        }
        if (page === 'context-access') {
          const picker = panel + ' select[aria-label="Saved source"]'
          await click(button(page, 'Use a saved source'))
          await until('document.querySelector("' + panel + ' .context-grant-target code")?.textContent === "C0821RTL6W"')
          await click(button(page, 'Change source'))
          const selectSource = async key => {
            await until('!!document.querySelector(`' + picker + '`)')
            await read('document.querySelector(`' + picker + '`).focus()')
            for (const type of ['keyDown', 'char', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: type === 'char' ? key : key.toUpperCase() })
            await until('!!document.querySelector("' + panel + ' fieldset [role=switch]")')
            await read('document.querySelector("' + panel + ' fieldset").scrollIntoView({block:"center"})')
          }
          await selectSource('l')
          await until('document.querySelector("' + panel + ' fieldset").textContent.includes("oc_design_history")')
          assert.equal(await read('document.querySelectorAll("' + panel + ' fieldset input[type=datetime-local]").length'), 2)
          await until('document.querySelector("' + panel + ' fieldset").textContent.includes("Retention changed from metadata only to full messages")')
          assert.equal(await read('document.querySelector("' + panel + ' fieldset .primary-button").disabled'), true)
          assert.equal(await read('document.querySelector("' + panel + ' .context-grant-target").textContent.includes("oc_design_history")'), true)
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
          await bothThemes('context-grant-on', panel + ' .context-grant-review')
          await click(button(page, 'Change source'))
          await click(button(page, 'Check a new account'))
          await click(button(page, 'Message approval'))
          await read('document.querySelector("' + panel + ' [data-subscription]").scrollIntoView({block:"start"})')
          assert.equal(await read('document.querySelector(".context-approval option[value=paused-preview]").disabled'), true)
          const exact = 'The release notes are in the project folder. Screenshot review is scheduled for this afternoon.'
          if (narrow) {
            await until('document.querySelector(".context-approval .context-receipt")?.textContent.includes("Disclosure allowed")')
            assert.equal(await read('document.querySelector(".context-approval .context-exact-message").textContent'), exact)
            await click(button(page, 'Discard draft…'))
            await click(button(page, 'Discard local draft'))
            await until('document.querySelector(".context-approval select").value === ""')
          }
          await bothThemes('context-approval', '.context-approval')
          await read('document.querySelector(".context-approval select").focus()')
          for (const type of ['keyDown', 'char', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: type === 'char' ? 's' : 'S' })
          await until('document.querySelector(".context-approval select").value === "archive-preview"')
          await click(button(page, 'Browse messages'))
          await click('[data-original="8"]')
          await click('.context-approval textarea')
          await win.webContents.insertText(exact)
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
          await bothThemes('context-revoke', '.grant-confirm')
          await click(button(page, 'Cancel'))
        }
        if (page === 'context-sharing') {
          const detail = '[data-settings-pane=context-sharing] .sharing-detail'
          await click(detail + ' > summary')
          await bothThemes('sharing-activity', detail)
          await click(detail + ' > summary')
          await click(button(page, 'Grant access'))
          const row = '[data-settings-pane=context-sources] [data-personal-source=C0821RTL6W]'
          await until('document.querySelector("' + row + '")')
          await click('js:[...document.querySelectorAll("' + row + ' button")].find(node=>node.textContent==="Share with Mote…")')
          const access = '[data-settings-pane=context-access]:not([hidden])'
          await until('document.querySelector("' + access + ' fieldset .primary-button")?.disabled === false')
          assert.equal(await read('document.querySelector("' + access + ' fieldset [role=switch]").checked'), true)
          const last = method => read(`window.conversationChannelsProof.calls.filter(call=>call.method===${JSON.stringify(method)}).at(-1).input`)
          await click(button('context-access', 'Grant read access'))
          await until('document.querySelector("' + access + ' .context-detail [role=status]")?.textContent.includes("Grant saved")')
          const grant = await last('context.subscribe')
          const original = { target: grant.target, subscriptionId: grant.subscriptionId }
          await bothThemes('grant-saved', access + ' .context-detail')
          await click(button('context-access', 'Set up hooks'))
          await until('document.querySelector("[data-settings-pane=automation-hooks]:not([hidden]) .hook-source")')
          assert.deepEqual(await last('automation.hooks'), original)
          assert.equal(await read('document.querySelector(".hook-source h3 code").textContent'), grant.source.channelId)
          await click(button('automation-hooks', 'Subscriptions'))
          const selected = '[data-settings-pane=context-subscriptions]:not([hidden]) [data-subscription="' + grant.subscriptionId + '"]'
          await until('document.querySelector(`' + selected + ' [role=switch]`)?.checked')
          assert.deepEqual(await last('context.ls'), original)
          await click(selected + ' [role=switch]')
          await until('document.querySelector(`' + selected + ' [role=switch]`)?.checked === false')
          assert.deepEqual(await last('context.delivery'), { ...original, expectedRevision: 0, receiving: false })
          await bothThemes('grant-paused', selected)
          await click(button('context-subscriptions', 'Permissions'))
          await until('document.querySelector(`' + access + ' [data-subscription="' + grant.subscriptionId + '"]`)')
          assert.deepEqual(await last('context.ls'), original)
          await click(button('context-access', 'Revoke…'))
          await click(button('context-access', 'Revoke access'))
          await until('document.querySelector("' + access + '").textContent.includes("This grant is no longer available")')
          assert.deepEqual(await last('context.revoke'), { subscriptionId: grant.subscriptionId })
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
    const expectedSaves = ['oc_' + 'd'.repeat(32), 'oc_' + 'a'.repeat(32), 'oc_' + '2'.repeat(32)]
    assert.deepEqual(facts.calls.filter(call => call.method === 'context.source').map(call => call.input.source.channelId),
      [...expectedSaves, ...expectedSaves])
    assert.deepEqual(facts.calls.filter(call => call.method === 'automation.history').map(call => call.input.subscriptionId),
      ['preview-subscription', undefined, 'preview-subscription', undefined])
    assert.deepEqual([...new Set(facts.calls.map(call => call.method).filter(name => name.startsWith('context.')))].sort(),
      ['context.account', 'context.accounts', 'context.collect', 'context.connectors', 'context.delivery', 'context.disclose', 'context.discover', 'context.events', 'context.history', 'context.inspect', 'context.item', 'context.ls', 'context.read', 'context.revoke', 'context.sharing', 'context.source', 'context.sources', 'context.subscribe'])
    assert.deepEqual(facts.calls.filter(call => call.method === 'context.inspect').map(call => call.input),
      ['unknown-op', 'revoked-op', 'unknown-op', 'revoked-op'].map(operationId => ({ subscriptionId: 'preview-subscription', operationId })))
    assert.deepEqual(facts.calls.filter(call => call.method === 'automation.hook').map(call => call.input.delegated),
      [undefined, false, true, false, true])
    assert.equal(facts.calls.filter(call => call.method === 'device.link').length, 1)
    for (const method of ['context.subscribe', 'context.delivery', 'context.revoke'])
      assert.equal(facts.calls.filter(call => call.method === method).length, 2)
    assert.equal(facts.calls.some(call => call.method !== 'context.revoke' && /(?:begin|advance|configure|revoke)$/u.test(call.method)), false, 'No platform change')
    result.facts = facts; result.passed = true
  } catch (error) {
    result.failure = { name: error.name, message: error.message, stack: error.stack }
    if (win && !win.isDestroyed()) fs.writeFileSync(path.join(evidence, 'failure.png'), (await win.webContents.capturePage()).toPNG())
  } finally {
    fs.writeFileSync(path.join(evidence, 'render.json'), JSON.stringify(result, null, 2))
    win?.destroy(); app.exit(result.passed ? 0 : 1)
  }
})
