const {app,BrowserWindow}=require('electron'),fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict')
const [url,profile,output,scenario,...requestedCases]=process.argv.slice(2)
app.setPath('userData',path.resolve(profile));app.disableHardwareAcceleration()
const delay=ms=>new Promise(r=>setTimeout(r,ms));const receipt={captureOnly:true,visualReview:'pending-independent-review',frames:[],console:[],passed:false,boundary:'Production Settings/components/theme using controlled observations; separate actual Unix Core/Native tests prove transport.'}
let window
app.whenReady().then(async()=>{try{
 window=new BrowserWindow({show:false,width:1280,height:980,webPreferences:{backgroundThrottling:false,sandbox:false}})
 window.webContents.on('console-message',(_event,_level,text)=>{if(receipt.console.length<40)receipt.console.push(text.slice(0,500))})
 const evaluate=code=>window.webContents.executeJavaScript(code,true)
 await window.loadURL(url)
 const openGateway=async()=> {
  for(let i=0;i<120;i++){
    if(await evaluate(`(() => { const button = document.querySelector('.mesh-gateways button'); if (!button) return false; button.click(); return true })()`))return
    await delay(50)
  }
  throw Error('Mesh gateway action not rendered')
 }
 const paint=async()=>{await evaluate('document.fonts.ready');await delay(400)}
 const frame=async name=>{await paint();const file=name+'.png';await fs.writeFile(path.join(output,file),(await window.webContents.capturePage()).toPNG());receipt.frames.push(file)}
 if (scenario === '--workbench-recovery') {
   await require('./capture-workbench-recovery.cjs')({ window, url, evaluate, frame, receipt })
   receipt.passed = true
   return
 }
 if (scenario === '--signed-mesh-quick') {
   const wait = async expression => {
     for (let attempt = 0; attempt < 160; attempt++) {
       if (await evaluate(expression)) return
       await delay(50)
     }
     throw Error('Missing signed group state: ' + expression)
   }
   for (const [state, title] of [['connected', 'Connected to Mesh group'], ['pending', 'Waiting for group approval']]) {
     window.setContentSize(1280, 860)
     await window.loadURL(url + '?scenario=signed-quick-' + state)
     await evaluate('meshFixture.theme("dark")')
     await wait("document.querySelector('.mesh-gateway-join-action')?.checkVisibility()")
     await evaluate("document.querySelector('.mesh-gateway-join-action').click()")
     await wait("document.querySelector('.mesh-group-journey h4')?.textContent === " + JSON.stringify(title))
     assert.equal(await evaluate("document.querySelector('[aria-label=\"Gateway connection code\"]') === null"), true)
     await frame('signed-quick-' + state + '-wide-dark')
     window.setContentSize(460, 780)
     await evaluate('meshFixture.theme("light")')
     await frame('signed-quick-' + state + '-narrow-light')
     assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), true)
   }
   receipt.passed = true
   return
 }
 if (scenario === '--mesh-access-entry') {
   const wait = async expression => {
     for (let i = 0; i < 120; i++) { if (await evaluate(expression)) return; await delay(50) }
     throw Error(expression)
   }
   await window.loadURL(url + '?scenario=active')
   await wait("document.querySelector('.mesh-paths-scope')?.textContent.includes('Manual peer network')")
   await frame('manual-mesh-wide')
   await window.loadURL(url + '?scenario=signed-mesh-group')
   await wait("document.querySelector('.mesh-paths-scope')?.textContent.includes('4 signed group members')")
   await frame('signed-mesh-wide')
   await evaluate("document.querySelector('.mesh-devices-action').click()")
   const group = "document.querySelector('[aria-label=\"Mesh group devices\"]')"
   await wait(`${group}?.querySelector('li button')?.textContent.includes('Remote View')`)
   assert.equal(await evaluate(`document.querySelector('[data-cluster-page=devices]').firstElementChild === ${group}`), true)
   await frame('signed-devices-wide')
   window.setContentSize(520, 860)
   await evaluate('meshFixture.theme("light")')
   await frame('signed-devices-narrow')
   window.setContentSize(1280, 980)
   await wait("document.querySelector('.settings-sidebar [data-settings-target=network-node]')")
   await evaluate("document.querySelector('.settings-sidebar [data-settings-target=network-node]').click()")
   await wait("document.querySelector('.cluster-node-tabs [aria-controls$=-mesh-configuration]')")
   await evaluate("document.querySelector('.cluster-node-tabs [aria-controls$=-mesh-configuration]').click()")
   const manual = "document.querySelector('details.mesh-access-links')"
   await wait(`${manual}?.querySelector('summary')?.checkVisibility()`)
   window.setContentSize(520, 860)
   await evaluate(`${manual}.querySelector('summary').click(); ${manual}.scrollIntoView({block: 'center'})`)
   await wait(`${manual}?.open && ${manual}?.textContent.includes('The target device approves')`)
   await frame('manual-access-link-narrow')
   receipt.passed = true
   return
 }
 if (scenario === '--local-node-recovery') {
   const wait = async expression => {
     for (let i = 0; i < 120; i++) { if (await evaluate(expression)) return; await delay(50) }
     throw Error(expression)
   }
   for (const [view, width] of [['wide', 1280], ['narrow', 430]]) {
     window.setContentSize(width, 850)
     await window.loadURL(url + '?scenario=local-node-healthy')
     await wait("document.querySelector('input[name=displayName]')?.checkVisibility()")
     assert.equal(await evaluate("Boolean(document.querySelector('.settings-node-recovery-dot'))"), false)
     await frame('healthy-' + view)
     await window.loadURL(url + '?scenario=local-node-fault')
     await wait("document.querySelector('[data-local-node-recovery=connecting]')?.checkVisibility()")
     await frame('unavailable-' + view)
     if (view === 'wide') {
       await evaluate("document.querySelector('[data-settings-group-toggle=cluster]').click()")
       await wait("document.querySelector('[data-settings-group-toggle=cluster] .settings-node-recovery-dot')?.checkVisibility()")
       await frame('collapsed-cluster')
       await evaluate("document.querySelector('[data-settings-group-toggle=cluster]').click()")
     } else {
       await evaluate("document.querySelector('.settings-section-picker').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerType:'mouse'}))")
       await wait("document.querySelector('.settings-section-menu [data-settings-target=network-node] .settings-node-recovery-dot')?.checkVisibility()")
       await frame('narrow-section-menu')
       await window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
     }
     await evaluate("document.querySelector('.local-node-recovery__actions button').click()")
     await wait("document.querySelector('.local-node-recovery__actions[aria-busy=true]')?.checkVisibility()")
     await frame('reconnecting-' + view)
     await wait("!document.querySelector('[data-local-node-recovery]') && document.querySelector('input[name=displayName]')?.checkVisibility()")
     await frame('reconnected-' + view)
   }
   receipt.passed = true
   return
 }
 if (scenario === '--local-diagnostics') {
   const button = "document.querySelector('.cluster-local-diagnostics button')"
   for (const [page, state, ready] of [
     ['mesh', 'active', "document.querySelector('.mesh-paths-pane')"],
     ['node', 'runtime-identity', "document.querySelector('[data-local-node-recovery]')"]
   ]) {
     window.setContentSize(1280, 900)
     await window.loadURL(url + '?local-diagnostics&scenario=' + state)
     for (let attempt = 0; attempt < 120 && !await evaluate(ready); attempt++) await delay(50)
     assert.ok(await evaluate('Boolean(' + ready + ')'))
     assert.equal(await evaluate(button + '.textContent'), 'Copy local diagnostics')
     await frame(page + '-wide')
     window.setContentSize(430, 780)
     await paint()
     assert.ok(await evaluate(`(() => { const rect = ${button}.getBoundingClientRect(); return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight })()`), 'the local diagnostic action is within the narrow viewport')
     await frame(page + '-narrow')
     await evaluate(button + '.click()')
     await paint()
     assert.equal(await evaluate(button + '.textContent'), 'Diagnostics copied')
     await frame(page + '-copied')
   }
   receipt.passed = true
   return
 }
 if (scenario === '--mesh-geography-overlay') {
   const wait = async expression => {
     for (let attempt = 0; attempt < 120; attempt++) {
       if (await evaluate(expression)) return
       await delay(50)
     }
     throw Error(expression)
   }
   const marker = `document.querySelector(${JSON.stringify('[data-geographic-point="saved:host:farm-3"]')})`
   const row = `document.querySelector(${JSON.stringify('[data-geography-row="saved:host:farm-3"]')})`
   const list = "document.querySelector('.mesh-geography__scroll')"
   const canvas = "document.querySelector('.mesh-explorer__canvas[data-geographic]')"
   const measurements = () => evaluate(`(() => {
     const mark = ${marker}, button = mark.getBoundingClientRect(), icon = mark.querySelector('svg').getBoundingClientRect()
     const map = ${canvas}.getBoundingClientRect()
     return { left: button.left - map.left, top: button.top - map.top, width: button.width, height: button.height, font: getComputedStyle(mark).fontSize,
       iconHeight: icon.height, atlasWidth: ${canvas}.querySelector('.mesh-geography__atlas').getBoundingClientRect().width }
   })()`)
   const reveal = async () => {
     const before = await measurements()
     const point = await evaluate(`(() => { const bounds = ${marker}.getBoundingClientRect()
       return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 } })()`)
     assert.ok(await evaluate(`${marker}.contains(document.elementFromPoint(${point.x}, ${point.y}))`), 'the geographic marker receives real pointer input')
     await evaluate(`${list}.scrollTop = ${list}.scrollHeight`)
     const visible = `(() => { const item = ${row}.getBoundingClientRect(), area = ${list}.getBoundingClientRect()
       const hit = document.elementFromPoint(item.left + item.width / 2, item.top + item.height / 2)
       return item.top >= Math.max(0, area.top) - 1 && item.bottom <= Math.min(innerHeight, area.bottom) + 1 && ${row}.contains(hit) })()`
     assert.equal(await evaluate(visible), false, 'the exact node begins outside the directory viewport')
     for (const type of ['mousePressed', 'mouseReleased']) {
       await window.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 })
     }
     await wait(`${row}.getAttribute('aria-pressed') === 'true' && ${visible}`)
     assert.equal(await evaluate(`${marker}.getAttribute('aria-pressed')`), 'true')
     assert.deepEqual(await measurements(), before, 'revealing the node does not change the map viewport')
     return evaluate(`${list}.scrollTop`)
   }
   window.setContentSize(1600, 920)
   window.webContents.debugger.attach('1.3')
   try {
     await window.loadURL(url + '?scenario=mesh-geography-overlay')
     await wait(`document.querySelectorAll('[data-geographic-point]').length === 7 && ${marker}?.checkVisibility()`)
     await paint()
     assert.ok(await evaluate("[...document.querySelectorAll('[data-geographic-point] > span:last-child')].every(label => label.scrollWidth <= label.clientWidth + 1)"), 'each short node name is fully readable')
     assert.ok(await evaluate(`${list}.getBoundingClientRect().left >= ${canvas}.getBoundingClientRect().right - 1`))
     await frame('geography-wide')
     receipt.wideScroll = await reveal()
     await frame('geography-selected')
     const before = await measurements()
     await evaluate("document.querySelector('[aria-label=' + JSON.stringify('Zoom in network') + ']').click()")
     await wait(`${canvas}.querySelector('.mesh-geography__atlas').getBoundingClientRect().width > ${before.atlasWidth} + 1`)
     const after = await measurements()
     assert.ok(Math.abs(before.left - after.left) + Math.abs(before.top - after.top) > 2, 'zoom moves the visual anchor')
     for (const field of ['width', 'height', 'font', 'iconHeight']) assert.equal(after[field], before[field], field + ' stays fixed')
     receipt.zoom = { before, after }
     await frame('geography-zoomed')

     await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
     window.setContentSize(680, 940)
     await window.loadURL(url + '?scenario=mesh-geography-overlay')
     await wait(`${marker}?.checkVisibility() && ${list}?.scrollHeight > ${list}?.clientHeight`)
     await paint()
     assert.ok(await evaluate(`${list}.getBoundingClientRect().top > ${canvas}.getBoundingClientRect().bottom`))
     receipt.narrowScroll = await reveal()
     await frame('geography-narrow')
   } finally { window.webContents.debugger.detach() }
   receipt.passed = true
   return
 }
 if (scenario === '--mesh-observation-refresh') {
   await window.loadURL(url + '?scenario=mesh-device-directory')
   const wait = async expression => {
     for (let i=0; i<120; i++) { if (await evaluate(expression)) return; await delay(50) }
     throw Error(expression)
   }
   const mesh = "document.querySelector('[data-cluster-page=mesh] [data-settings-observation-refresh]')"
   await wait(`${mesh}?.getAttribute('aria-busy') === 'false'`)
   await evaluate(`meshFixture.holdGatewayObservation(); ${mesh}.click()`)
   await wait(`${mesh}?.getAttribute('aria-busy') === 'true'`)
   await frame('mesh-refreshing')
   receipt.meshMotion = await evaluate(`${mesh}.querySelector('[data-icon-animation]')?.getAttribute('data-icon-animation')`)
   assert.equal(receipt.meshMotion, 'spin')
   await evaluate('meshFixture.releaseGatewayObservation()')
   await wait(`${mesh}?.getAttribute('aria-busy') === 'false'`)
   await frame('mesh-idle')
   window.webContents.debugger.attach('1.3')
   await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
   await evaluate(`meshFixture.holdGatewayObservation(); ${mesh}.click()`)
   await wait(`${mesh}?.getAttribute('aria-busy') === 'true'`)
   receipt.reduced = await evaluate(`({ icon: ${mesh}.querySelector('svg').getAttribute('data-semantic-icon'), animation: getComputedStyle(${mesh}.querySelector('[data-icon-animation]')).animationName })`)
   assert.equal(receipt.reduced.icon, 'status.loading')
   assert.equal(receipt.reduced.animation, 'none')
   await frame('mesh-refreshing-reduced-motion')
   await evaluate('meshFixture.releaseGatewayObservation()')
   await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] })
   window.webContents.debugger.detach()
   await evaluate("document.querySelector('.mesh-devices-action').click()")
   const devices = "document.querySelector('[data-cluster-page=devices] [data-settings-observation-refresh]')"
   await wait(`${devices}?.getAttribute('aria-busy') === 'false'`)
   await evaluate(`meshFixture.holdGatewayObservation(); ${devices}.click()`)
   await wait(`${devices}?.getAttribute('aria-busy') === 'true'`)
   await frame('devices-refreshing')
   await evaluate('meshFixture.releaseGatewayObservation()')
   window.setContentSize(530, 900)
   await evaluate("meshFixture.theme('light'); document.querySelector('[aria-label=\"Discovered Mesh nodes\"]').scrollIntoView({ block: 'center' })")
   await frame('devices-discovered-narrow')
   window.setContentSize(1280, 980)
   await evaluate("meshFixture.theme('dark'); meshFixture.selectSeparateNode()")
   const manage = "document.querySelector('button[aria-label=\"Manage SampleNode\"]')"
   await wait(`${manage}?.checkVisibility()`)
   await evaluate(`${manage}.scrollIntoView({ block: 'center' })`)
   await frame('devices-separate-identity')
   await evaluate(`${manage}.click()`)
   await wait("document.querySelector('[data-cluster-page=node] input[name=displayName]')?.value === 'SampleNode'")
   await frame('node-separate-publication')
   await evaluate("document.querySelector('.cluster-node-tabs [aria-controls$=-mesh-configuration]').click()")
   await wait("document.querySelector('.mesh-network-heading h3')?.textContent === 'Separate Mesh identity'")
   await frame('node-separate-gateway-wide')
   window.setContentSize(430, 780)
   await frame('node-separate-gateway-narrow')
   receipt.passed = true
   return
 }
 if (scenario === '--mesh-device-pairing') {
   await window.loadURL(url + '?scenario=mesh-device-pairing')
   for (let i = 0; i < 120 && !await evaluate("document.querySelector('.mesh-devices-action')?.checkVisibility()"); i++) await delay(50)
   const read = async expression => {
     for (let i = 0; i < 120; i++) { if (await evaluate(expression)) return; await delay(50) }
     throw Error(expression)
   }
   const select = async selector => {
     await read(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility()`)
     await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`)
   }
   const detail = '[aria-label="Selected device endpoint"]'
   const view = detail + ' .mesh-explorer__detail-actions button:last-child'
   await select('[data-mesh-device=paired-publisher]')
   await read(`document.querySelector(${JSON.stringify(view)})?.textContent === 'View in Devices'`)
   await evaluate(`document.querySelector(${JSON.stringify(detail)}).scrollIntoView({ block: 'center' })`)
   await frame('device-entry-from-map-wide')
   await select(view)
   const paired = "document.querySelector('[data-cluster-host=studio]')?.textContent"
   await read(`${paired}?.includes('Relay verified') && ${paired}?.includes('Resources unavailable')`)
   const row = '[data-cluster-host=studio] .cluster-machine-disclosure'
   await read(`document.querySelector('${row}')?.getAttribute('aria-expanded') === 'true'`)
   assert.equal(await evaluate("document.querySelectorAll('.cluster-machine').length"), 3)
   assert.equal(await evaluate("document.querySelector('[data-cluster-page=devices]').textContent.includes('Identity unconfirmed')"), true)
   assert.equal(await evaluate("document.querySelector('.cluster-machines-hero__content strong').textContent"), '2 local and saved devices · 1 unconfirmed link')
   await frame('device-entry-original-row-wide')
   await select('[data-settings-target=remote-execution]')
   await read('document.querySelector("[data-quick-task=open-device]")?.checkVisibility()')
   await frame('device-entry-from-quick-wide')
   await select('[data-quick-task=open-device]')
   await read('document.querySelector("[data-cluster-page=devices]")?.checkVisibility()')
   window.setContentSize(530, 900)
   await evaluate("meshFixture.theme('light')")
   await frame('device-entry-directory-narrow')
   window.setContentSize(1280, 900)
   await select('.settings-sidebar [data-settings-target=hosts]')
   await select('[aria-label="Network view"] button:last-child')
   await select('[aria-label="Network objects"] button:last-child')
   await evaluate(`(() => {
     const input = document.querySelector('.mesh-explorer__search input')
     Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Studio Mac')
     input.dispatchEvent(new Event('input', { bubbles: true }))
   })()`)
   const match = '[data-mesh-object="device"]'
   await read(`document.querySelectorAll('${match}').length === 1 && document.querySelector('${match} strong')?.textContent === 'Studio Mac'`)
   await select(match)
   for (const width of [530, 1280]) {
     window.setContentSize(width, 900)
     await evaluate("document.querySelector('.mesh-explorer__directory').scrollIntoView({ block: 'center' })")
     await frame('device-entry-published-name-' + width)
   }
   receipt.passed = true
   return
 }
 if (scenario === '--mesh-device-directory') {
   await window.loadURL(url + '?scenario=mesh-device-directory')
   for (let i = 0; i < 120 && !await evaluate("document.querySelector('.mesh-devices-action')?.checkVisibility()"); i++) await delay(50)
   assert.equal(await evaluate("document.querySelectorAll('.cluster-machine').length"), 0)
   await frame('mesh-network-wide')
   await evaluate("document.querySelector('.mesh-devices-action').click()")
   for (let i = 0; i < 120 && !await evaluate("document.querySelectorAll('.cluster-machine').length === 4"); i++) await delay(50)
   assert.equal(await evaluate("document.querySelectorAll('.cluster-machine').length"), 4)
   const wait = async expression => {
     for (let i = 0; i < 120; i++) { if (await evaluate(expression)) return; await delay(50) }
     throw Error(expression)
   }
   const studio = "document.querySelector('[data-cluster-host=studio] .cluster-machine-disclosure')"
   const local = "document.querySelector('[data-cluster-host=local] .cluster-machine-disclosure')"
   await wait("document.querySelector('.cluster-machines-coverage')?.textContent.includes('2 / 4 sampled')")
   await frame('mesh-devices-wide')
   receipt.columnAlignment = await evaluate(`(() => {
     const x = element => element.getBoundingClientRect().left
     const headings = [...document.querySelectorAll('.cluster-machines-column-headings > span')]
     return [${local}, ${studio}].map(row => [...row.children].slice(0, 5).map((cell, i) => Math.abs(x(cell) - x(headings[i]))))
   })()`)
   assert.ok(receipt.columnAlignment.every(row => row.every(delta => delta <= 1)), 'headed comparison columns share a grid')
   window.webContents.debugger.attach('1.3')
   await window.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
   const send = (method, params) => window.webContents.debugger.sendCommand(method, params)
   const option = value => `document.querySelector('[aria-label="Machine status filter"] [data-option="${value}"]')`
   const key = async (name, virtualKey) => {
     for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', {
       type, key: name, code: name, windowsVirtualKeyCode: virtualKey
     })
   }
   const mouse = async target => {
     const point = await evaluate(`(() => {
       const rect = ${target}.getBoundingClientRect()
       return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
     })()`)
     for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 })
   }
   const filter = value => evaluate(`(() => {
     const button = ${option(value)}
     const indicator = button.parentElement.querySelector('.segmented-control__indicator')
     return { selected: button.getAttribute('aria-checked') === 'true', focus: button.matches(':focus-visible'),
       border: getComputedStyle(button).borderTopWidth, outline: getComputedStyle(button).outlineStyle,
       fill: getComputedStyle(indicator).backgroundColor,
       devices: document.querySelectorAll('.cluster-machine').length }
   })()`)
   await mouse(option('observed'))
   receipt.filterPointer = await filter('observed')
   const { fill, ...pointer } = receipt.filterPointer
   assert.deepEqual(pointer, { selected: true, focus: false, border: '0px', outline: 'none', devices: 2 })
   assert.notEqual(fill, 'rgba(0, 0, 0, 0)', 'selection has a surface fill')
   await frame('mesh-devices-filter-pointer-wide')
   await key('ArrowRight', 39)
   await wait(`${option('attention')}.getAttribute('aria-checked') === 'true'`)
   receipt.filterKeyboard = await filter('attention')
   assert.equal(receipt.filterKeyboard.focus, true)
   assert.equal(receipt.filterKeyboard.outline, 'solid')
   assert.equal(receipt.filterKeyboard.devices, 2)
   await frame('mesh-devices-filter-keyboard-wide')
   await key('Home', 36)
   await wait(`${option('all')}.getAttribute('aria-checked') === 'true'`)
   const labelRects = selector => evaluate(`Array.from(document.querySelectorAll(${JSON.stringify(selector)}), button => {
     const range = document.createRange()
     range.selectNodeContents(button)
     return range.getClientRects().length
   })`)
   const filterButtons = '.cluster-machines-toolbar [role=radio]'
   receipt.wideFilterLines = await labelRects(filterButtons)
   assert.deepEqual(receipt.wideFilterLines, [1, 1, 1])
   receipt.wideRemoteViewLines = await labelRects('.cluster-machine-manage[aria-label^="Remote View"]')
   assert.ok(receipt.wideRemoteViewLines.length > 0 && receipt.wideRemoteViewLines.every(lines => lines === 1))
   await evaluate(`${studio}.focus()`)
   assert.equal(await evaluate(`document.hasFocus() && document.activeElement === ${studio}`), true)
   await window.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', unmodifiedText: '\r', windowsVirtualKeyCode: 13 })
   await window.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
   await wait(`${studio}.getAttribute('aria-expanded') === 'true'`)
   assert.equal(await evaluate(`document.activeElement === ${studio}`), true, 'keyboard focus stays on the exact device')
   receipt.motion = await evaluate(`(() => {
     const animation = document.querySelector('[data-cluster-host=studio] .cluster-machine-details').getAnimations()[0]
     if (!animation) return null
     animation.pause()
     animation.currentTime = 72
     return { name: animation.animationName, offset: animation.currentTime }
   })()`)
   assert.deepEqual(receipt.motion, { name: 'device-details-enter', offset: 72 })
   const expandedPanel = "document.querySelector('[data-cluster-host=studio] .cluster-machine-details')"
   const detailLayout = () => evaluate(`(() => {
     const panel = ${expandedPanel}
     const sheet = panel.querySelector('.cluster-machine-detail-surface')
     const [connections, resources] = sheet.querySelectorAll('.cluster-machine-detail-grid > section')
     const a = connections.getBoundingClientRect()
     const b = resources.getBoundingClientRect()
     const footer = sheet.querySelector('.cluster-machine-diagnostics').getBoundingClientRect()
     return {
       sideBySide: Math.abs(a.top - b.top) <= 1 && Math.abs(a.right - b.left) <= 1,
       stacked: Math.abs(a.left - b.left) <= 1 && Math.abs(a.bottom - b.top) <= 1,
       footerBelow: footer.top >= Math.max(a.bottom, b.bottom) - 1,
       overflow: sheet.scrollWidth - sheet.clientWidth
     }
   })()`)
   const midHeight = await evaluate(`${expandedPanel}.getBoundingClientRect().height`)
   await frame('mesh-device-detail-transition')
   await evaluate(`${expandedPanel}.getAnimations()[0].play(); ${studio}.blur()`)
   await frame('mesh-device-detail-wide')
   receipt.detailWide = await detailLayout()
   assert.deepEqual(receipt.detailWide, { sideBySide: true, stacked: false, footerBelow: true, overflow: 0 })
   const metrics = `${expandedPanel}.querySelector('.cluster-machine-resource-metrics')`
   receipt.resourceMeters = await evaluate(`Array.from(${metrics}.children, metric => ({
     label: metric.querySelector('dt').textContent,
     reading: metric.querySelector('strong').textContent,
     fill: parseFloat(metric.querySelector('.cluster-machine-meter__track i').style.width)
   }))`)
   assert.deepEqual(receipt.resourceMeters.map(({ label, reading }) => [label, reading]), [
     ['CPU', '34.0%'], ['Memory used', '63%'], ['Storage used', '66%']
   ])
   const expectedFills = [34, 62.5, (1 - 334 / 980) * 100]
   assert.ok(receipt.resourceMeters.every(({ fill }, i) => Math.abs(fill - expectedFills[i]) < .001), 'gauges display the original observation ratios')
   const expandedHeight = await evaluate(`${expandedPanel}.getBoundingClientRect().height`)
   assert.ok(midHeight > 0 && midHeight < expandedHeight, 'the panel occupies an intermediate height before the settled state')
   receipt.motion.heights = { intermediate: midHeight, expanded: expandedHeight }
   const studioRemote = `document.querySelector('[aria-label="Remote View for Studio Mac"]')`
   const selectionVisible = `document.querySelector('[aria-label="Remote View opening"]')?.textContent.includes('Studio gateway')`
   await evaluate(`${studioRemote}.click()`)
   await wait(selectionVisible)
   await frame('mesh-device-multi-carrier-wide')
   await evaluate(`meshFixture.failDeviceCarriers(true); ${studioRemote}.click()`)
   await wait(`document.querySelector('[aria-label="Remote View connection stages"]')?.textContent.includes('Stage unconfirmed')`)
   await frame('mesh-device-multi-carrier-unavailable')
   await evaluate(`meshFixture.failDeviceCarriers(false); ${studioRemote}.click()`)
   await wait(selectionVisible)
   await evaluate("document.querySelector('[data-cluster-host=studio] .cluster-machine-diagnostics summary').click()")
   await frame('mesh-device-technical-wide')
   await evaluate("document.querySelector('.cluster-add-device').click()")
   await evaluate("document.querySelector('[data-mesh-add=relay]').click()")
   await frame('mesh-devices-add-wide')
   receipt.relayForm = await evaluate(`(() => {
     const relay = document.querySelector('[data-mesh-add=relay]')
     const ssh = document.querySelector('[data-mesh-add=ssh]')
     const section = document.querySelector('.cluster-add-device-options .mesh-network-section')
     const label = section.querySelector('.mesh-form-field')
     const title = label.firstElementChild.getBoundingClientRect()
     const input = label.querySelector('input').getBoundingClientRect()
     return {
       relayExpanded: relay.getAttribute('aria-expanded') === 'true',
       relayFillDistinct: getComputedStyle(relay).backgroundColor !== getComputedStyle(ssh).backgroundColor,
       divider: getComputedStyle(section).borderTopStyle === 'solid',
       inputBelowLabel: input.top > title.bottom,
       inputFullWidth: Math.abs(input.width - label.clientWidth) <= 1
     }
   })()`)
   assert.deepEqual(receipt.relayForm, {
     relayExpanded: true, relayFillDistinct: true, divider: true, inputBelowLabel: true, inputFullWidth: true
   })
   await evaluate("document.querySelector('.cluster-add-device').click()")
   await evaluate(`${studio}.click()`)
   await evaluate("document.querySelector('[aria-label=\"Remote View for Workshop Mac\"]').click()")
   await frame('mesh-device-approval-wide')
   window.setContentSize(530, 810)
   await evaluate("meshFixture.theme('light')")
   await frame('mesh-devices-narrow')
   receipt.narrowFilterLines = await labelRects(filterButtons)
   assert.deepEqual(receipt.narrowFilterLines, [1, 1, 1])
   await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
   await mouse(option('attention'))
   receipt.filterReduced = await evaluate(`getComputedStyle(${option('attention')}.parentElement.querySelector('.segmented-control__indicator')).transitionDuration`)
   assert.equal(receipt.filterReduced, '0s')
   assert.equal((await filter('attention')).devices, 2)
   await frame('mesh-devices-filter-narrow')
   await mouse(option('all'))
   await evaluate(`${studio}.click(); ${studio}.scrollIntoView({ block: 'start' })`)
   assert.equal(await evaluate("document.querySelector('[data-cluster-host=studio] .cluster-machine-details').getAnimations().length"), 0)
   assert.equal(await evaluate(selectionVisible), true, 'the exact opening result survives filtering its device out and back in')
   await frame('mesh-device-detail-narrow')
   receipt.detailNarrow = await detailLayout()
   assert.deepEqual(receipt.detailNarrow, { sideBySide: false, stacked: true, footerBelow: true, overflow: 0 })
   await evaluate(`${metrics}.scrollIntoView({ block: 'center' })`)
   await frame('mesh-device-resources-narrow')
   const withheld = `document.querySelector('[data-cluster-host=datacenter]')`
   await evaluate(`${withheld}.querySelector('.cluster-machine-disclosure').click(); ${withheld}.scrollIntoView({ block: 'center' })`)
   assert.equal(await evaluate(`${withheld}.querySelector('.cluster-machine-resource-metrics')`), null)
   assert.equal(await evaluate(`${withheld}.textContent.includes('This device does not publish system resources.')`), true)
   await frame('mesh-device-withheld-narrow')
   await evaluate("document.querySelector('.settings-content__scroll:not([hidden])').scrollTop = 0")
   await evaluate("Array.from(document.querySelectorAll('.cluster-machines-hero button')).find(button => button.textContent === 'Share this device').click()")
   await wait("document.querySelector('[data-quick-view=mesh-share] [data-settings-field=mesh-share]')?.checkVisibility()")
   await frame('mesh-device-share-narrow')
   window.webContents.debugger.detach()
   receipt.passed = true
   return
 }
 if (scenario === '--cluster-frame') {
   const until = async test => {
     for (let i = 0; i < 120; i++) { if (await evaluate(test)) return; await delay(50) }
     throw Error(test)
   }
   const click = async selector => {
     const element = `document.querySelector(${JSON.stringify(selector)})`
     await until(`${element}?.checkVisibility()`)
     await evaluate(`${element}.click()`)
   }
   const activePane = "document.querySelector('.settings-content__scroll[data-settings-pane]:not([hidden])')"
   const metrics = () => evaluate(`(() => {
     const pane = ${activePane}
     const body = pane.querySelector('.cluster-workspace').getBoundingClientRect()
     const title = document.querySelector('.settings-content__title').getBoundingClientRect()
     const actions = document.querySelector('.settings-content__actions').getBoundingClientRect()
     const subtitle = document.querySelector('.settings-content__description')
     return {
       viewport: innerWidth, contentWidth: body.width,
       leftDifference: Math.abs(title.left - body.left), rightDifference: Math.abs(actions.right - body.right),
       subtitleLines: Math.round(subtitle.clientHeight / parseFloat(getComputedStyle(subtitle).lineHeight)),
       actionsClear: title.right <= actions.left, horizontalOverflow: pane.scrollWidth - pane.clientWidth
     }
   })()`)
   const navigate = target => click(`.settings-sidebar [data-settings-target="${target}"]`)
   window.setContentSize(2280, 980)
   await window.loadURL(url + '?scenario=cluster-settings')
   await until("document.querySelector('.mesh-explorer__canvas')?.checkVisibility()")
   await frame('cluster-mesh-ultrawide')
   receipt.mesh = await metrics()
   await navigate('devices')
   await frame('cluster-devices-ultrawide')
   receipt.devices = await metrics()
   await navigate('network-node')
   await frame('cluster-node-ultrawide')
   receipt.node = await metrics()
   await window.loadURL(url + '?scenario=gateway-join')
   await click('.mesh-gateway-join-action')
   const code = "document.querySelector('[aria-label=\"Gateway connection code\"]')"
   await until(`${code}?.checkVisibility()`)
   await evaluate(`(() => {
     const field = ${code}
     Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, meshFixture.workflowCode)
     field.dispatchEvent(new Event('input', {bubbles:true}))
   })()`)
   await until("document.querySelector('.mesh-join-form [type=submit]')?.disabled === false")
   await click('.mesh-join-form [type=submit]')
   await until("document.querySelector('.mesh-join-result')?.textContent.includes('Gateway connection not yet confirmed')")
   await click('.mesh-join-check')
   await until("document.querySelector('.mesh-join-result strong')?.textContent.startsWith('Checked.')")
   await frame('cluster-quick-join-ultrawide')
   await navigate('remote-execution')
   await until("document.querySelector('[data-quick-view=home]')?.checkVisibility()")
   receipt.quick = await metrics()

   window.setContentSize(530, 668)
   await window.loadURL(url + '?scenario=cluster-settings')
   await evaluate("meshFixture.theme('light')")
   const canvas = "document.querySelector('.mesh-explorer__canvas .react-flow__pane')"
   const viewport = "document.querySelector('.mesh-explorer__canvas .react-flow__viewport')"
   await until(`${canvas}?.checkVisibility()`)
   await evaluate(`${canvas}.scrollIntoView({block:'center'})`)
   await frame('cluster-mesh-map-narrow')
   const before = await evaluate(`(() => {
     const rect = ${canvas}.getBoundingClientRect()
     const x = Math.round(rect.left + rect.width / 2)
     const y = Math.round((Math.max(rect.top, ${activePane}.getBoundingClientRect().top) + Math.min(rect.bottom, innerHeight)) / 2)
     return { x, y, hit: Boolean(document.elementFromPoint(x, y)?.closest('.react-flow__pane')),
       scroll: ${activePane}.scrollTop, transform: ${viewport}.style.transform }
   })()`)
   assert.equal(before.hit, true, 'the wheel hit must be inside the real map pane')
   window.webContents.debugger.attach('1.3')
   await window.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
     type: 'mouseWheel', x: before.x, y: before.y, deltaY: 125, deltaX: 0,
   })
   await delay(350)
   const after = await evaluate(`({scroll: ${activePane}.scrollTop, transform: ${viewport}.style.transform})`)
   await evaluate(`document.querySelector('[aria-label="Zoom in network"]').click()`)
   await until(`${viewport}.style.transform !== ${JSON.stringify(after.transform)}`)
   window.webContents.debugger.detach()
   receipt.wheel = { pageScrolled: after.scroll > before.scroll, mapStayed: after.transform === before.transform, explicitZoom: true }
   await click('.mesh-devices-action')
   await until("document.querySelector('.cluster-machine-manage')?.checkVisibility()")
   await evaluate(`${activePane}.scrollTop = ${activePane}.scrollHeight`)
   await frame('cluster-devices-narrow')
   receipt.narrow = await evaluate(`(() => {
     const pane = ${activePane}
     const action = Array.from(pane.querySelectorAll('.cluster-machine-manage')).at(-1)
     const bounds = action.getBoundingClientRect()
     return { horizontalOverflow: pane.scrollWidth - pane.clientWidth,
       tailActionVisible: bounds.top >= pane.getBoundingClientRect().top && bounds.bottom <= innerHeight }
   })()`)
   for (const [page, layout] of [['Mesh', receipt.mesh], ['Devices', receipt.devices], ['Node', receipt.node], ['Quick', receipt.quick]]) {
     assert.ok(layout.viewport >= 2000 && layout.contentWidth <= 1081, `${page} must use a bounded ultra-wide reading column`)
     assert.ok(layout.leftDifference <= 2 && layout.rightDifference <= 2 && layout.subtitleLines === 1 && layout.actionsClear,
       `${page} header must align with the reading column without wrapping or colliding: ${JSON.stringify(layout)}`)
   }
   assert.deepEqual(receipt.wheel, { pageScrolled: true, mapStayed: true, explicitZoom: true })
   assert.deepEqual(receipt.narrow, { horizontalOverflow: 0, tailActionVisible: true })
   receipt.passed = true
   return
 }
 if (scenario === '--cluster-settings') {
   const until = async test => { for (let i = 0; i < 120; i++) { if (await evaluate(test)) return; await delay(50) } throw Error(test) }
   const click = async selector => {
     await until(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility()`)
     await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`)
   }
   const page = target => `.settings-sidebar [data-settings-target="${target}"]`
   const task = field => `[data-quick-task="${field}"]`
   const tab = field => `[role="tab"][aria-controls$="-${field}"]`
   const back = () => click('[aria-label="Back to All Quick tasks"]')
   const verifyGeography = async name => {
     const canvas = "document.querySelector('.mesh-explorer__canvas[data-geographic]')"
     const target = `document.querySelector(${JSON.stringify('[data-geography-row="saved:host:studio"]')})`
     await until(`${target}?.checkVisibility()`)
     await click('[aria-label="Fit observed topology"]')
     await evaluate(`${canvas}.scrollIntoView({ block: 'center' })`)
     await evaluate(`${target}.scrollIntoView({ block: 'nearest' })`)
     await frame(name)
     const nodes = await evaluate("document.querySelectorAll('[data-geography-row]').length")
     assert.equal(nodes, 4, 'the independent directory preserves the four unlocated objects')
     assert.equal(await evaluate(`${canvas}.querySelectorAll('[data-geographic-point]').length`), 0, 'unlocated objects have no map marker')
     const point = await evaluate(`(() => {
       const bounds = ${target}.getBoundingClientRect()
       return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
     })()`)
     const debuggerSession = window.webContents.debugger
     debuggerSession.attach('1.3')
     try {
       for (const type of ['mousePressed', 'mouseReleased']) {
         await debuggerSession.sendCommand('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 })
       }
     } finally {
       debuggerSession.detach()
     }
     await until(`${target}?.getAttribute('aria-pressed') === 'true'`)
     await until("document.querySelector('[aria-label=\"Selected saved connection\"] h4')?.textContent === 'Studio Mac'")
     return { nodes, selectedHost: 'studio' }
   }
   await window.loadURL(url + '?scenario=cluster-settings')
   await until("document.querySelector('.mesh-explorer__canvas')?.checkVisibility()")
   await frame('cluster-mesh-dark')
   receipt.geographyWide = await verifyGeography('cluster-mesh-geography-nodes-wide')
   await evaluate('document.querySelector("[data-settings-pane=hosts]").scrollTop = 0')
   await click('.mesh-devices-action')
   await until("document.querySelector('.cluster-machines')?.checkVisibility()")
   await frame('cluster-devices-dark')
   await click(page('network-node'))
   await until("document.querySelector('.network-node-section [aria-label]')?.checkVisibility()")
   await frame('cluster-node-identity-dark')
   await click(tab('mesh-configuration'))
   await until("document.querySelector('.mesh-network-heading')?.checkVisibility()")
   await frame('cluster-node-gateway-dark')
   await click(tab('incoming'))
   await frame('cluster-node-tailcat-dark')
   await click(tab('mesh-devices'))
   await frame('cluster-node-ssh-dark')
   await click(page('remote-execution'))
   await frame('cluster-quick-dark')
   const motion = async (field, selector) => evaluate(`(async () => {
     document.querySelector(${JSON.stringify(selector)}).click();
     await new Promise(done => requestAnimationFrame(done));
     return Array.from(document.querySelector('[data-quick-view="${field}"] .cluster-panel:not([hidden])')?.getAnimations() ?? []).map(item => item.animationName);
   })()`)
   receipt.enterMotion = await motion('mesh-share', task('mesh-share'))
   assert.ok(receipt.enterMotion.includes('cluster-arrive'))
   const sharePanel = "document.querySelector('[data-quick-view=mesh-share] .cluster-panel:not([hidden])')"
   receipt.entryFrame = await evaluate(`(() => {
     const panel = ${sharePanel}
     const animations = panel.getAnimations({ subtree: true })
     for (const animation of animations) {
       animation.pause()
       animation.currentTime = 50
     }
     return { elapsedMs: 50, opacity: Number(getComputedStyle(panel).opacity) }
   })()`)
   assert.ok(receipt.entryFrame.opacity > 0 && receipt.entryFrame.opacity < 1)
   await frame('cluster-quick-share-transition')
   await evaluate(`for (const animation of ${sharePanel}.getAnimations({ subtree: true })) animation.finish()`)
   await frame('cluster-quick-share-dark')
   await back()
   await click(task('prepare'))
   await frame('cluster-quick-start-dark')
   await back()
   await click(task('bindings'))
   await frame('cluster-quick-continue-dark')
   await back()
   await click(task('open-device'))
   await until('document.querySelector("[data-cluster-page=devices]")?.checkVisibility()')
   await frame('cluster-quick-devices-dark')
   await click(page('remote-execution'))
   await click(task('mesh-join'))
   await frame('cluster-quick-join-dark')
   await back()
   window.setContentSize(430, 844)
   await evaluate('meshFixture.theme("light")')
   await frame('cluster-quick-light-narrow')
   window.webContents.debugger.attach('1.3')
   await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
   receipt.reducedMotion = await motion('mesh-share', task('mesh-share'))
   assert.deepEqual(receipt.reducedMotion, [])
   await frame('cluster-quick-share-light-narrow')
   window.webContents.debugger.detach()
   await back()
   await evaluate("(() => { const picker = document.querySelector('.settings-section-picker'); picker.focus(); picker.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})); })()")
   await click('.settings-section-menu [data-settings-target="network-node"]')
   await click(tab('incoming'))
   await frame('cluster-node-tailcat-light-narrow')
   await evaluate("(() => { const picker = document.querySelector('.settings-section-picker'); picker.focus(); picker.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})); })()")
   await click('.settings-section-menu [data-settings-target="hosts"]')
   await evaluate('document.querySelector("[data-settings-pane=hosts]").scrollTop = 0')
   await frame('cluster-mesh-light-narrow')
   receipt.geographyNarrow = await verifyGeography('cluster-mesh-geography-nodes-narrow')
   receipt.overflow = await evaluate('Array.from(document.querySelectorAll("[data-settings-pane]")).filter(el=>el.checkVisibility()).map(el=>el.scrollWidth-el.clientWidth)')
   assert.deepEqual(receipt.overflow, [0])
   window.setContentSize(1280, 980)
   await window.loadURL(url + '?scenario=initial')
   await until("document.querySelector('[data-cluster-page=mesh]')?.textContent.includes('Mesh Relay is off on this Core')")
   await frame('cluster-mesh-relay-disabled-dark')
   receipt.passed = true
   return
 }
 if (scenario === '--remote-landing') {
   const until = async test => { for (let i=0;i<120;i++) { if (await evaluate(test)) return; await delay(50) }; throw Error(test) }
   await window.loadURL(url+'?scenario=remote-landing')
   await until("document.querySelector('[data-quick-view=prepare] .cluster-landing img')?.naturalWidth > 0")
   await frame('remote-prepare-wide-dark')
   await evaluate("document.querySelector('.cluster-journey-nav button').click()")
   await evaluate("document.querySelector('[data-quick-task=bindings]').click()")
   await until("document.querySelector('.remote-execution-empty__actions button')?.checkVisibility()")
   await frame('remote-work-empty-wide-dark')
   await evaluate("document.querySelector('.cluster-journey-nav button').click()")
   await evaluate("document.querySelector('[data-quick-task=prepare]').click()")
   window.setContentSize(540,870)
   await evaluate('meshFixture.theme("light"); meshFixture.localOnly()')
   await until("document.querySelector('.remote-execution-prepare > .remote-execution-feedback button')?.checkVisibility()")
   await frame('remote-prepare-no-device-narrow-light')
   receipt.passed = true
   return
 }
 if (scenario === '--gateway-navigation') {
   const until = async test => { for (let i=0;i<120;i++) { if (await evaluate(test)) return; await delay(50) }; throw Error(test) }
   const child = '[data-settings-target="remote-execution"]'
   const sidebar = `.settings-sidebar nav ${child}`
   const pickerItem = `document.querySelector(${JSON.stringify(`.settings-section-menu ${child}`)})`
   const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`)
   await window.loadURL(url+'?scenario=initial')
   await until(`document.querySelector(${JSON.stringify(sidebar)})?.checkVisibility() && document.querySelector('.mesh-explorer__canvas')?.checkVisibility()`)
   await frame('mesh-map-and-gateway-navigation')
   await click('.mesh-gateway-join-action')
   await until(`document.querySelector(${JSON.stringify(sidebar)})?.getAttribute('aria-current') === 'page' && document.querySelector('.mesh-join-landing')?.checkVisibility()`)
   await frame('gateway-wizard-sidebar-selected')
   await click('.settings-sidebar nav [data-settings-target="hosts"]')
   await until("document.querySelector('.mesh-explorer__canvas')?.checkVisibility()")
   window.setContentSize(520,870)
   await evaluate('meshFixture.theme("light")')
   await until("document.querySelector('.settings-section-picker')?.checkVisibility()")
   await evaluate("(() => { const picker = document.querySelector('.settings-section-picker'); picker.focus(); picker.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})); })()")
   await until(`${pickerItem}?.checkVisibility()`)
   await evaluate(`${pickerItem}.scrollIntoView({block:'center'})`)
   await frame('gateway-wizard-narrow-menu')
   await evaluate(`${pickerItem}.click()`)
   await until("document.querySelector('[data-quick-task=mesh-join]')?.checkVisibility()")
   await click('[data-quick-task=mesh-join]')
   await until("document.querySelector('.settings-section-picker')?.textContent === 'Quick' && document.querySelector('.mesh-join-landing')?.checkVisibility()")
   await frame('gateway-wizard-narrow-selected')
   receipt.passed = true
   return
 }
 if (scenario === '--gateway-join' || scenario === '--gateway-check') {
   const until = async test => { for (let i=0;i<120;i++) { if (await evaluate(test)) return; await delay(50) }; throw Error(test) }
   const codeField = 'document.querySelector(\'[aria-label="Gateway connection code"]\')'
   const start = async () => {
     await until("Boolean(document.querySelector('.mesh-gateway-join-action'))")
     await evaluate("document.querySelector('.mesh-gateway-join-action').click()")
     await until(`Boolean(${codeField})`)
     await evaluate(`(() => { const field=${codeField}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,meshFixture.workflowCode);field.dispatchEvent(new Event('input',{bubbles:true})) })()`)
     await until("document.querySelector('.mesh-peer-preview')?.textContent.includes('gateway.example')")
   }
   await window.loadURL(url+'?scenario=gateway-join')
   await until("Boolean(document.querySelector('.mesh-gateway-join-action'))")
   await frame('gateway-entry-dark')
   await start()
   await until("document.querySelector('.mesh-join-form [type=submit]')?.disabled === false")
   await frame('gateway-preview-dark')
   await evaluate("document.querySelector('.mesh-join-form [type=submit]').click()")
   await until("document.querySelector('.mesh-join-result')?.textContent.includes('Gateway connection not yet confirmed')")
   if (scenario === '--gateway-check') {
     const button = "document.querySelector('.mesh-join-check')"
     const disclosure = "document.querySelector('.mesh-join-code-disclosure')"
     const activeScale = () => evaluate(`getComputedStyle(${button}.firstElementChild).scale`)
     await evaluate(`${disclosure}.open = true; ${button}.scrollIntoView({block:'center'}); meshFixture.holdGatewayObservation()`)
     assert.equal(await evaluate(`(${disclosure}.textContent.match(/Gateway connection code/g) ?? []).length`), 1)
     window.webContents.debugger.attach('1.3')
     const point = await evaluate(`(() => { const rect = ${button}.getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } })()`)
     const pointer = (type, buttons) => window.webContents.debugger.sendCommand('Input.dispatchMouseEvent',
       { type, ...point, button: type === 'mouseMoved' ? 'none' : 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1 })
     await pointer('mouseMoved', 0)
     await pointer('mousePressed', 1)
     await until(`getComputedStyle(${button}.firstElementChild).scale === '0.97'`)
     const actionWidth = () => evaluate(`${button}.getBoundingClientRect().width`)
     const pressedWidth = await actionWidth()
     await frame('gateway-check-pressed-wide')
     receipt.pressScale = await activeScale()
     await pointer('mouseReleased', 0)
     await until(`${button}.getAttribute('aria-busy') === 'true'`)
     assert.equal(await actionWidth(), pressedWidth)
     await frame('gateway-check-pending-wide')
     assert.equal(await evaluate(`document.activeElement === ${button}`), true)
     await evaluate('meshFixture.releaseGatewayObservation()')
     await until("document.querySelector('.mesh-join-result')?.textContent.includes('WebSocket upgrade (HTTP 403)')")
     assert.equal(await evaluate("document.querySelector('[data-mote-task-action-id=mesh-gateway-diagnosis]')?.checkVisibility()"), true)
     assert.equal(await actionWidth(), pressedWidth)
     receipt.stableActionWidth = pressedWidth
     await evaluate("document.querySelector('.mesh-join-result details').open = true")
     await frame('gateway-check-refused-wide')
     window.setContentSize(570, 870)
     await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
     await evaluate("meshFixture.theme('light'); document.querySelector('.mesh-join-result details').scrollIntoView({block:'center'})")
     await frame('gateway-check-refused-narrow')
     await evaluate(`meshFixture.theme('light'); meshFixture.holdGatewayObservation(); ${button}.scrollIntoView({block:'center'}); ${button}.click()`)
     await until(`${button}.getAttribute('aria-busy') === 'true'`)
     receipt.reducedPendingMotion = await evaluate(`${button}.getAnimations({subtree:true}).length`)
     assert.equal(receipt.reducedPendingMotion, 0)
     await frame('gateway-check-pending-reduced-narrow')
     await evaluate('meshFixture.confirmGateway(); meshFixture.releaseGatewayObservation()')
     await until("document.querySelector('.mesh-join-result strong')?.textContent === 'Connected to gateway'")
     assert.equal(await evaluate("document.querySelector('[data-mote-task-action-id=mesh-gateway-diagnosis]')?.checkVisibility()"), false)
     await frame('gateway-check-connected-reduced-narrow')
     window.webContents.debugger.detach()
     receipt.passed = true
     return
   }
   await frame('gateway-approval-dark')
   await evaluate("meshFixture.confirmGateway();document.querySelector('.mesh-join-result button.primary-button').click()")
   await until("document.querySelector('.mesh-join-result')?.textContent.includes('Connected to gateway')")
   await frame('gateway-connected-dark')
   await evaluate("document.querySelector('.mesh-join-result button.primary-button').click()")
   await until("Boolean(document.querySelector('.cluster-overview-header'))")
   window.setContentSize(570,870)
   await window.loadURL(url+'?scenario=runtime-identity');await evaluate('meshFixture.theme("light")')
   await until("Boolean(document.querySelector('.mesh-gateway-join-action'))")
   await evaluate("document.querySelector('.mesh-gateway-join-action').click()")
   await until("Boolean(document.querySelector('.mesh-join-identity-flag') && document.querySelector('[aria-label=\"Gateway connection code\"]')?.disabled)")
   await frame('gateway-recovery-light-narrow')
   await evaluate("Array.from(document.querySelectorAll('.mesh-identity-recovery button')).find(button => button.textContent.startsWith('Create a new identity')).click()")
   await until("Boolean(document.querySelector('[data-confirm-label=\"Create identity\"]'))")
   await frame('gateway-identity-confirmation-light-narrow')
   await evaluate("document.querySelector('.confirmation-dialog__cancel').click()")
   await evaluate("Array.from(document.querySelectorAll('.mesh-identity-recovery button')).find(button => button.textContent.startsWith('Import original backup')).click()")
   await until("!document.querySelector('.mesh-identity-recovery')")
   await frame('gateway-identity-import-light-narrow')
   await window.loadURL(url + '?scenario=runtime-identity')
   await until("Boolean(document.querySelector('.mesh-gateway-join-action'))")
   await evaluate("meshFixture.theme('light'); document.querySelector('.mesh-gateway-join-action').click(); meshFixture.seedGatewayCode()")
   await until("Boolean(document.querySelector('.mesh-identity-recovery'))")
   await evaluate("Array.from(document.querySelectorAll('.mesh-identity-recovery button')).find(button => button.textContent.startsWith('Create a new identity')).click()")
   await evaluate("document.querySelector('[data-confirm-label=\"Create identity\"]').click()")
   await until("document.querySelector('[data-mesh-phase=\"identity\"] .mesh-join-signal')?.getAnimations({subtree:true}).some(a => a.playState === 'running')")
   const motion = () => evaluate("document.querySelector('.mesh-join-signal')?.getAnimations({subtree:true}).filter(a=>a.playState==='running').length ?? 0")
   await frame('gateway-identity-in-motion-light-narrow')
   assert.ok(await motion() > 0)
   await evaluate("meshFixture.confirmSeparate()")
   await until("document.querySelector('.mesh-gateway-join')?.textContent.includes('Using separate Mesh identity')")
   assert.equal(await evaluate(`${codeField}.value === meshFixture.workflowCode`), true)
   await until("document.querySelector('.mesh-join-form [type=submit]')?.textContent === 'Connect'")
   await frame('gateway-identity-ready-light-narrow')
   window.webContents.debugger.attach('1.3')
   await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-motion',value:'reduce'}]})
   assert.equal(await motion(), 0)
   await frame('gateway-identity-reduced-motion-light-narrow')
   window.webContents.debugger.detach()
   receipt.passed = true
   return
 }
 if (scenario === '--settings-inputs') {
   receipt.providerToolbarGaps = []
   const element = selector => `document.querySelector(${JSON.stringify(selector)})`
   const until = async check => {
     for (let attempt = 0; attempt < 120; attempt++) { if (await evaluate(check)) return; await delay(50) }
     throw Error('Production Settings field did not appear: ' + check)
   }
   window.webContents.debugger.attach('1.3')
   const focus = async selector => {
     const target = element(selector)
     await until(`${target}?.checkVisibility()`)
     await evaluate(`${target}.focus({ preventScroll: true })`)
     for (const type of ['keyDown', 'keyUp']) {
       await window.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
     }
     await evaluate(`${target}.scrollIntoView({ block: 'center', inline: 'nearest' }); ${target}.focus({ preventScroll: true })`)
     assert.equal(await evaluate(`document.activeElement === ${target} && ${target}.matches(':focus-visible')`), true,
       'Original field receives visible keyboard focus: ' + selector)
   }
   const click = selector => evaluate(`${element(selector)}?.click()`)
   const fill = (selector, value) => evaluate(`(() => {
     const field = ${element(selector)}
     const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
     Object.getOwnPropertyDescriptor(prototype, 'value').set.call(field, ${JSON.stringify(value)})
     field.dispatchEvent(new Event('input', { bubbles: true }))
   })()`)
   const field = label => `[aria-label="${label}"]`
   const cases = {
     providers: async () => {
       const search = field('Filter providers')
       await until(`Boolean(${element(search)}?.closest('[data-settings-search-highlight]'))`)
       await focus(search)
       const reveal = await evaluate(`(() => {
         const panel = ${element(search)}.closest('[data-settings-search-highlight]')
         return panel && { outline: getComputedStyle(panel).outlineStyle, focusInside: panel.matches(':focus-within') }
       })()`)
       assert.deepEqual(reveal, { outline: 'none', focusInside: true })
       await fill(search, 'codex')
       await until(`document.querySelector('[data-provider-id="codex"]')?.checkVisibility()`)
       await click(field('Select Codex for comparison'))
       await focus(search)
       const gap = await evaluate(`(() => {
         const select = ${element(field('Provider Host'))}
         const refresh = ${element(field('Refresh Provider capabilities'))}
         const toolbar = getComputedStyle(select.closest('.provider-comparison__toolbar'))
         const host = select.getBoundingClientRect(), action = refresh.getBoundingClientRect()
         const sameRow = host.top < action.bottom && action.top < host.bottom
         return { viewport: innerWidth, sameRow, hostWidth: host.width,
           actual: sameRow ? (toolbar.direction === 'rtl' ? host.left - action.right : action.left - host.right) : action.top - host.bottom,
           required: parseFloat(sameRow ? toolbar.columnGap : toolbar.rowGap) }
       })()`)
       receipt.providerToolbarGaps.push(gap)
     },
     executor: async () => {
       await until("Boolean([...document.querySelectorAll('.settings-pane-toolbar button')].find(button => button.textContent.trim() === 'Add executor'))")
       await evaluate("[...document.querySelectorAll('.settings-pane-toolbar button')].find(button => button.textContent.trim() === 'Add executor').click()")
       await focus('[data-executor-provider]')
       await fill(field('Executor arguments'), '--model "review model"')
     },
     host: async () => {
       await until("Boolean(document.querySelector('.host-edit-disclosure summary'))")
       await click('.host-edit-disclosure summary')
       await focus('.host-edit-grid input[type="number"]')
       assert.equal(await evaluate('document.activeElement.value'), '2222')
     },
     incoming: async () => {
       const address = field('Private Tailcat address')
       await focus(address)
       await evaluate("document.querySelector('.host-tailcat-preparation').scrollIntoView({ block: 'start' })")
       assert.equal(await evaluate(`(() => { const r = ${element(address)}.getBoundingClientRect();
         const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return at === ${element(address)} })()`), true)
       assert.equal(await evaluate('document.activeElement.type'), 'password')
       assert.equal(await evaluate('document.activeElement.readOnly'), true)
     },
     mesh: async () => {
       const code = field('Paste a connection code')
       await focus(code)
       await fill(code, 'incomplete-review-code')
       await click('.mesh-peer-pairing button')
       await until(`${element(code)}?.getAttribute('aria-invalid') === 'true'`)
       await focus(code)
     },
     node: async () => {
       await focus('[name="allowedPaths"]')
       await evaluate(`(() => {
         const publish = document.querySelector('[data-settings-field="publishing"]')
         const scroll = publish.closest('.settings-content__scroll')
         scroll.scrollTop += publish.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 8
       })()`)
       assert.ok(await evaluate("document.activeElement.value.includes('review')"))
       assert.ok(await evaluate(`(() => {
         const heading = document.querySelector('[data-settings-field="publishing"] h3')
         return heading.getBoundingClientRect().top >= heading.closest('.settings-content__scroll').getBoundingClientRect().top
       })()`), 'The whole Node publication heading is visible')
     },
     remote: async () => {
       const agent = field('Agent runs on')
       await focus(agent)
       const outline = await evaluate(`(() => {
         const style = getComputedStyle(${element(agent)})
         return { width: style.outlineWidth, offset: style.outlineOffset }
       })()`)
       assert.deepEqual(outline, { width: '1px', offset: '-1px' })
     }
   }
   for (const name of requestedCases.length ? requestedCases : Object.keys(cases)) {
     const prepare = cases[name]
     assert.equal(typeof prepare, 'function', 'Known Runtime Settings input capture case')
     for (const [width, theme] of [[1280, 'dark'], [520, 'light']]) {
       window.setContentSize(width, 900)
       await window.loadURL(url + '?scenario=settings-inputs&case=' + name)
       await evaluate(`meshFixture.theme(${JSON.stringify(theme)})`)
       await prepare()
       assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'), 'No horizontal page overflow')
       assert.equal(await evaluate(`document.documentElement.dataset.appearance === ${JSON.stringify(theme)}`), true)
       await frame('inputs-' + name + '-' + theme + '-' + width)
     }
   }
   for (const gap of receipt.providerToolbarGaps) {
     assert.ok(gap.actual >= gap.required && gap.required > 0,
       'The Host control and Refresh preserve the Provider toolbar gap: ' + JSON.stringify(gap))
   }
   receipt.passed = true
   return
 }
 if (scenario === '--device-workflow') {
   const until = async test => { for (let i=0;i<120;i++) { if (await evaluate(test)) return; await delay(50) }; throw Error(test) }
   const field = name => `document.querySelector('[aria-label="${name}"]')`
   await window.loadURL(url+'?scenario=initial')
   await until("document.querySelector('.cluster-overview-header')?.textContent.includes('Open a device')")
   await frame('device-tasks')
   await evaluate("document.querySelector('.cluster-overview-header button:last-of-type').click()")
   await until(`Boolean(${field('Device access link')})`)
   await frame('use-another-device')
   await evaluate("document.querySelector('.settings-sidebar [data-settings-target=hosts]').click()")
   await until("Boolean(document.querySelector('.cluster-overview-header button'))")
   await evaluate("document.querySelector('.cluster-overview-header button').click()")
   await until(`Boolean(${field('Gateway connection code')})`)
   await evaluate(`(()=>{const e=${field('Gateway connection code')};Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,meshFixture.workflowCode);e.dispatchEvent(new Event('input',{bubbles:true}))})()`)
   await until("document.querySelector('.mesh-peer-preview')?.textContent.includes('gateway.example')")
   await frame('join-preview')
   window.setContentSize(550,900);await evaluate('meshFixture.theme("light")')
   await evaluate("document.querySelector('.mesh-join-form').scrollIntoView({block:'center'})");await frame('join-preview-narrow')
   window.setContentSize(1280,980);await window.loadURL(url+'?scenario=workflow-gateway');await openGateway()
   await until(`Boolean(${field('Device to manage')})`)
   await evaluate(`(()=>{const e=${field('Device to manage')};e.value=Array.from(e.options).find(option => option.textContent.includes("Office gateway")).value;e.dispatchEvent(new Event('change',{bubbles:true}))})()`)
   await until("document.querySelector('.mesh-network-heading h3')?.textContent.includes('Office gateway')")
   await frame('managed-gateway')
   await evaluate(`(()=>{const e=${field('Paste a connection code')};Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,meshFixture.workflowDeviceCode);e.dispatchEvent(new Event('input',{bubbles:true})); e.scrollIntoView({block:'center'})})()`)
   await until("document.querySelector('.mesh-peer-pairing button')?.textContent === 'Approve device'")
   await frame('gateway-membership-approval')
   await until(`Boolean(${field('Mesh device public keys')})`)
   await evaluate("document.querySelector('.mesh-device-access').open=true;document.querySelector('.mesh-device-access').scrollIntoView({block:'center'})")
   await frame('endpoint-approval')
   await evaluate("meshFixture.endpoint();document.querySelector('.mesh-network-heading button').click();document.querySelector('.mesh-settings-share').open=true")
   await until("!document.querySelector('[data-settings-field=mesh-link]>button')?.disabled")
   await evaluate("document.querySelector('[data-settings-field=mesh-link]>button').click()")
   await until(`Boolean(${field('Mesh access link')})`)
   await evaluate("document.querySelector('.mesh-link-result').scrollIntoView({block:'center'})")
   await frame('gateway-access-link')
   receipt.passed=true;return
 }
 if (scenario === '--runtime-identity') {
  await window.loadURL(url+'?scenario=runtime-identity');await openGateway()
  for(let i=0;i<200;i++){if(await evaluate('Boolean(document.querySelector("[data-mesh-settings] .primary-button"))'))break;await delay(30)}
  assert.match(await evaluate('document.querySelector("[data-mesh-settings] .primary-button")?.textContent'),/Restore from backup/u)
  await frame('runtime-identity-dark')
  window.setContentSize(520,900);await evaluate('meshFixture.theme("light")');await frame('runtime-identity-narrow-light')
  await evaluate('document.querySelector("[data-mesh-settings] .primary-button").click()')
  for(let i=0;i<200;i++){if(await evaluate('Boolean(document.querySelector("[aria-label=\\"Mesh network\\"]"))'))break;await delay(30)}
  assert.match(await evaluate('document.querySelector("[data-mesh-settings]")?.textContent'),/Connect to a gateway/u)
  window.setContentSize(1280,980);await window.loadURL(url+'?scenario=runtime-identity-blocked');await openGateway()
  for(let i=0;i<200;i++){if(await evaluate('document.querySelector("[data-mesh-settings] .primary-button")?.textContent==="Check again"'))break;await delay(30)}
  assert.equal(await evaluate('document.querySelector("[data-mesh-settings] .primary-button")?.textContent'),'Check again')
  await frame('runtime-identity-blocked-dark')
  window.setContentSize(520,900);await evaluate('meshFixture.theme("light");document.querySelector("[data-mesh-settings] details").open = true');await frame('runtime-identity-blocked-narrow-light')
  receipt.passed=true
  return
 }
 const topologyGeometry=()=>evaluate(`(()=>{const canvas=document.querySelector('.mesh-explorer__canvas');if(!canvas)return null;const bounds=canvas.getBoundingClientRect(),nodes=Array.from(canvas.querySelectorAll('.mesh-explorer-node')).map(node=>{const rect=node.getBoundingClientRect();return{text:node.textContent,left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom,width:rect.width,effectiveFontSize:parseFloat(getComputedStyle(node.querySelector('strong')).fontSize)*rect.width/188}}),own=nodes.find(node=>node.text.includes('THIS CORE')||node.text.includes('LOCAL DEVICE'));return{canvas:{left:bounds.left,right:bounds.right,top:bounds.top,bottom:bounds.bottom},nodes,own,arrangeVisible:Boolean(Array.from(document.querySelectorAll('button')).find(button=>button.getAttribute('aria-label')==='Rearrange observed topology')?.getBoundingClientRect().width)}})()`)
 const assertTopologyFits=geometry=>{assert.ok(geometry?.own,'the original This Core node exists in the real topology');assert.equal(geometry.nodes.length,3,'the controlled topology keeps every observed peer');for(const node of geometry.nodes)assert.ok(node.left>=geometry.canvas.left-1&&node.right<=geometry.canvas.right+1&&node.top>=geometry.canvas.top-1&&node.bottom<=geometry.canvas.bottom+1,node.text+' remains inside the responsive canvas');assert.ok(geometry.own.effectiveFontSize>=10,'responsive fitting retains at least 10px effective node label text');assert.ok(geometry.arrangeVisible,'Arrange remains available beside the fitted topology')}
 for(let i=0;i<250;i++){if(await evaluate('Boolean(document.querySelector(".mesh-paths-pane"))'))break;await delay(40)}
 await frame('overview-dark')
 await evaluate('meshFixture.theme("light")');await frame('overview-light')
 await evaluate("document.querySelector('[aria-label=\"Network view\"] button:nth-child(2)').click()")
 window.setContentSize(520,900);await evaluate('meshFixture.theme("dark")');await frame('overview-narrow-dark')
 receipt.narrowTopology=await topologyGeometry();assertTopologyFits(receipt.narrowTopology)
 window.setContentSize(1280,980);await openGateway()
 for(let i=0;i<250;i++){if(await evaluate('Boolean(document.querySelector("[aria-label=\\"Mesh network\\"]"))'))break;await delay(40)}
 assert.equal(await evaluate('Boolean(document.querySelector("[data-mesh-settings]"))'),true,'actual Settings Mesh editor mounted')
 await frame('wide-dark')
 await evaluate('meshFixture.theme("light")');await frame('wide-light')
 window.setContentSize(520,900);await evaluate('meshFixture.theme("dark")');await frame('narrow-dark')
 const saveFlowGeometry=()=>evaluate(`(()=>{const view=document.querySelector('[data-settings-pane=network-node]'),peer=document.querySelector('[aria-label="Mesh peer codes"]').getBoundingClientRect(),field=document.querySelector('.mesh-gateway-fields').getBoundingClientRect(),barElement=document.querySelector('[data-mesh-settings] > .settings-pane-actions'),bar=barElement.getBoundingClientRect(),viewport=view.getBoundingClientRect(),button=barElement.querySelector('button'),buttonRect=button.getBoundingClientRect(),hit=document.elementFromPoint(buttonRect.left+buttonRect.width/2,buttonRect.top+buttonRect.height/2);return{position:getComputedStyle(barElement).position,paddingBottom:parseFloat(getComputedStyle(view).paddingBottom),scrollTop:view.scrollTop,scrollHeight:view.scrollHeight,clientHeight:view.clientHeight,peer:{top:peer.top,bottom:peer.bottom},fieldBottom:field.bottom,saveBarTop:bar.top,saveBarBottom:bar.bottom,viewTop:viewport.top,viewBottom:viewport.bottom,overlapsPeerCodes:peer.left<bar.right&&peer.right>bar.left&&peer.top<bar.bottom&&peer.bottom>bar.top,saveActionReachable:Boolean(hit&&button.contains(hit)),feedback:barElement.querySelector('[role=status],[role=alert]')?.textContent}})()`)
 receipt.narrowInitialFlow=await saveFlowGeometry();assert.equal(receipt.narrowInitialFlow.position,'static','the Mesh save bar participates in normal document flow');assert.equal(receipt.narrowInitialFlow.overlapsPeerCodes,false,'the 520px first screen never covers peer codes with its save bar');assert.ok(receipt.narrowInitialFlow.paddingBottom<=17,'the former sticky-bar bottom reservation is removed')
 await evaluate('(()=>{const view=document.querySelector("[data-settings-pane=network-node]");view.scrollTop=(view.scrollHeight-view.clientHeight)*.55})()');await frame('narrow-middle-fields');receipt.narrowMiddleFlow=await saveFlowGeometry();assert.equal(receipt.narrowMiddleFlow.overlapsPeerCodes,false,'the 520px middle scroll position keeps peer codes clear of save feedback')
 await evaluate('(()=>{const view=document.querySelector("[data-settings-pane=network-node]");view.scrollTop=view.scrollHeight})()');await paint();receipt.narrowClearance=await saveFlowGeometry();assert.ok(receipt.narrowClearance.fieldBottom<=receipt.narrowClearance.saveBarTop+1,'the last Mesh field precedes the in-flow save bar at 520px');assert.ok(receipt.narrowClearance.saveBarTop>=receipt.narrowClearance.viewTop-1&&receipt.narrowClearance.saveBarBottom<=receipt.narrowClearance.viewBottom+1,'the complete save service window is reachable at the bottom');assert.equal(receipt.narrowClearance.saveActionReachable,true,'the real Save Mesh settings button is hit-testable');assert.ok(receipt.narrowClearance.feedback,'save feedback remains available in the in-flow service window');await frame('narrow-lower-fields')
 window.setContentSize(1280,980);await evaluate('meshFixture.failure();document.querySelector(".mesh-network-heading button").click();document.querySelector("[data-settings-pane=network-node]").scrollTop=0');await paint()
 receipt.failureWindow=await evaluate(`(()=>{const view=document.querySelector('[data-settings-pane=network-node]').getBoundingClientRect(),statusElement=document.querySelector('.mesh-network-status'),status=statusElement.getBoundingClientRect(),issueElement=statusElement.querySelector('.settings-inline-error'),issue=issueElement.getBoundingClientRect();return{text:statusElement.textContent,statusTop:status.top,statusBottom:status.bottom,issueTop:issue.top,issueBottom:issue.bottom,viewTop:view.top,viewBottom:view.bottom}})()`);assert.match(receipt.failureWindow.text,/Mesh apply unavailable/,'failed apply is stated without disguising it as a healthy apply');assert.match(receipt.failureWindow.text,/previous listener remains active/,'the original healthy listener remains explicitly available');assert.match(receipt.failureWindow.text,/Listening on 127\.0\.0\.1:8444/,'the active listener address stays beside the failure');assert.ok(receipt.failureWindow.statusTop>=receipt.failureWindow.viewTop&&receipt.failureWindow.issueBottom<=receipt.failureWindow.viewBottom,'failure issue and Mesh listening facts share the captured service window');await frame('failed-new-listener')
 window.webContents.debugger.attach('1.3'); const point=await evaluate('(()=>{const r=document.querySelector("[data-settings-pane=network-node]").getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()'); await window.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseWheel',...point,deltaY:2400,deltaX:0});await paint();assert.ok(await evaluate('document.querySelector("[data-settings-pane=network-node]").scrollTop>0'),'actual native wheel scrolls the Mesh network fields');await frame('lower-fields')
 await evaluate('document.querySelector(".mesh-settings-share").open=true;meshFixture.endpoint();document.querySelector(".mesh-network-heading button").click()');await paint();await evaluate('document.querySelector("[data-settings-field=mesh-link]").scrollIntoView({block:"end"})');await frame('original-host-endpoint')
 await evaluate(`(()=>{const e=document.querySelector('[aria-label="Original Mesh endpoint offer"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,JSON.stringify(meshFixture.originalOffer));e.dispatchEvent(new Event('input',{bubbles:true}))})()`);await paint();await evaluate('document.querySelector("[data-settings-field=mesh-link]>button").click()');await paint();await evaluate('document.querySelector(".mesh-link-result details").open=true;document.querySelector(".mesh-link-result").scrollIntoView({block:"center"})');await frame('original-link-identity')
 await evaluate(`document.querySelector('.cluster-node-tabs [aria-controls$="-mesh-devices"]').click()`);await frame('saved-connections')
 await evaluate('meshFixture.localOnly()');await paint();receipt.singleHost=await evaluate(`(()=>{const pane=document.querySelector('[data-cluster-node-panel=mesh-devices]');return{scope:pane.querySelector('.remote-management__scope')?.textContent,local:Boolean(pane.querySelector('[data-host-disclosure=local]')),remote:Boolean(pane.querySelector('[data-host-disclosure=studio]')),view:pane.querySelector('[data-resource-view]')?.getAttribute('data-remote-mode')}})()`);assert.equal(receipt.singleHost.scope,'1host0 remote','the real Connections scope uses singular Host wording and zero remotes');assert.equal(receipt.singleHost.local,true,'the only local Host remains visible');assert.equal(receipt.singleHost.remote,false,'no remote Host leaks into the local-only scene');assert.equal(receipt.singleHost.view,'list','the local-only scene is the saved Host list');await frame('local-only-connections')
 await evaluate('meshFixture.allHosts()');await paint()
 await evaluate('document.querySelector(".cluster-node-tabs [aria-controls$=-incoming]").click()');await frame('local-incoming')
 receipt.localIncoming=await evaluate('Array.from(document.querySelectorAll("[data-settings-field=incoming]")).filter(element=>!element.closest("[hidden],[inert]")).map(element=>element.closest("[data-cluster-node-panel]")?.getAttribute("data-cluster-node-panel"))')
 assert.deepEqual(receipt.localIncoming,['incoming'],'the local Host owns the only visible Incoming editor')
 await evaluate('document.querySelector(".cluster-node-tabs [aria-controls$=-mesh-devices]").click();document.querySelector("[data-host-disclosure=studio] [data-host-panel=connection]").click()');await frame('remote-connection')
 assert.equal(await evaluate('Boolean(document.querySelector("[data-resource-editor=studio] [data-settings-field=incoming]"))'),false,'a remote Host never inherits the local Incoming editor')
 receipt.connectionOwnership=await evaluate('({local:document.querySelector("[data-resource-editor=local]")?.getAttribute("data-host-view"),remote:document.querySelector("[data-resource-editor=studio]")?.getAttribute("data-host-view")})')
 for (const scenario of ['initial','unavailable','settings-error']) {
  window.setContentSize(1280,980);await window.loadURL(url+'?scenario='+scenario);await openGateway()
  const selector=scenario==='initial'?'[aria-label="Mesh network"]':'.mesh-availability details';for(let i=0;i<200;i++){if(await evaluate('Boolean(document.querySelector('+JSON.stringify(selector)+'))'))break;await delay(30)}
  await frame(scenario+'-dark')
  if(scenario!=='settings-error') {
   await evaluate('meshFixture.theme("light")');await frame(scenario+'-light')
   window.setContentSize(520,900);await frame(scenario+'-narrow-light')
   await evaluate('meshFixture.theme("dark")');await frame(scenario+'-narrow-dark')
  }
 }
 receipt.overflow=await evaluate('Array.from(document.querySelectorAll("[data-mesh-settings] input,[data-mesh-settings] textarea")).map(e=>({label:e.getAttribute("aria-label"),width:e.getBoundingClientRect().width}))')
 receipt.passed=true
}catch(error){receipt.failure={message:error.message,stack:error.stack};process.exitCode=1}finally{await fs.mkdir(output,{recursive:true});await fs.writeFile(path.join(output,'capture.json'),JSON.stringify(receipt,null,2));window?.destroy();app.exit(receipt.passed?0:1)}})
