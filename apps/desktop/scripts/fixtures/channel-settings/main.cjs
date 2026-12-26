const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path')
const { app, BrowserWindow } = require('electron')
const { nativeRendererInput } = require('../settings-connections/native-input.cjs')
const [html, privateRoot, evidence, mode] = process.argv.slice(2)
app.setPath('userData', path.join(privateRoot, 'user-data')); app.setPath('sessionData', path.join(privateRoot, 'session-data'))
const result = { passed: false, frames: [], scenes: [], interactions: [], consoleErrors: [], boundary: 'Actual SettingsPanel → ConnectionHostingSettings → ExternalConnectionsSettings, original bot/Mote controls and CSS. Native input with controlled public data only. No live credential, platform effect, IPC/SDK, owner transfer or installation qualification.' }
let win
app.whenReady().then(async () => {
  try {
    win = new BrowserWindow({ width: 1380, height: 980, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } })
    win.webContents.on('console-message', message => { if (message.level === 'error') result.consoleErrors.push({ message: message.message, source: message.sourceId, line: message.lineNumber }) })
    if (mode === 'bot-profiles') {
      win.webContents.session.protocol.handle('https', ({ url }) => {
        const match = /^https:\/\/bot\.example\.invalid\/(ink|flat)\.png$/u.exec(url)
        if (!match) return new Response(null, { status: 404 })
        const file = path.join(__dirname, '../../../resources/avatar-series/mote-silhouettes', match[1] + '.png')
        return new Response(fs.readFileSync(file), { headers: { 'Content-Type': 'image/png' } })
      })
    }
    await win.loadFile(html, mode ? { query: { mode } } : undefined)
    const { read, until, settle, click, type, press } = nativeRendererInput(win, result.interactions, '')
    let channel = 'lark'
    const pane = () => '[data-settings-pane="' + channel + '"]:not([hidden])'
    const action = (label, within = pane()) => 'js:[...document.querySelectorAll(' + JSON.stringify(within + ' button') + ')].find(node=>node.textContent.trim()===' + JSON.stringify(label) + ')'
    async function show(next, scenario, narrow) {
      channel = next
      win.setContentSize(narrow ? 520 : 1380, 980)
      await until('innerWidth===' + (narrow ? 520 : 1380))
      const key = await read('window.channelSettingsProof.show(' + JSON.stringify(channel) + ',' + JSON.stringify(scenario) + ')')
      await until('document.querySelector(' + JSON.stringify('[data-channel-settings-scene="' + key + '"]') + ')')
      await until('document.querySelector(' + JSON.stringify(pane() + ' .channel-settings') + ')')
      if (scenario === 'host-unavailable') await until('document.querySelector(' + JSON.stringify(pane() + ' [data-connection-hosting]') + ')?.textContent.includes("could not be reached")')
      else await until('document.querySelectorAll(' + JSON.stringify(pane() + ' .connector-library [data-connection]') + ').length===' + (scenario === 'normal' ? 3 : 0) + ' && !!document.querySelector(' + JSON.stringify(pane() + ' .connector-library') + ')')
      if (scenario === 'normal') await until('document.querySelector(' + JSON.stringify(pane() + ' [data-connection="' + (channel === 'lark' ? 'feishu' : 'discord') + '-complete"] [data-identity-motes]') + ')?.textContent.includes("new groups") && document.querySelector(' + JSON.stringify(pane() + ' [data-connection="' + (channel === 'lark' ? 'feishu' : 'discord') + '-complete"] [data-identity-motes]') + ')?.textContent.includes("private chat")')
      await settle()
    }
    async function capture(name) {
      await settle()
      const facts = await read(`(() => {const pane=document.querySelector(${JSON.stringify(pane())}),scroll=pane.closest('.settings-content__scroll');return {proof:window.channelSettingsProof.facts(),viewport:{width:innerWidth,height:innerHeight},pane:pane.outerHTML,rect:pane.getBoundingClientRect().toJSON(),scroll:scroll?{top:scroll.scrollTop,height:scroll.scrollHeight,visible:scroll.clientHeight}:null}})()`)
      assert.equal(facts.proof.draft, 'Keep this original conversation draft.')
      assert.deepEqual(facts.proof.errors, [])
      const file = name + '.png'
      fs.writeFileSync(path.join(evidence, file), (await win.webContents.capturePage()).toPNG())
      result.frames.push(file); result.scenes.push({ file, ...facts })
    }
    await until('window.channelSettingsProof?.ready')
    await read('window.__connectionsTrustedEvents=[];for(const type of ["click","keydown","input"])document.addEventListener(type,event=>window.__connectionsTrustedEvents.push({type,trusted:event.isTrusted,key:event.key}),true)')
    win.showInactive(); win.focus(); win.webContents.focus(); await until('document.hasFocus()')
    if (mode === 'bot-profiles') {
      channel = 'agent-connectors'
      const row = pane() + ' [data-connector-instance="feishu-complete"]'
      const loaded = (selector, icon) => 'document.querySelector(' + JSON.stringify(selector + ' img[src$="/' + icon + '.png"]') + ')?.naturalWidth > 0'
      await read('window.channelSettingsProof.theme("dark"); window.channelSettingsProof.show("agent-connectors","normal")')
      await until(loaded(row, 'ink'))
      await read('window.channelSettingsProof.updateBot()')
      await click(pane() + ' [aria-label="Saved bots"] header button')
      await until(loaded(row, 'flat'))
      assert.equal(await read('document.querySelector(' + JSON.stringify(row + ' strong') + ').textContent'), '旅行手记')
      await capture('directory-dark-wide')
      win.setContentSize(520, 980)
      await read('window.channelSettingsProof.theme("light")')
      await until('innerWidth===520')
      await capture('directory-light-narrow')
      await show('lark', 'normal', true)
      await until(loaded(pane() + ' [data-connection="feishu-complete"]', 'flat'))
      await capture('platform-light-narrow')
      win.setContentSize(1380, 980)
      await read('window.channelSettingsProof.theme("dark")')
      await until('innerWidth===1380')
      await capture('platform-dark-wide')
      await click(pane() + ' [data-connection="feishu-complete"] .connector-record__open')
      await until('document.querySelector(' + JSON.stringify(pane() + ' .channel-metadata summary') + ')')
      await click(pane() + ' .channel-metadata summary')
      await until('document.querySelector(' + JSON.stringify(pane() + ' .channel-metadata__retry') + ')')
      const activities = () => read(`[...document.querySelectorAll(${JSON.stringify(pane() + ' .channel-metadata__activity')})].map(item => item.dataset.activity)`)
      assert.deepEqual(await activities(), ['message', 'lookup', 'unknown', 'action'])
      await read('document.querySelector(' + JSON.stringify(pane() + ' .channel-metadata') + ').scrollIntoView({block:"end"})')
      await capture('member-denied-wide')
      win.setContentSize(520, 980)
      await read('window.channelSettingsProof.theme("light")')
      await until('innerWidth===520')
      await read('document.querySelector(' + JSON.stringify(pane() + ' .channel-metadata') + ').scrollIntoView({block:"end"})')
      await capture('member-denied-narrow')
      const recheck = await read('document.querySelector(' + JSON.stringify(pane() + ' .channel-metadata__actions button') + ').getBoundingClientRect().toJSON()')
      await click(action('Recheck'))
      await until('document.querySelector(' + JSON.stringify(pane() + ' .channel-metadata') + ')?.innerText.includes("沈安")')
      assert.deepEqual(await activities(), ['message', 'lookup', 'unknown', 'action'])
      await capture('member-recovered-narrow')
      const target = await read(`(() => {
        const button = document.elementFromPoint(${recheck.x + recheck.width / 2}, ${recheck.y + recheck.height / 2})?.closest('button')
        return { member: button?.closest('li')?.innerText, action: button?.innerText }
      })()`)
      assert.match(target.member ?? '', /ou_example_member_8ac541/, 'A second click must not hit another person')
      assert.equal(target.action, 'Refresh', 'A second click must not clear the recovered profile')
      result.recheckTarget = target
      const source = pane() + ' .channel-metadata__source'
      await click(source + ' summary')
      await until('document.querySelector(' + JSON.stringify(source) + ')?.innerText.includes("Incoming message")')
      await read('document.querySelector(' + JSON.stringify(source) + ').scrollIntoView({block:"center"})')
      await capture('member-source-narrow')
      win.setContentSize(1380, 980)
      await read('window.channelSettingsProof.theme("dark")')
      await until('innerWidth===1380')
      await read('document.querySelector(' + JSON.stringify(source) + ').scrollIntoView({block:"center"})')
      await capture('member-source-wide')
      result.facts = await read('window.channelSettingsProof.facts()')
      assert.equal(result.facts.calls.some(call => call.method === 'forbidden-write'), false)
      result.passed = true
      return
    }
    if (mode === 'bot-filter') {
      const search = pane() + ' [aria-label="Find saved bots"]'
      const ids = () => read(`[...document.querySelectorAll(${JSON.stringify(pane() + ' .connector-bot-list [data-connection]')})].map(node => node.dataset.connection)`)
      const requests = () => read('window.channelSettingsProof.facts().calls.filter(call => call.method.startsWith("connection.")).length')
      const focused = () => read('document.activeElement===document.querySelector(' + JSON.stringify(search) + ')')
      await show('lark', 'normal', false)
      const all = await ids(), initial = await requests()
      await type(search, 'research')
      assert.deepEqual(await ids(), all.filter(id => id !== 'feishu-paused'))
      await capture('bot-filter-same-name')
      await press('Escape')
      assert.deepEqual(await ids(), all)
      assert.ok(await focused())
      assert.equal(await requests(), initial)
      await show('lark', 'normal', true)
      const before = await requests()
      await type(search, 'no matching application')
      assert.deepEqual(await ids(), [])
      await capture('bot-filter-empty')
      await click(pane() + ' [aria-label="Clear bot search"]')
      assert.ok(await focused())
      assert.deepEqual(await ids(), all)
      await type(search, 'APPLICATION_1')
      assert.deepEqual(await ids(), ['feishu-incomplete'])
      await capture('bot-filter-id')
      assert.equal(await requests(), before)
      await click(pane() + ' [data-connection="feishu-incomplete"] .connector-record__open')
      await until('document.querySelector(' + JSON.stringify(pane() + ' [data-connection-editor]') + ')?.textContent.includes("cli_preview_application_1")')
      await show('lark', 'normal', true)
      await click(pane() + ' [data-mote-directory]')
      await until('document.querySelectorAll(' + JSON.stringify(pane() + ' [data-mote-identity]') + ').length===6')
      await click(pane() + ' [aria-label="View bot for Research companion"]')
      await until('document.querySelector(' + JSON.stringify(pane() + ' [data-connector-mote-detail]') + ')')
      await click(pane() + ' [aria-label="Mote chat bot"]')
      const choices = 'document.querySelector(".mote-connection-dialog__choices")?.textContent'
      await until(choices + '.includes("cli_preview_application_1")')
      assert.match(await read(choices), /cli_preview_application_0/)
      await capture('bot-filter-mote')
      await press('Escape')
      await until('!document.querySelector(".mote-connection-dialog__choices")')
      await until('document.querySelector(' + JSON.stringify(pane() + ' [data-connection-observation]') + ')?.textContent.includes("cli_preview_application_0")')
      await capture('bot-filter-selected')
      result.facts = await read('window.channelSettingsProof.facts()')
      assert.deepEqual(result.facts.errors, [])
      assert.equal(result.facts.draft, 'Keep this original conversation draft.')
      result.passed = true
      return
    }
    if (mode === 'query-reactions') {
      for (const [key, adapter, narrow] of [['lark', 'feishu', false], ['discord', 'discord', true]]) {
        await show(key, 'normal', narrow)
        await click(pane() + ' [data-connection="' + adapter + '-complete"] .connector-record__open')
        await click(action('Edit connection'))
        const field = pane() + ' .connector-reaction-settings'
        await until('!!document.querySelector(' + JSON.stringify(field) + ')')
        if (!narrow) await capture('query-reactions-' + adapter)
        const controls = JSON.stringify(field + ' select')
        await read('(() => { const [waiting, delivered] = document.querySelectorAll(' + controls + '); for (const [field, value] of [[waiting,"off"],[delivered,' + JSON.stringify(adapter === 'feishu' ? 'THUMBSUP' : '👍') + ']]) { field.value=value; field.dispatchEvent(new Event("change",{bubbles:true})); } })()')
        await click(pane() + ' ' + '[aria-label="Clear reactions after reply"]')
        if (narrow) {
          await read('document.querySelector(' + JSON.stringify(pane() + ' [data-connection-save]') + ').scrollIntoView({block:"end"})')
          await capture('query-reactions-' + adapter)
        }
        await click(action('Save changes'))
        await until('[...document.querySelectorAll(' + JSON.stringify(pane() + ' [role="status"]') + ')].some(node=>node.textContent.includes("Application saved"))').catch(async error => {
          const facts = await read('({ status:document.querySelector(' + JSON.stringify(pane()) + ').innerText, methods: window.channelSettingsProof.facts().calls.map(call=>call.method) })')
          throw new Error(error.message + ' ' + JSON.stringify(facts))
        })
        const policy = await read('window.channelSettingsProof.facts().calls.filter(call=>call.method==="connection.configure").at(-1).input.connection')
        assert.equal(policy.connectionId, adapter + '-complete')
        assert.deepEqual(policy.queryReactions, { waiting: null, delivered: adapter === 'feishu' ? 'THUMBSUP' : '👍', clearAfterReply: false })
        await click(action('Edit connection'))
        assert.deepEqual(await read('[...document.querySelectorAll(' + controls + ')].map(field=>field.value)'), ['off', adapter === 'feishu' ? 'THUMBSUP' : '👍'])
      }
      result.passed = true
      return
    }
    await show('lark', 'normal', false)
    await capture('channel-settings-lark-normal-wide')
    // Open the exact same-name identity, then return using its original component action.
    await click(pane() + ' [data-connection="feishu-complete"] .connector-record__open')
    await until('document.querySelector(' + JSON.stringify(pane() + ' [data-connection-editor]') + ')')
    result.openedBot = await read('document.querySelector(' + JSON.stringify(pane() + ' [data-connection-editor]') + ').outerHTML')
    assert.match(result.openedBot, /cli_preview_application_0/)
    await click(action('Back to bots'))
    await until('document.querySelector(' + JSON.stringify(pane() + ' .connector-library') + ')')
    // Environment details only reveal the same original hosting target; no save or test action.
    await click(pane() + ' [data-connection-hosting] details > summary')
    result.hostingDisclosure = await read('document.querySelector(' + JSON.stringify(pane() + ' [data-connection-hosting]') + ').outerHTML')
    assert.match(result.hostingDisclosure, /preview-bot-host-runtime/)

    await show('lark', 'normal', true)
    await click(pane() + ' [data-mote-directory]')
    await until('document.querySelectorAll(' + JSON.stringify(pane() + ' [data-mote-identity]') + ').length===6')
    assert.equal(await read('document.querySelector(' + JSON.stringify(pane() + ' .connector-mote-directory') + ').textContent.includes("Another File path was returned")'), false)
    await capture('channel-settings-lark-motes-narrow')
    await click(pane() + ' [aria-label="View bot for Research companion"]')
    await until('document.querySelector(' + JSON.stringify(pane() + ' [data-connector-mote-detail]') + ')')
    result.openedMote = await read('document.querySelector(' + JSON.stringify(pane() + ' [data-connector-mote-detail]') + ').outerHTML')
    assert.match(result.openedMote, /Research companion/)
    await click(action('Back to Motes'))
    await until('document.querySelector(' + JSON.stringify(pane() + ' .connector-mote-directory') + ')')
    await click(action('Back to bots'))
    await until('document.querySelector(' + JSON.stringify(pane() + ' .connector-library') + ')')

    await show('discord', 'normal', false); await capture('channel-settings-discord-normal-wide')
    await show('discord', 'normal', true); await capture('channel-settings-discord-normal-narrow')
    await show('lark', 'empty', false); await capture('channel-settings-lark-empty-wide')
    await show('discord', 'empty', true); await capture('channel-settings-discord-empty-narrow')
    await show('lark', 'host-unavailable', false); await capture('channel-settings-lark-unavailable-wide')
    await show('discord', 'host-unavailable', true); await capture('channel-settings-discord-unavailable-narrow')
    result.facts = await read('window.channelSettingsProof.facts()')
    assert.deepEqual(result.facts.errors, [])
    assert.equal(result.facts.draft, 'Keep this original conversation draft.')
    const readMethods = new Set(['hosting-target', 'connection.owner.inspect', 'connection.service.get', 'connection.service.inspect', 'connection.ls', 'connection.profile.get', 'connection.inspect', 'connection.enrollment.ls', 'connection.setup.ls', 'connection.profile.ls', 'connection.metadata.ls', 'scratch.listTopics', 'scratch.readTopic', 'mote-preferences.read', 'space.mote.chat.inspect', 'space.mote.connection.ls'])
    assert.ok(result.facts.calls.length > 0)
    assert.deepEqual(result.facts.calls.filter(call => !readMethods.has(call.method)), [], 'Native visual actions make only the exact original reads, with zero platform or credential writes')
    assert.ok(result.facts.calls.some(call => call.method === 'mote-preferences.read' && call.owner?.runtimeId === 'preview-bot-host-runtime'))
    assert.ok(result.facts.calls.some(call => call.method === 'space.mote.chat.inspect' && call.owner?.runtimeId === 'preview-bot-host-runtime'))
    result.passed = true
  } catch (error) { result.failure = { name: error.name, message: error.message, stack: error.stack }; if (win && !win.isDestroyed()) { result.setup = await win.webContents.executeJavaScript('window.channelSettingsSetup ?? null'); fs.writeFileSync(path.join(evidence, 'failure.png'), (await win.webContents.capturePage()).toPNG()) } }
  finally { fs.writeFileSync(path.join(evidence, 'render.json'), JSON.stringify(result, null, 2)); win?.destroy(); app.exit(result.passed ? 0 : 1) }
})
