const { app, BrowserWindow, Menu, session } = require('electron')
const { writeFile } = require('node:fs/promises')
const { join } = require('node:path')
const assert = require('node:assert/strict')

const [html, evidence] = process.argv.slice(2)
const contextProof = process.argv.includes('--context')
const hookProof = process.argv.includes('--hooks')
const occurrenceProof = process.argv.includes('--occurrences')
const assignmentProof = process.argv.includes('--assignments')
const subscriptionProof = process.argv.includes('--subscriptions')
assert(evidence?.includes('/capture-'))
app.setPath('userData', join(evidence, 'userData'))
Menu.setApplicationMenu(null)
const result = { passed: false, captureOnly: true, images: [], observations: {}, mutations: [], errors: [] }
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

app.whenReady().then(async () => {
  try {
    session.defaultSession.webRequest.onBeforeRequest((request, callback) => callback({ cancel: !['file:', 'data:', 'blob:', 'devtools:'].includes(new URL(request.url).protocol) }))
    const win = new BrowserWindow({ width: 1440, height: 900, show: false, useContentSize: true,
      titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
      webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } })
    win.webContents.on('console-message', (_event, info) => { if (info.level === 'error') result.errors.push(info.message) })
    await win.loadFile(html, { query: { workspacePath: join(evidence, 'workspace'), scenario: contextProof ? 'calendar-context' : hookProof ? 'calendar-hooks' : occurrenceProof ? 'calendar-occurrences' : subscriptionProof ? 'calendar-subscriptions' : assignmentProof ? 'calendar-assignments' : 'calendar-density' } })
    win.webContents.focus()
    const read = async script => {
      try { return await win.webContents.executeJavaScript(script) }
      catch (cause) { throw new Error('Renderer observation failed: ' + script, { cause }) }
    }
    const locator = selector => `document.querySelector(${JSON.stringify(selector)})`
    const control = (selector, text) => `[...document.querySelectorAll(${JSON.stringify(selector)})].find(element=>element.textContent.trim()===${JSON.stringify(text)})`
    const waitFor = async (expression, label) => {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (await read(expression)) return
        await pause(30)
      }
      if (hookProof) result.observations = await read('({ hidden: document.hidden, calendar: document.querySelector(".mote-calendar")?.innerText, methods: window.moteCalendarScene.facts().calls.map(call=>call.method) })')
      throw new Error('Missing original renderer state: ' + label)
    }
    const settleMotion = () => read('Promise.allSettled(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished))')
    const click = async (expression, verticalFraction = 0.5) => {
      await waitFor(`(${expression})?.getBoundingClientRect().width>0`, 'visible action '+expression)
      await read(`(${expression}).scrollIntoView({block:'nearest',inline:'nearest'})`)
      const hitPoint = `(()=>{const el=${expression};if(!el)return null;const rect=el.getBoundingClientRect(),
        x=Math.round(rect.x+rect.width/2),y=Math.round(rect.y+rect.height*${verticalFraction}),hit=document.elementFromPoint(x,y);
        return hit===el||el.contains(hit)?{x,y}:null})()`
      await waitFor(hitPoint,'unobstructed action '+expression)
      const point = await read(hitPoint)
      win.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point })
      win.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point })
    }
    const capture = async name => {
      await read('document.fonts.ready.then(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))')
      const image = await win.capturePage()
      const file = name + '.png'
      await writeFile(join(evidence, file), image.resize({ width: Math.min(1440, win.getContentSize()[0]), quality: 'best' }).toPNG())
      result.images.push(file)
    }
    const modes = '[aria-label="Calendar view"] button'
    const dialog = locator('[role="dialog"][aria-label="New arrangement"]')
    const calendar = locator('[aria-label="Mote calendar"]')
    const key = code => {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: code })
      if (code === 'Enter') win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' })
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: code })
    }
    const dimensions = () => read(`(()=>{
      const panel=${calendar}.getBoundingClientRect(), canvas=document.querySelector('.mote-calendar__canvas').getBoundingClientRect()
      const scroll=document.querySelector('.mote-calendar__week-scroll').getBoundingClientRect()
      return {width:panel.width,canvasWidth:canvas.width,bottomGap:panel.bottom-scroll.bottom,scrollHeight:scroll.height}
    })()`)
    const reach = async expression => {
      const hit = await read(`(()=>{const el=${expression},r=el?.getBoundingClientRect(); if(!r||!r.width||!r.height)return false;
        const target=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return target===el||el.contains(target)})()`)
      assert.equal(hit,true,'Reachable action: ' + expression)
    }
    const view = async name => {
      await click(control(modes, name))
      await waitFor(`(${control(modes,name)})?.getAttribute('aria-selected')==='true'`, name+' view')
    }
    const verifyEventSurface = async (selector, declaration, reason) => {
      await waitFor(`${locator(selector)}?.getBoundingClientRect().width>0`, 'rendered event ' + selector)
      const inspect = async () => {
        const style = await read(`(() => {const s=getComputedStyle(${locator(selector)});return {
          start:s.borderInlineStartWidth,end:s.borderInlineEndWidth,fill:s.backgroundColor,image:s.backgroundImage
        }})()`)
        assert.equal(style.start, style.end, 'Rendered event has a one-sided stripe')
        assert.ok(style.fill !== 'rgba(0, 0, 0, 0)' || style.image !== 'none', 'Rendered event has no surface fill')
      }
      await inspect()
      const sheet = await win.webContents.insertCSS(`${selector} { ${declaration}; transition:none!important; }`)
      try {
        await assert.rejects(inspect, reason)
      } finally {
        await win.webContents.removeInsertedCSS(sheet)
      }
      await inspect()
      result.mutations.push({ selector, declaration, rejected: reason.source, restored: true })
    }
    await waitFor(`!!${control('[role="tab"]', 'Calendar')}`, 'Calendar tab')
    await click(control('[role="tab"]', 'Calendar'))
    if (contextProof) {
      const trigger = locator('.mote-calendar__context'), panel = locator('.mote-context')
      const toggle = locator('.mote-context [role=switch]')
      const facts = 'window.moteCalendarScene.facts()'
      const initial = await read(facts)
      await waitFor(trigger+'?.getBoundingClientRect().width > 0','context trigger')
      await settleMotion()
      await reach(trigger)
      await capture('context-toolbar')
      assert.equal(await read(facts+'.calls.some(c=>c.method.startsWith("context."))'),false)
      const slow = await win.webContents.insertCSS('.mote-context[data-state="open"]{animation-duration:1800ms!important}')
      await click(trigger)
      await waitFor(toggle+'?.checked','original subscription')
      const opacity = await read(`(async () => {
        const anim=${panel}.getAnimations().find(a=>a.animationName==='dialog-surface-enter')
        anim.pause()
        await anim.ready
        anim.currentTime=Number(anim.effect.getTiming().duration)/2
        window.contextOpening=anim
        return Number(getComputedStyle(${panel}).opacity)
      })()`)
      assert.ok(opacity>0 && opacity<1)
      await capture('context-enter')
      await read('window.contextOpening.finish()')
      await win.webContents.removeInsertedCSS(slow)
      await settleMotion()
      await capture('context-receiving')
      await click(toggle)
      await waitFor(toggle+'?.checked===false','paused')
      await settleMotion()
      await capture('context-paused')
      key('Escape')
      await waitFor('!'+panel+'&& document.activeElement==='+trigger,'restored focus')
      win.webContents.debugger.attach('1.3')
      await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{ features:[{ name:'prefers-reduced-motion',value:'reduce' }] })
      await read('window.moteCalendarScene.theme("light")')
      win.setContentSize(390,670)
      await waitFor('window.innerWidth===390','narrow window')
      await settleMotion()
      await reach(trigger)
      await reach(locator('.mote-calendar__saved-button'))
      await reach(locator('.mote-calendar__discover-button'))
      await reach(locator('.mote-calendar__create'))
      await capture('context-toolbar-narrow')
      await click(trigger)
      await waitFor(toggle+'?.checked===false','paused after reopen')
      await click(toggle)
      await waitFor(toggle+'?.checked','resumed')
      await settleMotion()
      assert.ok(await read('[...document.querySelectorAll(".mote-context .context-delivery strong")].every(el => el.getClientRects().length===1 && el.offsetHeight<24)'))
      await capture('context-resumed-narrow')
      assert.equal(await read(panel+'.scrollWidth<='+panel+'.clientWidth'),true)
      const final = await read(facts)
      assert.deepEqual(final.sessions,initial.sessions)
      assert.deepEqual(final.drafts,initial.drafts)
      assert.deepEqual(final.records,initial.records)
      const calls = final.calls.filter(item=>item.method.startsWith('context.'))
      assert.deepEqual(calls.map(item=>item.method),['context.ls','context.delivery','context.ls','context.delivery'])
      assert.deepEqual([calls[1],calls[3]].map(({params})=>[params.subscriptionId,params.receiving,params.expectedRevision]),
        [['sub-0',false,2],['sub-0',true,3]])
      result.observations = { calls,opacity,focusRestored:true,wide:[1440,900],narrow:[390,670],reducedMotion:true }
      assert.deepEqual(result.errors,[])
      result.passed = true
      return
    }
    if (subscriptionProof) {
      await view('Upcoming')
      const thread = '[data-schedule-id="calendar-thread-preview"]'
      const original = control(thread + ' button', 'Open original Thread')
      await waitFor(locator(thread) + '?.innerText.includes("Review project evidence")', 'the saved scheduled Thread in Calendar')
      await click(locator(thread + ' summary'))
      await waitFor(original + '?.getBoundingClientRect().width>0', 'original Thread action in Calendar')
      await read(original + '.scrollIntoView({block:"center"})')
      await reach(original)
      await capture('subscriptions-main-thread-wide')
      win.setContentSize(420, 680)
      await read(original + '.scrollIntoView({block:"center"})')
      await reach(original)
      await capture('subscriptions-main-thread-narrow')
      win.setContentSize(1440, 900)
      await click(original)
      await waitFor(locator('[data-fixture-session="1"]') + '.getAttribute("aria-pressed") === "true"', 'the original Thread conversation')
      await click(locator('[data-fixture-session="0"]'))
      await click(control('[role="tab"]', 'Calendar'))
      await view('Month')
    }
    if (hookProof) {
      const point = locator('button[data-hook]')
      const reader = locator('.mote-calendar__day')
      const selected = locator('[data-focus-event="hook:2"]')
      await waitFor('!!document.querySelector("[data-mote-date]")', 'month grid')
      const yesterday = await read("new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(window.moteCalendarScene.facts().now-86400000)")
      if (!await read('!!' + locator('[data-mote-date="' + yesterday + '"]'))) await click(locator('[aria-label="Previous month"]'))
      await waitFor(point + '?.title.includes("Chat events ×2")', 'day summary of two actual hook receipts')
      await verifyEventSurface('button[data-hook]', 'background:transparent!important', /no surface fill/)
      await read(point + '.scrollIntoView({block:"center"})')
      await settleMotion()
      await capture('hooks-month-wide')
      await click(point)
      await waitFor(selected + '?.innerText.includes("Group messages")', 'the latest selected hook')
      await settleMotion()
      await click(selected)
      await waitFor(reader + '?.innerText.includes("automation-input-2")', 'original hook submission')
      await waitFor('document.querySelectorAll("[data-event-kind=hook]").length===2 && !!document.querySelector("[data-event-schedule=maintenance]")', 'hook and schedule receipts in the same period')
      await settleMotion()
      await capture('hooks-period-wide')
      const inspectMatches = async suffix => {
        await click(control('.mote-calendar__reader-action', 'Show matches'))
        await waitFor(reader + '?.innerText.includes("Message deleted")', 'exact receipt matches')
        await read(control('.mote-calendar__reader-action', 'Hide matches') + '.scrollIntoView({block:"start"})')
        await settleMotion()
        await capture('hooks-matches-' + suffix)
      }
      await inspectMatches('wide')
      key('Escape')
      await waitFor(reader + '.hidden && document.activeElement===' + point, 'focus restored to selected day summary')
      await settleMotion()
      await view('Day')
      win.webContents.debugger.attach('1.3')
      await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
      win.setContentSize(420, 760)
      await read('window.moteCalendarScene.theme("light")')
      const hour = locator('[data-calendar-hour="' + yesterday + ':9"]')
      await waitFor(hour + '?.querySelector("[data-hook]")', 'recorded hooks in the original hour')
      await waitFor('!' + calendar + '.innerText.includes("Reading recorded events…") && !' + calendar + '.innerText.includes("Recorded events partially available")', 'complete original schedule summary')
      await read(hour + '.scrollIntoView({block:"center"})')
      await settleMotion()
      await capture('hooks-hour-narrow')
      await click(hour)
      const row = locator('[data-event-kind="hook"] button')
      await click(row)
      await waitFor(reader + '?.innerText.includes("heartbeat-input-1")', 'first hourly receipt expanded')
      await settleMotion()
      await capture('hooks-period-narrow')
      await click('document.querySelectorAll("[data-event-kind=hook] .mote-calendar__event")[1]')
      await settleMotion()
      await waitFor(reader + '?.innerText.includes("member-automation")', 'configured Agent and receiving Session')
      await read(control('.mote-calendar__reader-action', 'Open original discussion') + '.scrollIntoView({block:"center"})')
      await settleMotion()
      await capture('hooks-destination-narrow')
      await inspectMatches('narrow')
      key('Escape')
      await waitFor(reader + '.hidden', 'close period before scheduling')
      await click(locator('button[aria-label="New arrangement"]'))
      const policy = locator('select[aria-label="Schedule Thread"]')
      await waitFor(policy + '?.value==="reuse"', 'original dedicated Thread default')
      await read(policy + '.value="shared";' + policy + '.dispatchEvent(new Event("change",{bubbles:true}))')
      await waitFor(policy + '.value==="shared"', 'shared Automation Thread selected')
      await settleMotion()
      await capture('hooks-schedule-narrow')
      win.setContentSize(1440, 900)
      await waitFor('innerWidth===1440', 'wide schedule form')
      await settleMotion()
      await capture('hooks-schedule-wide')
      assert.deepEqual(result.errors, [])
      result.observations = { month: true, day: true, originalReceipts: true, focusRestored: true, reducedMotion: true }
      result.passed = true
      return
    }
    if (occurrenceProof) {
      const selection = locator('[data-calendar-schedule-id="editable-occurrence"]')
      await click(selection)
      const focused = locator('[data-focus-event]')
      await click(focused)
      const editor = locator('.mote-calendar__occurrence-editor')
      const field = locator('.mote-calendar__occurrence-editor input')
      await waitFor(`${editor}?.innerText.includes('America/New_York') && ${field}===document.activeElement`, 'original rule time and keyboard focus')
      await settleMotion()
      await capture('occurrence-editor-dark')
      win.setContentSize(420, 680)
      await read(`${editor}.scrollIntoView({block:'start'})`)
      await waitFor(`${editor}?.getBoundingClientRect().width < innerWidth`, 'narrow occurrence details')
      await capture('occurrence-editor-narrow')
      win.setContentSize(1440, 900)
      await read('window.moteCalendarScene.theme("light")')
      await capture('occurrence-editor-light')
      await reach(locator('.mote-calendar__occurrence-editor [aria-label="Close occurrence editor"]'))
      key('Escape')
      await waitFor(`!${editor} && ${focused}===document.activeElement`, 'focus returned to the selected event')
      assert.deepEqual(result.errors, [])
      await win.loadFile(html, { query: { workspacePath: join(evidence, 'workspace'), scenario: 'calendar-occurrences', variant: 'changed' } })
      win.webContents.focus()
      const tab = control('[role="tab"]', 'Calendar')
      if (!await read(`(${tab})?.getAttribute('aria-selected')==='true'`)) await click(tab)
      await click(selection)
      await waitFor(`${focused}?.innerText.includes('Rescheduled')`, 'rescheduled occurrence')
      await click(focused)
      await waitFor(`${editor}?.innerText.includes('Restore original time')`, 'restore action')
      await settleMotion()
      await capture('occurrence-rescheduled')
      await read('window.moteCalendarScene.loseOccurrenceReceipt()')
      await click(locator('.mote-calendar__occurrence-editor [aria-label="Close occurrence editor"]'))
      await waitFor(`!${editor}`, 'occurrence editor closed')
      await view('Upcoming')
      await waitFor(`${locator('.schedule-arrangement')}?.innerText.includes('Retry original operation')`, 'pending operation at its original series')
      await capture('occurrence-recovery')
      result.observations = { originalTime: true, narrow: true, light: true, focusRestored: true, rescheduled: true, pending: true }
      result.passed = true
      return
    }
    if (subscriptionProof) {
      const subscribe = control('.mote-calendar__subscribe-tools button', 'Subscribe')

      const categories = '.schedule-subscription-dialog__categories button'
      const subscriptions = locator('.mote-calendar__saved-button')
      const choose = locator('[aria-label="Subscribe to DreamingRSI"]')
      const picker = locator('.schedule-subscription-dialog')
      const toolbar = '.mote-calendar__toolbar'
      const verifyToolbar = () => read(`(() => {
        const toolbar = document.querySelector(${JSON.stringify(toolbar)})
        return {
          appRegion: getComputedStyle(toolbar).getPropertyValue('app-region'),
          blocked: [...toolbar.querySelectorAll('button:enabled')].flatMap(button => {
            const { x, y, width, height } = button.getBoundingClientRect()
            return [0.15, 0.5, 0.85].filter(fraction => !button.contains(
              document.elementFromPoint(x + width / 2, y + height * fraction)
            )).map(fraction => ({ button: button.getAttribute('aria-label') || button.textContent.trim(), fraction }))
          })
        }
      })()`)
      const assertToolbar = async () => {
        const measured = await verifyToolbar()
        assert.equal(measured.appRegion, 'no-drag', 'Calendar controls own their native input region')
        assert.deepEqual(measured.blocked, [], 'Every toolbar button is reachable from top to bottom')
      }
      await assertToolbar()
      const dragRegion = await win.webContents.insertCSS(`${toolbar} { -webkit-app-region: drag !important; }`)
      try { await assert.rejects(assertToolbar, /native input region/) }
      finally { await win.webContents.removeInsertedCSS(dragRegion) }
      await assertToolbar()
      const upperObstruction = await win.webContents.insertCSS(`
        ${toolbar} { position: relative; }
        ${toolbar}::after { position: absolute; content: ''; inset: 0 0 50%; z-index: 2; }
      `)
      try { await assert.rejects(assertToolbar, /reachable from top to bottom/) }
      finally { await win.webContents.removeInsertedCSS(upperObstruction) }
      await assertToolbar()
      await settleMotion()
      await capture('subscriptions-toolbar')
      result.mutations.push({ selector: toolbar, rejected: ['native drag region', 'upper-half obstruction'], restored: true })
      const slowMotion = await win.webContents.insertCSS('.schedule-subscription-dialog[data-state="open"] { animation-duration: 1400ms !important; }')
      await click(subscribe, 0.15)
      await waitFor(`!!${choose}`, 'the original subscription catalog')
      const opening = await read(`(async () => {
        const panel = ${picker}
        const animation = panel.getAnimations().find(item => item.animationName === 'dialog-surface-enter')
        if (!animation) return null
        animation.pause()
        await animation.ready
        animation.currentTime = Number(animation.effect.getTiming().duration) / 2
        window.subscriptionOpening = animation
        await new Promise(resolve => requestAnimationFrame(resolve))
        return { opacity: Number(getComputedStyle(panel).opacity), width: panel.getBoundingClientRect().width }
      })()`)
      assert.ok(opening && opening.opacity > 0.1 && opening.opacity < 0.99 && opening.width > 0, 'The opening frame shows the actual catalog at intermediate opacity')
      await capture('subscriptions-catalog-enter')
      await read('window.subscriptionOpening.finish()')
      await win.webContents.removeInsertedCSS(slowMotion)
      await settleMotion()
      const originalThumbnail = locator('[data-schedule-thumbnail="official"]')
      await waitFor('!!' + originalThumbnail + '?.querySelector("img[data-app-icon]") && !!' + originalThumbnail + '?.querySelector(".schedule-thumbnail__avatar .space-object-icon")', 'official preview combines original Brand icon and Mote avatar')
      assert.equal(await read(originalThumbnail + '.querySelectorAll("[data-beat]").length'), 1)
      await capture('subscriptions-catalog-wide')
      const audit = locator('[aria-label="Subscribe to Goal progress check"]')
      const scenario = locator('[aria-label="Subscribe to Research checkpoint"]')
      await click(control(categories, 'AgentMux'))
      await waitFor('!' + choose + ' && !!' + audit + ' && !' + scenario, 'AgentMux schedules only')
      const manage = locator('[aria-label="Manage automatic care"]')
      await waitFor('!!' + manage + ' && ' + manage + '.closest("li").textContent.includes("Care on")', 'original managed care status')
      await capture('subscriptions-catalog-agentmux')
      win.setContentSize(420, 680)
      const managedVersion = locator('button[aria-label="Manage automatic care"]')
      assert.match(await read(`${managedVersion}.closest('li').textContent`), /Official · v[\w.]+/)
      await capture('subscriptions-catalog-agentmux-narrow')
      win.setContentSize(1440, 900)
      await click(manage)
      const careDialog = locator('.mote-quick-mode-dialog')
      const interval = locator('[aria-label="Heartbeat interval (minutes)"]')
      await waitFor('!!' + careDialog + ' && ' + interval + '?.value === "45"', 'original measured Heartbeat interval')
      await capture('subscriptions-manage-care-wide')
      win.setContentSize(420, 680)
      await capture('subscriptions-manage-care-narrow')
      win.setContentSize(1440, 900)
      await click(locator('[aria-label="Close automatic care"]'))
      await waitFor('!' + careDialog + ' && !!' + manage, 'return to the same catalog category')
      assert.equal(await read("window.moteCalendarScene.facts().calls.some(c=>c.method==='schedule.subscribe')"), false)
      await click(control(categories, 'Scenarios'))
      await waitFor('!' + choose + ' && !' + audit + ' && !!' + scenario, 'external scenario definitions only')
      const communityImage = locator('[data-schedule-thumbnail="community"][data-kind="both"] img')
      await waitFor('!!' + communityImage + '?.naturalWidth', 'the community artwork and cadence render together')
      await waitFor('!!' + locator('[data-schedule-thumbnail="community"][data-kind="image"] img') + '?.naturalWidth', 'the community can also load an image-only preview')
      await settleMotion()
      await capture('subscriptions-catalog-scenarios')
      await read(communityImage + '.dispatchEvent(new Event("error"))')
      await waitFor('!!' + locator('[data-schedule-thumbnail="community"][data-kind="calendar"] .schedule-thumbnail__marks'), 'unavailable community artwork leaves a usable calendar preview')
      const search = locator('input[aria-label="Search schedules"]')
      const all = control(categories, 'All')
      await click(search)
      win.webContents.insertText('DreamingRSI')
      await waitFor(`!!${choose} && (${all}).getAttribute('aria-pressed') === 'true'`, 'search from Scenarios finds DreamingRSI across the catalog')
      await settleMotion()
      await capture('subscriptions-dreaming-search')
      win.setContentSize(420, 680)
      await capture('subscriptions-dreaming-search-narrow')
      win.setContentSize(320, 480)
      await capture('subscriptions-dreaming-search-compact')
      win.setContentSize(1440, 900)
      await click(control(categories, 'Scenarios'))
      await waitFor(`!${choose} && ${picker}.querySelector('[role="status"].schedule-subscription-dialog__message')?.textContent === 'No matching schedules.'`,
        'an explicit category can narrow global search and announce an empty result')
      await read(`(() => {
        const input = ${search}
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })()`)
      await waitFor(`${search}.value === '' && !!${scenario}`, 'clearing search leaves the explicit category selected')
      await click(control(categories, 'General'))
      await waitFor('!!' + choose + ' && !' + audit + ' && !' + scenario, 'general schedules only')
      await click(control(categories, 'All'))
      await waitFor('!!' + choose + ' && !!' + audit + ' && !!' + scenario, 'all schedule categories')
      const options = locator('[aria-label="Options for DreamingRSI"]')
      await click(options)
      const form = locator('.schedule-subscription-dialog__options')
      await waitFor(`!!${form} && ${form}.closest('li').querySelector('h4').textContent === "DreamingRSI"`, 'inline options under the selected definition')
      assert.equal(await read(`document.querySelector('[aria-label="Schedule Thread"]').value`), 'reuse')
      assert.match(await read(`${form}.querySelector('.schedule-subscription-dialog__version').textContent`), /^Definition v.+/)
      assert.equal(await read("window.moteCalendarScene.facts().calls.some(c=>c.method==='schedule.subscribe')"), false)
      await capture('subscriptions-options-wide')
      await read(`(() => {
        const field = document.querySelector('[aria-label="Repeat frequency"]')
        field.value = 'weekly'
        field.dispatchEvent(new Event('change', { bubbles: true }))
      })()`)
      await waitFor(`!!${locator('.schedule-subscription-dialog__time input[type="time"]')}`, 'schedule custom period and timezone')
      await capture('subscriptions-custom-period')
      win.setContentSize(420, 680)
      await win.webContents.debugger.attach('1.3')
      await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
      await settleMotion()
      assert.equal(await read(`(() => {
        const form = ${form}
        const scroll = document.querySelector('.schedule-subscription-dialog__body').getBoundingClientRect()
        return [...form.querySelectorAll('.schedule-subscription-dialog__time input, button[type="submit"]')].every(input => {
          const rect = input.getBoundingClientRect()
          return rect.top >= scroll.top && rect.bottom <= scroll.bottom && rect.width > 0
        })
      })()`), true, 'Time, timezone and submit fit in the narrow inline options')
      await capture('subscriptions-options-narrow-reduced-motion')
      await click(options)
      await waitFor(`!!${choose} && !${form}`, 'options collapse into the same catalog')
      await capture('subscriptions-catalog-narrow')
      key('Escape')
      await waitFor(`!${picker} && document.activeElement === ${subscribe}`, 'original Calendar focus')
      await assertToolbar()
      await click(subscribe, 0.15)
      await waitFor(`!!${choose}`, 'reopened catalog')
      await read(`(${choose}).focus()`)
      key('Enter')
      const view = locator('[aria-label="View DreamingRSI subscription"]')
      await waitFor(`!!${view} && ${picker}.innerText.includes('Subscribed') && document.activeElement === ${view}`,
        'one-step subscription saves and hands keyboard focus to View on the same row')
      assert.equal(await read("window.moteCalendarScene.facts().calls.filter(c=>c.method==='schedule.subscribe').length"), 1)
      assert.equal(await read("window.moteCalendarScene.facts().calls.find(c=>c.method==='schedule.subscribe').params.mote.thread"), 'reuse')
      await capture('subscriptions-saved-inline-narrow')
      win.setContentSize(1440, 900)
      await capture('subscriptions-saved-inline-wide')
      await click(view)
      await waitFor(`!!${locator('[data-schedule-id^="captured-subscription-"]')} && !${picker}`, 'View opens the saved arrangement')
      await waitFor(`${locator('.mote-calendar__subscriptions')}.innerText.includes('Dedicated Thread')`, 'the new saved dedicated Thread policy')
      assert.equal(await read("document.querySelector('[data-schedule-id^=captured-subscription-]').innerText.includes('Open original Thread')"), false)
      await capture('subscriptions-saved-calendar-wide')
      const sources = locator('.mote-calendar__subscriptions')
      const careVisibility = locator('.mote-calendar__subscriptions [aria-label="Show Automatic care on calendar"]')
      const personalVisibility = locator('.mote-calendar__subscriptions [aria-label="Show Personal calendar for Mote"]')
      const careRow = locator('[data-schedule-id="current-mote-care"]')
      const personalRow = locator('[data-schedule-id="personal-research-note"]')
      const savedCare = locator('.mote-calendar__subscriptions [aria-label="Manage automatic care"]')
      await waitFor(`!!${careVisibility}?.checked && !!${personalVisibility}?.checked && !!${careRow} && !!${personalRow}`, 'fixed Mote calendars and the legacy group arrangement')
      await waitFor(`${sources}.textContent.includes("Every 45 minutes") && ${sources}.textContent.includes("Care on")`, 'fixed care uses the exact original cadence')
      assert.equal(await read(`${sources}.querySelectorAll('[aria-label^="Show Personal calendar"]').length`), 1, 'The current Mote has one personal calendar')
      await capture('subscriptions-fixed-sources-wide')
      await click(personalVisibility)
      await waitFor(`!${personalRow} && !!${careRow}`, 'personal visibility includes the legacy group arrangement and leaves care visible')
      await click(subscriptions)
      await waitFor(`!${sources} && ${subscriptions}.textContent.includes('1 hidden')`, 'source filter remains visible when the list closes')
      await capture('subscriptions-hidden-source')
      await click(subscriptions)
      await waitFor(`!!${sources} && !${personalVisibility}.checked`, 'reopening retains the source filter')

      await click(careVisibility)
      await waitFor(`!${careRow} && !!${locator('[data-schedule-id^="captured-subscription-"]')}`, 'automatic care has independent visibility')
      await click(personalVisibility)
      await click(careVisibility)
      const mutations = await read("window.moteCalendarScene.facts().calls.filter(c=>['schedule.pause','schedule.resume','schedule.cancel'].includes(c.method))")
      assert.deepEqual(mutations, [], 'source filters send no scheduler mutations')
      await click(savedCare)
      await waitFor(`!!${careDialog} && ${interval}?.value === "45"`, 'Subscriptions reaches the same care settings')
      await click(locator('[aria-label="Close automatic care"]'))
      await waitFor(`!${careDialog} && document.activeElement === ${savedCare}`, 'care settings return focus to Subscriptions')
      win.setContentSize(420, 680)
      await settleMotion()
      await capture('subscriptions-fixed-sources-narrow')
      const firstOrdinary = locator('.mote-calendar__subscriptions li:nth-last-child(2)')
      assert.equal(await read(`${firstOrdinary}.getBoundingClientRect().bottom <= ${sources}.getBoundingClientRect().bottom`), true,
        'Both fixed sources and the first ordinary subscription are fully visible at 420 px')
      const lastOrdinary = locator('.mote-calendar__subscriptions li:last-child')
      const lastVisibility = lastOrdinary + '.querySelector("input")'
      const subscribedRow = locator('[data-schedule-id^="captured-subscription-"]')
      await read(`${sources}.scrollTop = ${sources}.scrollHeight`)
      await waitFor(`${sources}.scrollTop > 0 && ${lastOrdinary}.getBoundingClientRect().bottom <= ${sources}.getBoundingClientRect().bottom`, 'narrow source list scrolls independently')
      await click(lastVisibility)
      await waitFor(`!${subscribedRow}`, 'ordinary subscription stays operable below the fixed sources')
      await click(lastVisibility)
      await waitFor(`!!${subscribedRow}`, 'ordinary visibility returns without changing a subscription')
      assert.ok(await read(`document.querySelector('.mote-calendar__board').getBoundingClientRect().height > 160`), 'the calendar remains readable under source filters')
      await capture('subscriptions-fixed-sources-scrolled-narrow')
      win.setContentSize(1440, 900)
      const outcome = locator('[data-schedule-id="retained-dreaming-result"] details summary')
      const resultPanel = locator('[aria-label="Schedule business result"][data-result="method-candidate"]')
      assert.equal(await read("window.moteCalendarScene.facts().calls.some(c=>c.method==='schedule.result.read')"), false)
      await click(outcome)
      await waitFor(`${resultPanel}?.querySelector('header time') && ${resultPanel}.querySelector('header').innerText.includes('Research follow-up')`, 'attributed original method candidate')
      await read(`${resultPanel}.scrollIntoView({block:'nearest'})`)
      await capture('subscriptions-method-candidate-wide')
      win.setContentSize(420, 680)
      await click(subscriptions, 0.85)
      await read(`${resultPanel}.scrollIntoView({block:'start'})`)
      await capture('subscriptions-method-candidate-narrow')
      win.setContentSize(1440, 900)
      await read('window.moteCalendarScene.theme("light")')
      await click(subscribe)
      await waitFor(`!!${view}`, 'light subscription catalog')
      await capture('subscriptions-catalog-light')
      assert.deepEqual(result.errors, [])
      result.observations = { wide: true, narrow: true, reducedMotion: true, focusRestored: true, directSubscribe: true, inlineOptions: true }
      result.passed = true
      return
    }
    if (assignmentProof) {
      await view('Upcoming')
      const direct = { scheduleId: 'calendar-direct-work', method: 'space.mote.direct.inspect', sourceId: 'another-private-assignment',
        target: 'threadId', conversationId: 'private-work-review' }
      const group = { scheduleId: 'calendar-group-work', method: 'space.mote.group.inspect', sourceId: 'calendar-original-group-assignment',
        replyId: 'calendar-original-group-report', target: 'groupId', conversationId: 'calendar-public-work' }
      const facts = () => read('window.moteCalendarScene.facts()')
      await waitFor(`!!${locator('[data-schedule-id="calendar-direct-work"]')}`, 'published assignment in original schedule row')
      const before = await facts()
      const assignmentCalls = snapshot => snapshot.calls.filter(call => call.method.startsWith('space.mote.direct.') || call.method.startsWith('space.mote.group.'))
      assert.deepEqual(assignmentCalls(before), [], 'Calendar listing does not read conversation bodies')
      await settleMotion()
      await capture('calendar-published-assignments')
      result.observations.assignments = []
      for (const item of [direct, group]) {
        const { scheduleId, method, sourceId, replyId, target, conversationId } = item
        const requestsBefore = assignmentCalls(await facts()).length
        const row = '[data-schedule-id="' + scheduleId + '"]'
        const trigger = control(row + ' button', '查看作业与回报')
        assert.ok((await read(`${locator(row)}.innerText`)).includes('Last assignment published'))
        await click(trigger)
        const detail = '.mote-direct-panel[data-view="assignment"]'
        const source = locator(detail + ' [data-direct-message-id="' + sourceId + '"]')
        const state = item === direct ? '等待接收' : '已接收'
        const reply = replyId ? `!!${locator(detail + ' [data-direct-message-id="' + replyId + '"]')}` : `${locator(detail)}?.innerText.includes('暂无回报')`
        await waitFor(`${source}?.innerText.includes(${JSON.stringify('资料整理 · ' + state)}) && ${reply}`, 'original assignment audience and exact correlated report')
        const visible = await read(`[...document.querySelectorAll(${JSON.stringify(detail + ' [data-direct-message-id]')})].map(e=>e.dataset.directMessageId)`)
        assert.deepEqual(visible, replyId ? [sourceId, replyId] : [sourceId], 'Only the original assignment and its own report are presented')
        await settleMotion()
        await capture(scheduleId)
        if (item === direct) await click(locator(detail + ' [aria-label="关闭作业详情"]'))
        else key('Escape')
        await waitFor(`!${locator(detail)} && document.activeElement === ${trigger}`, 'dismissal restores the exact published arrangement action')
        const observed = assignmentCalls(await facts()).slice(requestsBefore)
        const occurrence = before.records.find(record => record.loopId === scheduleId)
        assert.ok(occurrence?.lastMotePublication)
        const address = { [target]: conversationId, ...(item === direct ? { mote: occurrence.moteWork.mote } : {}) }
        assert.deepEqual([...new Map(observed.map(call => [JSON.stringify(call), call])).values()], [
          { method, params: { ...address, messageId: sourceId } },
          { method, params: { ...address, replyToMessageId: sourceId, limit: 12 } },
        ])
        result.observations.assignments.push({ scheduleId, publication: occurrence.lastMotePublication, observed, focusRestored: true })
        if (item === direct) {
          win.setContentSize(620, 680)
          await read('window.moteCalendarScene.theme("light")')
        }
      }
      win.setContentSize(1180, 800)
      await view('Month')
      const saved = before.records.find(record => record.loopId === direct.scheduleId).lastMotePublication
      const earlierAt = saved.occurrenceAt - 120_000
      const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(earlierAt)
      await click(locator(`[data-mote-date="${date}"]`))
      const earlierButton = `.mote-calendar__event[data-event-schedule="${direct.scheduleId}"][data-event-occurrence="${earlierAt}"]`
      await click(locator(earlierButton))
      const originalTrigger = control('li:has(' + earlierButton + ') button', '查看作业与回报')
      await waitFor(`!${calendar}.innerText.includes('Reading recorded events…') && !${calendar}.innerText.includes('Recorded events partially available')`,
        'The visible history is confirmed')
      const directCell = locator('[data-calendar-schedule-id="calendar-direct-work"][title*="published"]')
      await waitFor(`${directCell}?.innerText.includes('核对发布手册') && ${directCell}?.innerText.includes('2 published')`,
        'Calendar uses the original assignment title and counts both rounds')
      await settleMotion()
      await capture('calendar-earlier-round')
      await click(originalTrigger)
      const originalDetail = locator('.mote-direct-panel[data-view="assignment"]')
      await waitFor(`${originalDetail}?.querySelector('[data-direct-message-id=original-private-report]')`, 'older round opens its own private report')
      assert.equal(await read(`!!${originalDetail}?.querySelector('[data-direct-message-id=another-private-assignment]')`), false)
      await capture('calendar-earlier-round-details')
      await click(locator('.mote-direct-panel[data-view="assignment"] [aria-label="关闭作业详情"]'))
      const after = await facts()
      assert.deepEqual(after.drafts, before.drafts)
      assert.deepEqual(after.selection, before.selection)
      assert.deepEqual(after.sessions, before.sessions)
      assert.equal(after.calls.some(call => ['schedule.create', 'schedule.pause', 'schedule.resume', 'schedule.cancel'].includes(call.method)), false)
      assert.deepEqual(result.errors, [])
      result.passed = true
      return
    }
    await verifyEventSurface('.mote-calendar__point', 'border-inline-start:3px solid currentColor!important', /one-sided stripe/)
    const heartbeatPoint = locator('.mote-calendar__point[data-heartbeat="true"]')
    await waitFor(`${heartbeatPoint}?.querySelector('[data-semantic-icon="object.heartbeat"]')`, 'original heartbeat symbol')
    await settleMotion()
    await capture('month-event-surfaces')
    const hideHeartbeats = locator('[aria-label="Hide heartbeats"]')
    await click(hideHeartbeats)
    await waitFor(`(${hideHeartbeats})?.getAttribute('aria-pressed')==='true' && !${heartbeatPoint}`, 'confirmed heartbeats hidden')
    assert.ok(await read(`!!${locator('.mote-calendar__point[data-calendar-schedule-id="group-watch"]')}`))
    await capture('month-original-heartbeats-hidden')
    await click(hideHeartbeats)
    await waitFor(`!!${heartbeatPoint}`, 'original heartbeats visible again')
    await view('Week')
    await waitFor('document.querySelectorAll("[data-calendar-hour]").length===168', 'original week grid')
    result.observations.canvas = await dimensions()
    const {canvasWidth,width,bottomGap,scrollHeight} = result.observations.canvas
    assert.ok(canvasWidth > width*.94 && scrollHeight > 450 && bottomGap < 76,'Calendar fills the available Mote content area')
    assert.equal(await read(`document.querySelector('.workspace-files-source')?.getBoundingClientRect().height ?? 0`), 0)
    const dates = await read(`(() => {const today=window.moteCalendarScene.facts().now;
      const civil=offset=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(today+offset*86400000)
      return {yesterday:civil(-1),tomorrow:civil(1),today:civil(0)} })()`)
    if (!await read(`!!${locator('[data-mote-date="'+dates.yesterday+'"]')}`)) await click(locator('[aria-label="Previous week"]'))
    const past = locator(`[data-calendar-hour="${dates.yesterday}:9"]`)
    await waitFor(`(${past})?.textContent.toLowerCase().includes('fail')`, 'recorded failure visible before selecting its hour')
    await verifyEventSurface('.mote-calendar__rate[data-attention="true"]', 'background:transparent!important', /no surface fill/)
    await read(`(${past}).scrollIntoView({block:'center'})`)
    await pause(240)
    await capture('week-recorded-events')
    win.webContents.debugger.attach('1.3')
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]})
    const reader = locator('.mote-calendar__day')
    const armReaderTransition = () => read(`window.readerTransition=null;
      document.addEventListener('transitionrun', function onRun(event) {
        if (!event.target.matches('.mote-calendar__day') || event.propertyName !== 'transform') return;
        document.removeEventListener('transitionrun', onRun, true);
        const animations=event.target.getAnimations();
        for (const animation of animations) {
          animation.pause();
          animation.currentTime=animation.effect.getTiming().duration*.25;
        }
        window.readerTransition=animations;
      },true)`)
    const waitForReaderTransition = async name => {
      await waitFor('window.readerTransition?.some(a=>a.transitionProperty==="transform")', name)
      return read(`(()=>{const style=getComputedStyle(${reader});return {
        opacity:Number(style.opacity),transform:style.transform,display:style.display,hidden:${reader}.hidden
      }})()`)
    }
    const finishReaderTransition = () => read('Promise.allSettled(window.readerTransition.map(animation=>{animation.play();return animation.finished}))')
    await armReaderTransition()
    await click(past)
    const entering = await waitForReaderTransition('actual detail panel entering')
    assert.ok(entering.opacity > 0 && entering.opacity < 1 && entering.transform !== 'none' && !entering.hidden)
    await capture('period-opening-wide')
    await finishReaderTransition()
    const events = locator('[aria-label="Calendar events"]')
    await waitFor(`${events}?.querySelectorAll('[data-event-kind="recorded"]').length===3`, 'three original events in one period')
    assert.equal(await read(`[...${events}.querySelectorAll('[data-event-result="failed"]')].length`),1)
    const highlight = locator('.mote-calendar__highlight')
    const verifyFocusCard = async () => {
      const focus = await read(`(()=>{const card=${highlight},rect=card.getBoundingClientRect();return {text:card.textContent,height:rect.height}})()`)
      assert.ok(focus.height > 44 && focus.text.includes('Needs attention') && focus.text.includes('Agent turn failed'), 'Visible focus card highlights the recorded failure')
    }
    await verifyFocusCard()
    const hiddenCard = await win.webContents.insertCSS('.mote-calendar__highlight { display: none !important; }')
    try { await assert.rejects(verifyFocusCard, /Visible focus card/) }
    finally { await win.webContents.removeInsertedCSS(hiddenCard) }
    await verifyFocusCard()
    result.mutations.push({selector:'.mote-calendar__highlight',rejected:'Missing focus card',restored:true})
    const watch = locator('.mote-calendar__event[data-event-schedule="group-watch"]')
    const verifyCompactEvent = async () => {
      const row = await read(`(() => {
        const row=${watch}, title=row.querySelector('strong'), css=getComputedStyle(title)
        return { text:title.textContent, lines:title.clientHeight/parseFloat(css.lineHeight), height:row.clientHeight }
      })()`)
      assert.ok(row.lines <= 1.05 && row.height <= 52, 'A long event title uses one compact row')
      assert.match(row.text, /^Group watch/)
      assert.ok(!row.text.includes('automation/checkpoints'), 'Technical input stays inside the original receipt')
      return row
    }
    result.observations.wideEventRow = await verifyCompactEvent()
    const unclamped = await win.webContents.insertCSS('.mote-calendar__event-copy strong { white-space: normal !important; }')
    try { await assert.rejects(verifyCompactEvent, /one compact row/) }
    finally { await win.webContents.removeInsertedCSS(unclamped) }
    await verifyCompactEvent()
    result.mutations.push({ selector: '.mote-calendar__event-copy strong', rejected: 'Wrapped event title', restored: true })
    await capture('period-focus-wide')
    await click(highlight)
    await waitFor(`${reader}.querySelector('.mote-calendar__focus .mote-calendar__recap:not([hidden])')?.textContent.includes('Agent turn failed')`, 'focus opens the original failed receipt')
    await click(watch)
    const originalInput = locator('.mote-calendar__recap:not([hidden]) .mote-calendar__original-input')
    await waitFor(`${originalInput}?.textContent.includes('automation/checkpoints/retained-commitments.json')`, 'frozen exact event recap')
    await settleMotion()
    await capture('hour-original-recap')
    const canvasDuringReader = (await dimensions()).canvasWidth
    await armReaderTransition()
    key('Escape')
    const exiting = await waitForReaderTransition('actual detail panel exiting')
    assert.ok(exiting.opacity > 0 && exiting.opacity < 1 && exiting.display !== 'none' && exiting.hidden)
    assert.equal((await dimensions()).canvasWidth,canvasDuringReader,'The calendar grid waits until the reader fades before expanding')
    assert.equal(await read(`document.activeElement===${past}`),true,'Focus returns to the exact period trigger during exit')
    await capture('period-closing-wide')
    await finishReaderTransition()
    result.observations.periodMotion = { entering, exiting }

    const repeated = locator(`[data-calendar-hour="${dates.yesterday}:8"]`)
    await click(repeated)
    const group = locator('.mote-calendar__event-group')
    await waitFor(`${group}?.querySelector('button')?.textContent.includes('2 events')`, 'normal repeated events fold into one row')
    await settleMotion()
    await capture('period-heartbeats-collapsed')
    const groupSummary = `${group}.querySelector('button')`
    const armGroupTransition = () => read(`window.groupTransition=null;
      document.addEventListener('transitionrun', function onRun(event) {
        if (!event.target.matches('.mote-calendar__event-group ol') || event.propertyName !== 'opacity') return;
        document.removeEventListener('transitionrun', onRun, true);
        const animations=event.target.getAnimations();
        for (const animation of animations) {
          animation.pause();
          animation.currentTime=animation.effect.getTiming().duration*.19;
        }
        window.groupTransition=animations;
      },true)`)
    const awaitGroupTransition = label => waitFor('window.groupTransition?.some(a=>a.transitionProperty==="opacity")', label)
    const finishGroupTransition = () => read('Promise.allSettled(window.groupTransition.map(animation=>{animation.play();return animation.finished}))')
    await armGroupTransition()
    await click(groupSummary)
    await awaitGroupTransition('original grouped list has a visible opening transition')
    await capture('period-heartbeats-opening')
    await finishGroupTransition()
    await waitFor(`${group}.querySelector('ol:not([hidden])')?.querySelectorAll('li[data-event-kind="recorded"]').length===2`, 'expanded group retains both original receipts')
    await capture('period-heartbeats-expanded')
    await armGroupTransition()
    await click(groupSummary)
    await awaitGroupTransition('original grouped list has a visible closing transition')
    await waitFor(`${group}.querySelector('ol').hidden&&document.activeElement===${groupSummary}`, 'collapse keeps focus on the same group')
    await capture('period-heartbeats-closing')
    await finishGroupTransition()
    key('Escape')
    await settleMotion()
    await view('Month')
    await click(locator(`[data-mote-date="${dates.yesterday}"]`))
    const earlierEvents = control('.mote-calendar__timeline-heading button','Earlier events')
    const openDay = control('.mote-calendar__period-heading button','Open day')
    await waitFor(`!!${earlierEvents} && !!${openDay}`, 'day reader shows earlier records and day navigation')
    await settleMotion()
    await reach(earlierEvents)
    await reach(openDay)
    await capture('period-month-wide')
    await click(earlierEvents)
    await waitFor(`${events}?.textContent.includes('Record the original commitments') && !${earlierEvents}`, 'day reader appends earlier original event')
    await click(openDay)
    await waitFor(`(${control(modes,'Day')})?.getAttribute('aria-selected')==='true'`, 'open day selects the original date in Day view')
    if (!await read(`${reader}.hidden`)) key('Escape')
    await settleMotion()
    await click(control('.mote-calendar__toolbar button','Today'))
    await view('3 Days')
    const future = locator(`[data-calendar-hour="${dates.tomorrow}:10"]`)
    await waitFor(`${future}?.dataset.calendarPlanned==='90'`, 'ninety planned occurrences in one hour')
    await click(future)
    await waitFor(`document.querySelector('.mote-calendar__plan-total strong')?.textContent==='90'`, 'dense selected period')
    await click(locator('.mote-calendar__time-details > summary'))
    await waitFor(`document.querySelectorAll('.mote-calendar__time-page li').length===12`, 'bounded concrete times')
    await click(control('.mote-calendar__time-pager button','Next'))
    await waitFor(`document.querySelector('.mote-calendar__time-pager')?.textContent.includes('13–24 / 90')`, 'second original page')
    await capture('dense-intervals')
    key('Escape')

    const slot = `(${future})?.parentElement.querySelector('.mote-calendar__slot')`
    await read(`(${future}).scrollIntoView({block:'center'})`)
    const hover = await read(`(()=>{const r=${future}.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`)
    win.webContents.sendInputEvent({type:'mouseMove',...hover})
    // Park the actual CSS animation when it starts, before a slow CI frame can finish it.
    await read(`document.addEventListener('animationstart',event=>{
      if(!event.target.matches('.schedule-create-popover'))return;
      const anim=event.target.getAnimations().find(a=>a.animationName===event.animationName);
      if(anim){anim.pause();window.openingAnimation=anim;anim.currentTime=Number(anim.effect.getTiming().duration)/2}
    },{capture:true})`)
    await click(slot)
    await waitFor(`!!${dialog}`, 'anchored new arrangement')
    result.observations.editStyle = await read(`(()=>{const p=${dialog},s=getComputedStyle(p);return {display:s.display,name:s.animationName,duration:s.animationDuration,width:p.clientWidth,height:p.clientHeight}})()`)
    await waitFor('window.openingAnimation?.effect.getComputedTiming().progress>0', 'observable opening animation on the actual editor')
    result.observations.editorOpening = await read('window.openingAnimation.effect.getComputedTiming().progress')
    await capture('editor-opening')
    await read('window.openingAnimation.play();window.openingAnimation.finished.then(()=>true)')
    await waitFor(`${dialog}?.querySelector('[aria-label="Arrangement date"]')?.value===${JSON.stringify(dates.tomorrow)}`, 'original slot date inherited')
    await waitFor(`${dialog}?.querySelector('[aria-label="Arrangement local time"]')?.value.startsWith('10:')`, 'original slot time inherited')
    const message = `${dialog}.querySelector('[aria-label="Arranged message"]')`
    await click(message)
    await win.webContents.insertText('Review the open commitments with me.')
    const save = `[...${dialog}.querySelectorAll('button')].find(b=>b.textContent.trim()==='Save arrangement')`
    await reach(save)
    await capture('editor-anchored-wide')
    key('Escape')
    await waitFor(`!${dialog} && document.activeElement===${slot}`, 'return focus to exact slot')
    win.setContentSize(390,615)
    await read(`window.moteCalendarScene.theme('light')`)
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-motion',value:'reduce'}]})
    await waitFor('innerWidth===390', '390px Calendar viewport')
    const titleSelector = '.mote-calendar__navigation h4'
    const verifyNarrowTitle = async expected => {
      const metrics = await read(`(() => {
        const title=${locator(titleSelector)}, range=document.createRange(); range.selectNodeContents(title);
        const box=title.getBoundingClientRect(), toolbar=title.closest('header').getBoundingClientRect();
        const within=(inner, outer)=>inner.left>=outer.left-1 && inner.right<=outer.right+1 && inner.top>=outer.top-1 && inner.bottom<=outer.bottom+1;
        return { text:title.textContent, width:innerWidth, fullyVisible:within(range.getBoundingClientRect(),box) && within(box,toolbar) };
      })()`)
      assert.equal(metrics.width,390)
      assert.equal(metrics.text,expected)
      assert.ok(metrics.fullyVisible, 'The narrow Calendar title must be fully visible')
      return metrics
    }
    const dateFormat = (date, options) => new Intl.DateTimeFormat('en-US', { month:'short',day:'numeric',timeZone:'UTC',...options }).format(date)
    const rangeStart = Date.parse(dates.today+'T00:00Z'), rangeEnd = rangeStart + 2*86400000
    const rangeTitle = dateFormat(rangeStart) + ' – ' + dateFormat(rangeEnd,{ year:'numeric' })
    result.observations.narrowTitles = { threeDays:await verifyNarrowTitle(rangeTitle) }
    const clippedTitle = await win.webContents.insertCSS(`${titleSelector} { max-width:75px!important; overflow:hidden!important; white-space:nowrap!important; text-overflow:ellipsis!important; }`)
    try { await assert.rejects(() => verifyNarrowTitle(rangeTitle), /fully visible/) }
    finally { await win.webContents.removeInsertedCSS(clippedTitle) }
    await verifyNarrowTitle(rangeTitle)
    result.mutations.push({ selector:titleSelector, rejected:'Clipped narrow date title', restored:true })
    await capture('three-days-narrow-reduced')
    await click(locator('button[aria-label="New arrangement"]'))
    await waitFor(`!!${dialog}`, 'reduced motion narrow editor')
    assert.equal(await read(`matchMedia('(prefers-reduced-motion: reduce)').matches`),true)
    await waitFor(`${dialog}.getAnimations().length===0`, 'reduced-motion settled editor')
    assert.equal(await read(`${message}.value`),'Review the open commitments with me.')
    await reach(save)
    await capture('editor-short-narrow-reduced')
    key('Escape')
    await waitFor(`!${dialog}`, 'calendar recovered after narrow editor')
    await click(future)
    await waitFor(`${highlight}?.textContent.includes('Next up')`, 'narrow sheet shows the confirmed next planned event')
    assert.equal(await read(`${reader}.getAnimations({subtree:true}).length`),0,'Reduced motion places the period reader in its settled state')
    await reach(locator('[aria-label="Close period details"]'))
    await capture('period-narrow-reduced')
    key('Escape')
    await waitFor(`${reader}.hidden`, 'the reduced-motion reader receives Escape')
    assert.equal(await read(`getComputedStyle(${reader}).display`),'none')
    await view('Day')
    assert.equal(await read(`${calendar}.scrollWidth<=${calendar}.clientWidth+1`),true)
    result.observations.narrowTitles.day = await verifyNarrowTitle(dateFormat(Date.parse(dates.tomorrow+'T00:00Z'),{ weekday:'short' }))
    await capture('day-narrow-reduced')
    const upcoming = control(modes,'Upcoming')
    await read(`(${upcoming}).scrollIntoView({block:'nearest',inline:'nearest'})`)
    await reach(upcoming)
    await view('Upcoming')
    const ended = locator('.mote-calendar__ended input')
    await waitFor(`!!${ended}`, 'ended arrangements filter in narrow Upcoming')
    await click(ended)
    await waitFor(`!!${locator('[data-schedule-id="completed-timer"]')}`, 'original ended reminder in narrow Upcoming')
    result.observations.narrowUpcoming = { width:390, nativeClick:true, endedReminderVisible:true }
    await capture('upcoming-narrow-reduced')
    await view('Week')
    if (!await read(`!!${past}`)) await click(locator('[aria-label="Previous week"]'))
    await click(past)
    await waitFor(`!!${watch}`, 'long recorded event in the narrow reader')
    result.observations.narrowEventRow = await verifyCompactEvent()
    result.observations.narrowVisibleEvents = await read(`(() => {
      const bounds=${reader}.querySelector('.mote-calendar__period-scroll').getBoundingClientRect()
      return [...${events}.querySelectorAll('.mote-calendar__event')].filter(button=>{
        const row=button.getBoundingClientRect()
        return row.top>=bounds.top && row.bottom<=bounds.bottom
      }).length
    })()`)
    assert.ok(result.observations.narrowVisibleEvents >= 2, 'The narrow reader shows at least two complete events on opening')
    await capture('period-history-narrow-reduced')
    await click(watch)
    await waitFor(`!!${originalInput}`, 'original input disclosed in the narrow reader')
    await read(`(() => {
      const scroll=${reader}.querySelector('.mote-calendar__period-scroll')
      const recap=${originalInput}.parentElement
      scroll.scrollTop+=recap.getBoundingClientRect().top-scroll.getBoundingClientRect().top
    })()`)
    await capture('period-recap-start-narrow-reduced')
    result.observations.readerScroll = await read(`(() => {
      const panel=${reader}, heading=panel.querySelector('.mote-calendar__period-heading'), scroll=panel.querySelector('.mote-calendar__period-scroll')
      const before=heading.getBoundingClientRect()
      scroll.scrollTop=scroll.scrollHeight
      const after=heading.getBoundingClientRect()
      return { scrollTop:scroll.scrollTop, headingStable:before.top===after.top, separated:after.bottom<=scroll.getBoundingClientRect().top, horizontalOverflow:scroll.scrollWidth-scroll.clientWidth }
    })()`)
    const { scrollTop, headingStable, separated, horizontalOverflow } = result.observations.readerScroll
    assert.ok(scrollTop > 0 && headingStable && separated && horizontalOverflow <= 1, 'The reader scrolls under a separate date header without horizontal overflow')
    await reach(locator('[aria-label="Close period details"]'))
    await capture('period-recap-narrow-reduced')
    key('Escape')
    const facts = await read('window.moteCalendarScene.facts()')
    const reads = facts.calls.filter(call => call.method === 'schedule.history')
    assert.ok(reads.some(call => call.params.bucketStarts?.length > 1))
    assert.ok(reads.filter(call => !call.params.bucketStarts).every(call => call.params.to - call.params.from <= 90_000_000))
    assert.ok(reads.some(call => !call.params.bucketStarts && call.params.scheduleId === 'group-watch'))
    assert.equal(facts.calls.filter(call => /schedule\.(create|pause|resume|cancel)/u.test(call.method)).length,0)
    assert.deepEqual(facts.drafts,facts.initialDrafts)
    await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1})
    await waitFor("matchMedia('(pointer: coarse)').matches",'coarse pointer enabled')
    await win.loadFile(html,{query:{workspacePath:join(evidence,'workspace'),scenario:'calendar-density',empty:'1'}})
    win.webContents.focus()
    await read("window.moteCalendarScene.theme('light')")
    await click(control('[role="tab"]','Calendar'))
    await view('3 Days')
    const empty = locator(`[data-calendar-hour="${dates.tomorrow}:15"][aria-label*="prepare arrangement"]`)
    await waitFor(`!!${empty}`, 'empty future hour offers creation')
    const target = await read(`(()=>{const el=${empty};el.scrollIntoView({block:'center'});const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`)
    await reach(empty)
    const sizes = await read(`[...document.querySelectorAll('.mote-calendar__toolbar button')].map(el=>{const r=el.getBoundingClientRect();return {name:el.getAttribute('aria-label')||el.textContent.trim(),width:r.width,height:r.height}})`)
    assert.ok(sizes.length>=6&&sizes.every(item=>item.width>=44&&item.height>=44),'All coarse toolbar targets have a usable size')
    result.observations.touchTargets = sizes
    await win.webContents.debugger.sendCommand('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[target]})
    await win.webContents.debugger.sendCommand('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
    await waitFor(`!!${dialog}`,'touch opens the empty hour')
    await reach(save)
    // Let Chromium finish its native tap highlight before recording the settled editor.
    await pause(300)
    await capture('editor-coarse-empty-hour')
    key('Escape')
    await waitFor(`!${dialog}&&document.activeElement===${empty}`, 'touch dismissal restores the selected hour')
    key('Enter')
    await waitFor(`!!${dialog}`, 'keyboard activation of the same empty hour')
    key('Escape')
    assert.equal(await read("window.moteCalendarScene.facts().calls.some(c=>c.method==='schedule.create')"),false)
    assert.deepEqual(result.errors,[])
    result.passed = true
  } catch (error) {
    result.failure = error.stack
    console.error(error)
  } finally {
    await writeFile(join(evidence, 'renderer-result.json'), JSON.stringify(result, null, 2) + '\n')
    app.exit(result.passed ? 0 : 1)
  }
})
