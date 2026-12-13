const { app, BrowserWindow, Menu } = require('electron')
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict')
const { nativeRendererInput } = require('../settings-connections/native-input.cjs')
const { selectThreadCategory } = require('../mote-discussion-threads/thread-category.cjs')
const [html, privateRoot, evidence] = process.argv.slice(2)
app.setPath('userData', path.join(privateRoot, 'userData')); app.setPath('sessionData', path.join(privateRoot, 'sessionData'))
const result = { passed: false, captureOnly: true, images: [], operations: [], interactions: [], errors: [] }
const restoring = process.argv.includes('--restore')
const externalHistory = process.argv.includes('--external-history')
let win
app.whenReady().then(async () => {
 try {
  Menu.setApplicationMenu(null)
  win = new BrowserWindow({ width: 1180, height: 850, useContentSize: true, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } })
  win.webContents.on('console-message', (_event, details) => { if (details.level === 'error') result.errors.push(details.message) })
  const { read, until, settle, click } = nativeRendererInput(win, result.interactions, '')
  const panel = 'document.querySelector("[data-pmo-teams-topic-floating]:popover-open")'
  const button = label => `(()=>{const p=${panel};return [...p.querySelectorAll('button')].find(n=>n.checkVisibility()&&(n.getAttribute('aria-label')===${JSON.stringify(label)}||n.textContent.trim()===${JSON.stringify(label)}))})()`
  const selectCategory = (category, root = panel, browse) => selectThreadCategory({ root, category, read, click, until, browse })
  await win.loadFile(html, { query: { phase: restoring ? 'restore' : 'seed', retained: '1', zoneSelection: '1' } })
  await until('window.moteNavigationCapture?.ready && !!' + panel)
  await read('window.__connectionsTrustedEvents=window.moteNavigationCapture.facts().trustedEvents')
  app.focus({ steal: true }); win.show(); win.focus(); win.webContents.focus(); await until('document.hasFocus()'); await settle()
  const facts = () => read('window.moteNavigationCapture.facts()')
  async function capture(name, target = panel) {
   await settle(); const current = await facts(); assert.deepEqual(current.writes, [])
   const dom = await read(`(()=>{const p=${target};return {text:p.innerText,rect:p.getBoundingClientRect().toJSON(),navigation:[...p.querySelectorAll('[role=tab]')].filter(n=>n.checkVisibility()).map(n=>({text:n.textContent,selected:n.getAttribute('aria-selected'),rect:n.getBoundingClientRect().toJSON()}))}})()`)
   assert.ok(dom.rect.width > 0)
   const file = name + '.png'; await fs.writeFile(path.join(evidence, file), (await win.webContents.capturePage()).toPNG())
   result.images.push(file); result.operations.push({ name, facts: current, dom })
  }
  async function openRetainedGroup() {
    await click('js:' + panel + '.querySelector("[data-mote-chat-generation=original-external-thread]").closest("button")')
    const picker = panel + `.querySelector('[aria-label="原群会话"]')`
    await until(picker + '?.options.length === 2', 'The original group offers each retained Session')
    await until(panel + '.querySelector("[data-mote-session-conversation]")?.dataset.moteSessionConversation.includes("mote-neighbor")',
      'The scoped page settles the original preparing directory entry')
    await read(`(() => {const picker=${picker};picker.value='retained-external-thread';picker.dispatchEvent(new Event('change',{bubbles:true}))})()`)
    await until(panel + '.querySelector("[data-mote-session-conversation]")?.dataset.moteSessionConversation.includes("retained-external-agent")')
  }
  await until(panel + '.innerText.includes("把协作体验补完整")')
  if (externalHistory) {
    const original = await facts()
    await selectCategory('external-group')
    await until(panel + '.querySelector("[data-mote-chat-generation=original-external-thread]")?.checkVisibility()')
    await capture('external-group-directory-dark')
    await openRetainedGroup()
    await capture('external-group-history-dark')
    win.setContentSize(760, 720)
    await read('window.moteNavigationCapture.theme(true)')
    await capture('external-group-history-narrow-light')
    const final = await facts()
    assert.deepEqual(final.identities, original.identities)
    assert.deepEqual(final.drafts, original.drafts)
    result.passed = true
    return
  }
  if (!restoring) {
    await click('js:' + panel + '.querySelector("[contenteditable=true]")')
    win.webContents.selectAll(); await win.webContents.insertText('还有一个问题先留在这里，暂不发送。')
    await until(panel + '.querySelector("[contenteditable=true]")?.textContent.includes("还有一个问题")', 'Native input reaches the original Main draft owner')
  }
  const before = await facts(); result.initial = before
  if (restoring) {
    assert.equal(before.bootstrap.initialization.seedApplied, false)
    assert.ok(before.bootstrap.initialization.afterOrdinaryInitialize.tabIds.includes('mote-primary-tab'))
    assert.equal(before.mainDraft.prompt, 'Restart retains this original draft')
    assert.equal(before.mainDraft.savedPrompt, 'Restart retains this original draft')
    await until(panel + '.querySelector("[contenteditable=true]")?.textContent.includes("Restart retains this original draft")', 'The original Main draft is visible after process restart')
    await capture('12-real-process-restart-original-workface'); result.passed = true; return
  }
  await until(panel + '.querySelector("[data-mote-active-work]")')
  await read(`window.navigationEditor=${panel}.querySelector('[contenteditable=true]')`)
  await capture('01-main-top-navigation-dark')
  await click('js:' + button('工作中的成员')); await until('document.querySelector(".mote-active-work__popover")')
  assert.equal(await read(`document.querySelector('[aria-label="关闭工作快跳"] svg')?.getAttribute('data-semantic-icon')`), 'action.close')
  await capture('02-work-quick-jump-open')
  await click('js:document.querySelector("[data-mote-work-jump=original-work-event]")')
  await until(panel + '.querySelector("[data-mote-work-thread=original-work-event]")')
  await capture('03-original-thread-jump')
  await selectCategory('members')
  await until(panel + '.innerText.includes("晋升接手 · 原项目 设计系统")', 'Internal row carries a recorded promotion and original project')
  await capture('04-internal-thread-directory')
  await selectCategory('external-group')
  await until(panel + '.querySelector("[data-mote-chat-generation=original-external-thread]")?.checkVisibility()', 'External group history reaches the real Mote navigation')
  const modes = await read(`[...${panel}.querySelectorAll('.mote-page-bar__pages [role=tab]')].map(node=>node.dataset.surfaceMode)`)
  assert.deepEqual(modes, ['discussion', 'calendar', 'threads'])
  assert.equal(await read(panel + '.querySelector(".mote-threads-panel .mote-thread-intro")'), null)
  const listWidth = () => read(`(() => {
    const body = ${panel}.querySelector('.mote-threads-panel__body').getBoundingClientRect();
    const list = ${panel}.querySelector('.mote-private-source__pane:not([hidden]) .mote-conversation-browser__list').getBoundingClientRect();
    const row = ${panel}.querySelector('.mote-private-source__pane:not([hidden]) .mote-conversation-browser__choice').getBoundingClientRect();
    return [Math.abs(list.width - body.width), Math.abs(row.width - body.width)]
  })()`)
  assert.ok((await listWidth()).every(gap => gap < 32), 'The list and each row use the entire Thread content width')
  await capture('05-external-group-thread')
  await openRetainedGroup()
  await until(panel + '.querySelector("[aria-label=\'返回对话列表\']")?.checkVisibility()', 'Narrow reading opens the selected original group')
  await capture('05b-external-group-original-reader')
  await click('js:' + button('返回对话列表'))
  await until(panel + '.querySelector("[data-mote-chat-generation=original-external-thread]")?.checkVisibility()', 'Narrow group reading returns to the same list')
  await selectCategory('external-direct', panel, () => capture('05d-narrow-category-picker'))
  await until(panel + '.querySelector("[aria-label=\'Private conversations\']")?.checkVisibility()', 'Switch to the separate connector private history')
  assert.equal(await read(panel + `.querySelector('[data-thread-category="external-direct"]')?.getAttribute("aria-current")`), 'page')
  await capture('05c-external-direct-integrated')
  await click('js:' + button('主对话'))
  assert.equal(await read(panel + '.querySelector("[contenteditable=true]")===window.navigationEditor'), true)
  await read('window.moteNavigationCapture.longNames(); window.moteNavigationCapture.working()'); win.setContentSize(760, 720); await capture('06-long-name-narrow-dark')
  await read('window.moteNavigationCapture.theme(true)'); await capture('07-long-name-narrow-light')
  await click('js:' + panel + '.querySelector(\'[role="tab"][data-surface-mode="threads"]\')')
  await until(`[...${panel}.querySelectorAll('button')].filter(node=>node.checkVisibility() && /^(刷新私聊|Refresh conversations)$/.test(node.textContent.trim())).length===1`, 'One readable refresh for the narrow private history')
  await capture('07b-external-narrow-light')
  await click('js:' + button('主对话'))
  assert.equal(await read(panel + '.querySelector("[contenteditable=true]")===window.navigationEditor'), true)
  win.setContentSize(760, 480); await click('js:' + button('工作中的成员')); await capture('08-short-work-popover')
  await click('js:document.querySelector("[aria-label=\\"关闭工作快跳\\"]")')
  await win.webContents.debugger.attach('1.3'); await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  win.setContentSize(960, 720); await capture('09-reduced-motion-intermediate')
  await read('window.moteNavigationCapture.longHeader()'); win.setContentSize(620, 720)
  await until(panel + '.querySelector(".mote-conversation-identity__name")?.innerText.includes("长期合作伙伴")')
  await capture('09b-real-header-long-name')
  await read('window.moteNavigationCapture.restore(); window.moteNavigationCapture.working()'); win.setContentSize(960, 720); await settle()
  await click('js:' + button('Open Mote in Space'))
  await until('document.querySelector("[data-mote-space] .mote-space-frame__header")?.checkVisibility()')
  const close = button('Close'); if (await read('!!' + panel) && await read('!!' + close)) await click('js:' + close)
  await capture('10-space-top-navigation', 'document.querySelector("[data-mote-space]")')
  win.setContentSize(1440, 850)
  await selectCategory('external-group', 'document.querySelector("[data-mote-space]")')
  await until(`document.querySelector("[data-mote-space] .mote-thread-directory")?.checkVisibility()`, 'The complete Space shows the quiet wide directory')
  await until(`document.querySelector("[data-mote-space] [data-list-first=true] [data-mote-chat-generation=original-external-thread]")?.checkVisibility()`, 'The original external group is visible in a full-width list')
  assert.ok(await read(`(() => {
    const body = document.querySelector('[data-mote-space] .mote-threads-panel__body');
    const row = body.querySelector('.mote-private-source__pane:not([hidden]) .mote-conversation-browser__choice');
    return Math.abs(row.getBoundingClientRect().width - body.getBoundingClientRect().width) < 32;
  })()`), 'Wide space gives the entire remaining width to the actual row')
  await capture('10b-space-external-group-wide', 'document.querySelector("[data-mote-space]")')
  result.final = await facts(); assert.deepEqual(result.final.identities, before.identities); assert.deepEqual(result.final.drafts, before.drafts)
  win.setContentSize(760, 720); await capture('11-space-narrow-light-final', 'document.querySelector("[data-mote-space]")')
  const reassigned = await read('window.moteNavigationCapture.reassignOriginalWorker()')
  assert.equal(reassigned.moved, true, 'The original worker now belongs to the other Club')
  win.setContentSize(960, 720)
  await until(panel + '.querySelector(".mote-threads-panel")')
  await selectCategory('work')
  await until(panel + '.querySelector(".mote-threads-panel:not([hidden]) .mote-work-event > button[aria-expanded]")')
  await click('js:' + panel + '.querySelector(".mote-threads-panel:not([hidden]) .mote-work-event > button[aria-expanded]")')
  await until(`!${panel}.querySelector('.mote-threads__toolbar')?.checkVisibility()`, 'An open work record hides list-only controls')
  await capture('12-former-club-original-work')
  await click('js:' + panel + '.querySelector(".mote-threads-panel:not([hidden]) [data-focus-creation-tree] button")')
  await until('window.moteNavigationCapture.facts().selection?.tabId===' + JSON.stringify(reassigned.originalTabId))
  const continued = await facts()
  assert.equal(continued.selection.regionId, reassigned.originalRegionId)
  assert.deepEqual(continued.identities, before.identities)
  assert.deepEqual(continued.runs, before.runs)
  assert.deepEqual(continued.drafts, before.drafts)
  assert.deepEqual(continued.mainDraft, before.mainDraft)
  await until('document.querySelector(".global-focus-surface:not([hidden])")?.textContent.includes("请先核对准确引用")')
  await capture('13-original-worker-after-transfer', 'document.querySelector(".global-focus-surface")')
  await read('window.moteNavigationCapture.restore(); window.moteNavigationCapture.working()')
  await until(panel)
  await click('js:' + button('主对话'))
  await until('[...document.querySelectorAll("[contenteditable=true]")].some(n=>n.checkVisibility()&&n.textContent.includes("还有一个问题"))', 'Original Main draft is visible again')
  await capture('14-original-main-return')
  await click('js:[...document.querySelectorAll("[contenteditable=true]")].find(n=>n.checkVisibility()&&n.textContent.includes("还有一个问题"))')
  win.webContents.selectAll(); await win.webContents.insertText('Restart retains this original draft')
  await until('window.moteNavigationCapture.facts().mainDraft.savedPrompt==="Restart retains this original draft"', 'Production durable Main draft writer')
  result.passed = true
 } catch (error) { result.failure = { message: error.message, stack: error.stack }; if(win) { result.dom = await win.webContents.executeJavaScript('document.body.innerText').catch(()=>null); await fs.writeFile(path.join(evidence, 'failed.png'), (await win.webContents.capturePage()).toPNG()).catch(()=>{}) } }
 finally { await fs.writeFile(path.join(evidence, restoring ? 'renderer-restart-result.json' : 'renderer-result.json'), JSON.stringify(result, null, 2)); win?.destroy(); app.quit() }
})
