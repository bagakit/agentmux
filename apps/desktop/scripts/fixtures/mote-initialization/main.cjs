const { app, BrowserWindow, Menu } = require('electron')
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict')
const [html, privateRoot, phase, evidence] = process.argv.slice(2)
const profileOnly = process.env.MOTE_INITIALIZATION_PROFILE_ONLY === '1'
const profileConversations = process.env.MOTE_PROFILE_CONVERSATIONS === '1'
const profileThreads = profileConversations && process.env.MOTE_PROFILE_THREADS === '1'
app.setPath('userData', path.join(privateRoot, 'user-data'))
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const result = { passed: false, phase, profileOnly, profileConversations, pid: process.pid, frames: [], input: [], errors: [] }
app.whenReady().then(async () => {
  let win
  try {
    Menu.setApplicationMenu(null)
    win = new BrowserWindow({ width: 1180, height: 820, useContentSize: true, show: false,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } })
    win.webContents.on('console-message', (_event, level, message) => { if (level >= 2) result.errors.push(String(message)) })
    await win.loadFile(html, { query: { phase: 'initialization-' + phase, ...(profileConversations ? { 'profile-conversations': '1' } : {}),
      ...(profileThreads ? { 'profile-threads': '1' } : {}) } })
    const read = expression => win.webContents.executeJavaScript(expression)
    const until = async expression => {
      const end = Date.now() + 12000
      do { if (await read('Boolean(' + expression + ')')) return; await pause(25) } while (Date.now() < end)
      const snapshot = await read(`({setup:window.sharedFrameSetup,profile:[...document.querySelectorAll('[aria-label="Mote profile"]')].find(e=>e.getClientRects().length)?.innerText,body:document.body.innerText.slice(-1500)})`)
      throw Error('Original App did not settle: ' + expression + '; ' + JSON.stringify(snapshot))
    }
    await until('window.moteInit?.ready && document.querySelector("[data-mote-page]")')
    win.showInactive(); win.webContents.debugger.attach('1.3')
    const input = (method, params) => win.webContents.debugger.sendCommand(method, params)
    await input('Emulation.setFocusEmulationEnabled', { enabled: true })
    await pause(250)
    result.baseline = await read('window.moteInit.facts()')
    const lifecycleCounts = calls => Object.fromEntries(['stop', 'launchAgent', 'launchTerminal', 'write', 'submitPrompt'].map(operation => [operation, calls.filter(call => call.operation === operation).length]))
    const visible = 'e=>!e.closest("[hidden],[inert],[aria-hidden=true]")&&e.getClientRects().length'
    const button = (label, scope = 'document') => `[...${scope}.querySelectorAll('button,[role="tab"]')].filter(${visible}).find(e=>e.getAttribute('aria-label')===${JSON.stringify(label)}||e.textContent.trim()===${JSON.stringify(label)})`
    const click = async (expression, settle = 160, scroll = true, modifiers = 0) => {
      const point = await read(`(()=>{const e=${expression};if(!e)throw Error('Missing original control: '+${JSON.stringify(expression)});if(${scroll})e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;if(r.width<=0||r.height<=0||!e.contains(document.elementFromPoint(x,y)))throw Error('Unreachable original control: '+${JSON.stringify(expression)});return{x,y}})()`)
      for (const type of ['mousePressed', 'mouseReleased']) await input('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1, modifiers })
      result.input.push({ kind: 'click', expression, ...(modifiers ? { modifiers } : {}) }); if (settle) await pause(settle)
    }
    const key = async (name, settle = 160) => {
      const key = name === 'Space' ? ' ' : name
      const text = { Enter: '\r', Space: ' ' }[name]
      const windowsVirtualKeyCode = { Escape: 27, Enter: 13, Space: 32, Tab: 9, End: 35 }[name]
      const params = { key, code: name, windowsVirtualKeyCode }
      await input('Input.dispatchKeyEvent', text ? { ...params, type: 'keyDown', text, unmodifiedText: text } : { ...params, type: 'rawKeyDown' })
      await input('Input.dispatchKeyEvent', { ...params, type: 'keyUp' })
      result.input.push({ kind: 'key', name }); if (settle) await pause(settle)
    }
    const capture = async (name, settle = 150) => {
      if (settle) await pause(settle)
      const facts = await read('window.moteInit.facts()')
      result.lastFacts = facts
      assert.ok(facts.tabs['original-initialization-tab'], 'Original Tab remains')
      // Preserve ordinary initialization/prewarming; compare only new requests
      // against the settled original App, never a lifetime total.
      assert.deepEqual(lifecycleCounts(facts.calls), lifecycleCounts(result.baseline.calls), 'Profile/Quick actions add no lifecycle or input request')
      const file = phase + '-' + name + '.png'
      await fs.writeFile(path.join(evidence, file), (await win.webContents.capturePage()).toPNG())
      result.frames.push({ name, file, page: facts.profilePage, theme: facts.theme, dimensions: win.getContentSize(), drafts: facts.drafts })
    }
    const profile = async () => {
      await click(button('Profile', 'document.querySelector(".mote-space-frame__header")'))
      await until('document.querySelector("[data-mote-page=profile]")')
    }
    if (profileConversations) {
      await require(profileThreads ? './profile-threads.cjs' : './profile-conversations.cjs')({ phase, evidence, result, win, read, until, input, pause, key, click, button, capture, profile, visible })
      assert.deepEqual(lifecycleCounts((await read('window.moteInit.facts()')).calls), lifecycleCounts(result.baseline.calls),
        'The entire Profile and switcher journey preserves healthy Runs and does not submit input')
      result.passed = true
      return
    }
    const summary = 'document.querySelector(".mote-settings__priority summary")'
    const body = 'document.querySelector(".mote-quick-mode-dialog__body")'
    const profileBody = 'document.querySelector(".mote-details__content:has(.mote-profile:not([hidden]))")'
    const settingsEntry = profileBody + '.querySelector("[data-mote-settings-entry=settings]")'
    const foldFacts = `(()=>{
      const row=${summary}, dialog=row.closest('.mote-quick-mode-dialog'), disclosure=row.parentElement, body=${body}
      const first=disclosure.querySelector('.mote-executor-priority li'), description=disclosure.querySelector('.mote-executor-priority > p')
      const trigger=row.getBoundingClientRect(), content=first.getBoundingClientRect(), viewport=body.getBoundingClientRect()
      return { open:disclosure.open, height:disclosure.getBoundingClientRect().height-trigger.height,
        fullHeight:disclosure.querySelector('.mote-executor-priority').getBoundingClientRect().height,
        angle:parseFloat(getComputedStyle(row.lastElementChild).rotate)||0, dialogTop:dialog.getBoundingClientRect().top,
        triggerTop:trigger.top, triggerBottom:trigger.bottom, firstTop:content.top, firstBottom:content.bottom,
        triggerHit:row.contains(document.elementFromPoint(trigger.left+trigger.width/2,trigger.top+trigger.height/2)),
        descriptionTop:description.getBoundingClientRect().top,
        firstHit:first.contains(document.elementFromPoint(content.left+content.width/2,content.top+content.height/2)),
        viewportTop:viewport.top, viewportBottom:viewport.bottom,
        scroll:body.scrollTop, outerScroll:document.scrollingElement.scrollTop, focused:document.activeElement===row,
        focusVisible:row.matches(':focus-visible'), column:body.scrollWidth<=body.clientWidth,
        foldDuration:getComputedStyle(disclosure,'::details-content').transitionDuration }
    })()`
    const midway = value => value.open && value.height > 2 && value.height < value.fullHeight - 2
    const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1.1, `${message}: ${actual} vs ${expected}`)
    const readFold = async () => read(foldFacts)
    const atFold = async (condition, label) => {
      for (let i = 0; i < 50; i++) {
        const current = await readFold()
        if (condition(current)) return current
        await pause(12)
      }
      throw Error(`${label}: ${JSON.stringify(await readFold())}`)
    }
    const atRest = async open => atFold(value => value.open === open && (open
      ? value.height >= value.fullHeight - .5 && value.angle === 90
      : value.height === 0 && value.angle === 0), 'Disclosure settles')
    const runWideFold = async () => {
      const closed = await readFold()
      assert.equal(closed.open, false)
      await input('Animation.enable')
      await input('Performance.enable')
      const metrics = async () => Object.fromEntries((await input('Performance.getMetrics')).metrics.filter(({ name }) => /^(Layout|RecalcStyle)(Count|Duration)$/.test(name)).map(({ name, value }) => [name, value]))
      const before = await metrics()
      await click(summary, 0, false)
      const opened = await atRest(true)
      const after = await metrics()
      assert.ok(opened.height > 30, JSON.stringify(opened))
      near(opened.triggerTop, closed.triggerTop, 'Wide trigger stays still')
      near(opened.dialogTop, closed.dialogTop, 'Wide dialog stays still')
      assert.equal(opened.scroll, closed.scroll)
      const settled = Object.fromEntries(Object.keys(before).map(name => [name, after[name] - before[name]]))
      await click(summary, 0, false)
      await atRest(false)
      await input('Animation.setPlaybackRate', { playbackRate: .25 })
      try {
        await click(summary, 0, false)
        const intermediate = await atFold(value => midway(value) && value.height > value.fullHeight / 3,
          'Actual CSS disclosure yields an intermediate height')
        assert.ok(intermediate.angle > 0 && intermediate.angle < 90, JSON.stringify(intermediate))
        near(intermediate.triggerTop, closed.triggerTop, 'Intermediate trigger stays still')
        near(intermediate.dialogTop, closed.dialogTop, 'Intermediate dialog stays still')
        await input('Animation.setPlaybackRate', { playbackRate: 0 })
        await capture('priority-opening-intermediate-dark-wide', 0)
        await click(summary, 0, false)
        await input('Animation.setPlaybackRate', { playbackRate: .25 })
        const reversing = await atFold(value => !value.open && value.height > 2 && value.height < value.fullHeight - 2,
          'Mid-flight reversal continues through a closing height')
        const reversed = await atRest(false)
        near(reversed.triggerTop, closed.triggerTop, 'Reversed trigger stays still')
        assert.equal(reversed.angle, 0)
        result.fold = { closed, opened, intermediate, reversing, reversed, metrics: settled }
      } finally {
        await input('Animation.setPlaybackRate', { playbackRate: 1 })
      }
      await read(summary + '.focus({preventScroll:true})')
      await key('Enter', 0)
      const keyboardOpen = await atRest(true)
      assert.equal(keyboardOpen.focused, true)
      assert.equal(keyboardOpen.focusVisible, true)
      await key('Tab')
      assert.equal(await read('document.activeElement.closest(".mote-executor-priority")!==null'), true, 'Tab enters open native content')
      await read(summary + '.focus({preventScroll:true})')
      await key('Space', 0)
      assert.equal((await atRest(false)).focused, true)
      await key('Tab')
      assert.equal(await read('document.activeElement.closest(".mote-executor-priority")===null'), true, 'Tab skips closed native content')
      await read(`(()=>{const style=document.createElement('style');style.id='mote-motion-mutation';style.textContent='.mote-settings__priority::details-content{transition:none!important}';document.head.append(style)})()`)
      await click(summary, 0, false)
      const snapped = await readFold()
      assert.equal(midway(snapped), false, 'Removing CSS height motion defeats the intermediate-frame witness')
      assert.equal(snapped.foldDuration, '0s')
      assert.ok(snapped.height > 30, JSON.stringify(snapped))
      await click(summary, 0, false)
      await read('document.getElementById("mote-motion-mutation").remove()')
      await atRest(false)
      result.fold.mutationWithoutHeightTransition = snapped
    }
    const runShortFold = async () => {
      win.setContentSize(332, 480)
      await pause(150)
      const baseline = await readFold()
      const height = Math.ceil(win.getContentSize()[1] - (baseline.viewportBottom - baseline.triggerBottom) + 16)
      win.setContentSize(332, height)
      await pause(180)
      const before = await readFold()
      assert.ok(before.viewportBottom - before.triggerBottom >= 0 && before.viewportBottom - before.triggerBottom < 34, JSON.stringify(before))
      await read(summary + '.focus({preventScroll:true})')
      await key('Space', 0)
      const opened = await atFold(value => value.open && value.scroll > before.scroll && value.firstBottom <= value.viewportBottom + 1,
        'Reduced-motion short window reveals the first Executor in the original scroll area')
      assert.equal(opened.foldDuration, '0s')
      near(opened.height, opened.fullHeight, 'Reduced-motion content reaches final height immediately')
      near(opened.dialogTop, before.dialogTop, 'Short dialog retains its top')
      assert.equal(opened.angle, 90)
      assert.equal(opened.outerScroll, before.outerScroll)
      assert.equal(opened.focused, true)
      assert.equal(opened.column, true)
      const fits = opened.firstBottom - opened.triggerTop <= opened.viewportBottom - opened.viewportTop
      assert.ok(fits, 'The short viewport has room for the trigger and the first Executor')
      assert.ok(opened.triggerHit && opened.triggerTop >= opened.viewportTop, JSON.stringify(opened))
      assert.ok(opened.firstHit && opened.firstTop >= opened.viewportTop, JSON.stringify(opened))
      assert.ok(opened.descriptionTop >= opened.firstBottom, JSON.stringify(opened))
      near(opened.firstBottom, opened.viewportBottom, 'Scroll exposes just the first Executor')
      await capture('priority-first-executor-revealed-light-short', 0)
      await key('Space', 0)
      await atRest(false)
      await read(`(()=>{const viewport=${body};viewport.scrollTop=${before.scroll};
        const scroll=Object.getOwnPropertyDescriptor(Element.prototype,'scrollTop');
        Object.defineProperty(viewport,'scrollTop',{configurable:true,get(){return scroll.get.call(viewport)},set(){}})
      })()`)
      let clipped
      try {
        await key('Space', 0)
        await atRest(true)
        await pause(80)
        clipped = await readFold()
        assert.equal(clipped.scroll, before.scroll)
        assert.ok(clipped.firstBottom > clipped.viewportBottom + 5, 'Blocking the body scroll write clips the first Executor')
        await key('Space', 0)
        await atRest(false)
      } finally {
        await read('delete ' + body + '.scrollTop')
      }
      result.fold.short = { before, opened, height, mutationWithoutBodyScroll: clipped }
      win.setContentSize(332, 480)
      await pause(150)
      await key('Space', 0)
      await atRest(true)
    }
    if (phase === 'restore') {
      result.restored = await read('window.moteInit.facts()')
      const original = JSON.parse(await fs.readFile(path.join(evidence, 'seed.json'), 'utf8')).original
      assert.deepEqual(result.restored.drafts, original.drafts, 'The exact original persistent draft returns in a second process')
      const drafts = Object.values(result.restored.drafts).filter(value => value.moteProfile)
      assert.equal(drafts.length, 1); assert.equal(drafts[0].moteProfile.name, 'Mote retained profile draft')
      assert.ok(drafts[0].moteProfile.body.includes('Original draft survives the process restart.'))
      await profile(); await click(button('Edit profile'))
      await until('document.querySelector(".mote-profile-dialog input")?.value==="Mote retained profile draft"')
      await capture('restored-profile-draft-dark-wide')
      result.passed = true; return
    }
    for (const [theme, width, height] of [['dark', 1180, 820], ['dark', 420, 740], ['light', 1180, 820], ['light', 420, 740]]) {
      win.setContentSize(width, height); await read(`window.moteInit.theme(${JSON.stringify(theme)})`); await pause(180)
      if (!profileOnly) {
        await click(button('Discussion', 'document.querySelector(".mote-space-frame__header")'))
        await click(button('Mote 设置'), 25)
        await until('document.querySelector(".mote-quick-mode-dialog") && [...document.querySelectorAll(".mote-quick-mode-dialog button")].some(e=>e.textContent==="Save and continue"&&!e.disabled)')
        if (theme === 'dark' && width === 1180) await capture('quick-opening-intermediate-dark-wide', 0)
        await capture('quick-' + theme + '-' + (width > 600 ? 'wide' : 'narrow'))
        if (theme === 'dark' && width === 1180) {
          await runWideFold()
          await click(summary)
          await until('document.querySelector(".mote-settings__priority[open] .mote-executor-priority")')
          await click(button('Add Executor'))
          await until('document.querySelector("[role=option][data-value=research]")')
          await click('document.querySelector("[role=option][data-value=research]")')
          await click(button('Move 研究助手 · 长文整理与资料分析 up'))
          await until('document.querySelector(".mote-settings__priority summary").textContent.includes("研究助手 · 长文整理与资料分析 +1")')
          await capture('quick-executors-dark-wide')
          win.setContentSize(332, 610)
          await capture('quick-executors-dark-narrow')
          await click(button('Remove 研究助手 · 长文整理与资料分析'))
          win.setContentSize(width, height)
          await click('document.querySelector(".mote-settings__priority summary")')
          const care = 'document.querySelector(".mote-quick-mode-dialog [role=switch]")'
          const enabled = await read(care + '.checked')
          await click(care)
          assert.equal(await read(care + '.checked'), !enabled)
          await capture('quick-edited-dark-wide')
          await click(care)
          assert.equal(await read('document.querySelector(".mote-quick-mode-dialog header").textContent.includes("Unsaved changes")'), false)
        }
        await key('Escape')
      }
      await profile()
      if (!profileOnly) {
        const size = width > 600 ? 'wide' : 'narrow'
        await until(profileBody + '?.querySelector("[data-mote-settings-entry=settings]")')
        await read(profileBody + '.scrollTo(0,0)')
        await pause(80)
        assert.equal(await read(profileBody + '.scrollTop'), 0)
        await capture('profile-first-viewport-' + theme + '-' + size, 0)
        if (theme === 'light') {
          await click(settingsEntry, 160, false)
          await until('document.querySelector(".mote-quick-mode-dialog")')
          await key('Escape')
          await until('!document.querySelector(".mote-quick-mode-dialog") && document.activeElement===' + settingsEntry)
          assert.equal(await read(profileBody + '.scrollTop'), 0)
          assert.equal(await read('window.moteInit.facts().profilePage'), 'profile')
          const cooperation = 'document.querySelector("[data-mote-settings-entry=priority]")'
          await read(cooperation + '.scrollIntoView({block:"center"})')
          await capture('profile-cooperation-' + theme + '-' + size)
        }
      }
      await click(button('Edit profile'))
      await until('document.querySelector(".mote-profile-dialog input")?.value==="Mote"')
      assert.equal(await read('window.moteInit.facts().profilePage'), 'profile')
      await capture('profile-' + theme + '-' + (width > 600 ? 'wide' : 'narrow'))
      await key('Escape')
    }
    await input('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    if (!profileOnly) {
      await click(button('Mote settings'))
      await until('document.querySelector(".mote-quick-mode-dialog")')
      await capture('quick-reduced-motion-light-narrow')
      await runShortFold()
      await capture('quick-executors-light-short')
      const interval = 'document.querySelector(".mote-quick-mode__interval input")'
      await click(interval)
      const scrollBeforeError = await read(`({ body: ${body}.scrollTop, outer: document.scrollingElement.scrollTop })`)
      await read(interval + '.select()')
      await input('Input.insertText', { text: '0' })
      await until(interval + '.getAttribute("aria-invalid")==="true"')
      const intervalFacts = () => read(`(()=>{
        const field=${interval}, viewport=${body}, error=document.getElementById(field.getAttribute('aria-describedby'))
        return { text:error?.textContent, role:error?.getAttribute('role'), error:error?.getBoundingClientRect().toJSON(),
          field:field.getBoundingClientRect().toJSON(), body:viewport.getBoundingClientRect().toJSON(),
          scroll:viewport.scrollTop, outer:document.scrollingElement.scrollTop, focused:document.activeElement===field }
      })()`)
      const assertVisibleInterval = facts => {
        assert.equal(facts.role, 'alert')
        assert.match(facts.text, /whole number of minutes/)
        assert.ok(facts.field.top >= facts.body.top && facts.error.bottom <= facts.body.bottom, JSON.stringify(facts))
        assert.equal(facts.focused, true)
        assert.equal(facts.outer, scrollBeforeError.outer)
        near(facts.error.bottom, facts.body.bottom, 'Short dialog reveals only the clipped interval message')
      }
      const invalid = await intervalFacts()
      assertVisibleInterval(invalid)
      assert.ok(invalid.scroll > scrollBeforeError.body, JSON.stringify(invalid))
      await capture('quick-invalid-interval-light-short', 0)
      const point = await read(`(()=>{const rect=${body}.getBoundingClientRect();return{x:rect.x+rect.width/2,y:rect.y+rect.height/2}})()`)
      await input('Input.dispatchMouseEvent', { type: 'mouseWheel', ...point, deltaX: 0, deltaY: -1000 })
      await until(body + '.scrollTop===0')
      await click(button('Save and continue', 'document.querySelector(".mote-quick-mode-dialog")'), 0, false)
      await until('document.activeElement===' + interval)
      const afterSave = await intervalFacts()
      assertVisibleInterval(afterSave)
      await key('Escape')
      await click(button('Mote settings'))
      await until(interval + '?.getAttribute("aria-invalid")==="true"')
      const reopened = await intervalFacts()
      assert.equal(reopened.focused, false, 'Restoring an invalid draft keeps the dialog entry focus')
      assert.equal(reopened.scroll, 0, 'Restoring an invalid draft does not move the original scroll area')
      result.interval = { scrollBeforeError, invalid, afterSave, reopened }
      await click(interval)
      await read(interval + '.select()')
      await input('Input.insertText', { text: '30' })
      await until(interval + '.getAttribute("aria-invalid")!=="true"')
      await read('document.querySelector(".mote-quick-mode-dialog__body").scrollTo(0,10000)')
      await capture('quick-files-light-short')
      await key('Escape')
      win.setContentSize(420, 740)
    }
    await click(button('Edit profile')); await until('document.querySelector(".mote-profile-dialog")')
    await capture('profile-reduced-motion-light-narrow')
    if (!profileOnly) {
      win.setContentSize(332, 480)
      await pause(150)
      const footer = await read(`(()=>{
        const panel=document.querySelector('.mote-profile-dialog'), body=panel.querySelector('.mote-profile-dialog__body'), footer=panel.querySelector('footer')
        const note=footer.querySelector('span').getBoundingClientRect(), save=footer.querySelector('button[type=submit]'), action=save.getBoundingClientRect()
        const box=footer.getBoundingClientRect(), style=getComputedStyle(footer), bodyStyle=getComputedStyle(body)
        return { footerInset:style.paddingInlineStart, bodyInset:bodyStyle.paddingInlineStart, bottom:box.bottom, height:innerHeight,
          noteBottom:note.bottom, actionTop:action.top, actionHit:save.contains(document.elementFromPoint(action.x+action.width/2,action.y+action.height/2)) }
      })()`)
      assert.equal(footer.footerInset, '20px')
      assert.equal(footer.footerInset, footer.bodyInset)
      assert.ok(footer.bottom <= footer.height && footer.noteBottom <= footer.actionTop && footer.actionHit, JSON.stringify(footer))
      result.profileFooter = footer
      await capture('profile-footer-light-short', 0)
    }
    const fill = async (selector, value) => {
      await click('document.querySelector(' + JSON.stringify(selector) + ')')
      await read(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.select();return{start:e.selectionStart,end:e.selectionEnd}})()`)
      await input('Input.insertText', { text: value }); await pause(80)
    }
    await fill('[aria-label="Mote name"]', 'Mote retained profile draft')
    await fill('[aria-label="Mote profile and working notes"]', 'Original draft survives the process restart.\n\n## Original context\nKeep the same Mote and its original workface.')
    await click(button('Cancel', 'document.querySelector(".mote-profile-dialog")'))
    if (!profileOnly) {
      await click(button('Discussion', 'document.querySelector(".mote-space-frame__header")')); await click(button('Mote 设置'))
      await until('[...document.querySelectorAll(".mote-quick-mode-dialog button")].some(e=>e.textContent==="Save and continue"&&!e.disabled)')
      await click(button('Save and continue', 'document.querySelector(".mote-quick-mode-dialog")'))
      await until('!document.querySelector(".mote-quick-mode-dialog") && document.querySelector("[data-mote-page=discussion]")')
      await capture('continued-welcome-light-narrow')
    }
    await until('window.sharedFrameProof.persistence().spatial?.graph.tabs.some(tab=>tab.tabId==="original-initialization-tab")')
    result.original = await read('window.moteInit.facts()'); result.persisted = await read('window.sharedFrameProof.persistence()')
    result.passed = true
  } catch (error) { result.failure = { message: error.message, stack: error.stack } }
  finally {
    await fs.writeFile(path.join(evidence, phase + '.json'), JSON.stringify(result, null, 2))
    if (win && !win.isDestroyed()) { win.webContents.session.flushStorageData(); win.destroy() }
    app.exit(result.passed ? 0 : 1)
  }
})
