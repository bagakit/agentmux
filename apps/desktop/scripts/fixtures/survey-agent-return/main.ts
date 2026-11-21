import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createServer } from 'node:http'
import { app, BrowserWindow, ipcMain, BaseWindow } from 'electron'
import { BrowserViewManager } from '../../../src/main/browser-view-manager'
import { BrowserNativeInputShield } from '../../../src/main/browser-native-input-shield'
import { BrowserRefLedgerStore, BrowserOperationJournal, BrowserOperationFileStore } from '@agentmux/browser/operations'

const [html, root, preload, evidence] = process.argv.slice(2)
for (const [key, suffix] of [['home', 'home'], ['appData', 'app-data'], ['userData', 'user-data'], ['sessionData', 'session-data']] as const) app.setPath(key, join(root!, suffix))
app.on('window-all-closed', () => {})
ipcMain.on('ui:themeBootstrap', event => { event.returnValue = null })
const receipt: any = { passed: false, pid: process.pid, protocols: [], events: [], ipc: [], frames: [],
  scenario: process.argv.includes('--agent-first') ? 'agent-first' : 'human-selected-return',
  boundary: 'Actual source BrowserPresentationStage + useBrowserPresentationCapture, original preload and BrowserViewManager. Narrow presentation IPC delegates original manager with exact sender/frame; not full App navigator/registerIpc or OS/compositor/hardware focus. Actual Browser program, real HTTP/file documents; no Session/Run or user pages.' }
const diagnosePhysical = process.argv.includes('--diagnose-physical')
const inspect = (read: () => unknown): any => { try { return read() } catch (error: any) { return { unavailable: error.message } } }
if (diagnosePhysical) {
  receipt.physical = []; receipt.backgroundCalls = []
  const original = BrowserNativeInputShield.prototype.synchronize
  BrowserNativeInputShield.prototype.synchronize = function () {
    const event: any = { at: Date.now(), type: 'shield.synchronize', before: shieldFacts(this) }; receipt.physical.push(event)
    try { const result = original.call(this); event.after = shieldFacts(this); return result }
    catch (error: any) { event.thrown = { message: error.message, stack: error.stack }; event.after = shieldFacts(this); throw error }
  }
  app.on('web-contents-created', (_event, contents) => {
    const original = contents.setBackgroundThrottling
    contents.setBackgroundThrottling = function (allowed: boolean) {
      const event: any = { at: Date.now(), contents: contents.id, allowed, before: inspect(() => contents.getBackgroundThrottling()) }
      receipt.backgroundCalls.push(event)
      try { const result = original.call(this, allowed); event.after = inspect(() => contents.getBackgroundThrottling()); return result }
      catch (error: any) { event.thrown = error.message; throw error }
    }
  })
}
const pause = (ms: number) => new Promise(r => setTimeout(r, ms))
const document = `<!doctype html><meta charset="utf-8"><title>Original Agent-owned document</title><style>body{margin:0;background:rgb(220,40,60);color:white;font:22px system-ui}#paint{height:260px;padding:28px}input{font:20px system-ui;margin:16px;width:400px}</style><div id="paint">Original page · phase <span id="phase">0</span></div><input id="draft" aria-label="Original unsent input"><script>window.phase=0;window.setPhase=n=>{phase=n;document.querySelector('#phase').textContent=n;document.body.style.background=n%2?'rgb(30,180,90)':'rgb(220,40,60)'};</script>` + (diagnosePhysical ? `<script>window.viewportTrace=[];const trace=name=>viewportTrace.push({name,at:Date.now(),time:performance.now(),innerWidth,innerHeight,devicePixelRatio,hidden:document.hidden});trace('bootstrap');for(const name of ['DOMContentLoaded','load','resize'])addEventListener(name,()=>trace(name));visualViewport?.addEventListener('resize',()=>trace('visualViewport.resize'));</script>` : '')
let win: BrowserWindow, manager: BrowserViewManager, server: ReturnType<typeof createServer>, journal: BrowserOperationJournal
let releaseInitialHttp: (() => void) | null = null
let holdNextArm = false, releaseArm: (() => void) | null = null
let heldArm: any = null
const until = async (name: string, read: () => Promise<any>, timeout = 7000) => {
  const deadline = Date.now() + timeout; let last
  do { last = await read(); if (last) return last; await pause(60) } while (Date.now() < deadline)
  throw new Error(`Did not observe ${name}; last=${JSON.stringify(last)}`)
}
app.whenReady().then(async () => {
  try {
    server = createServer((request, response) => {
      const send = () => { response.setHeader('Content-Type', 'text/html'); response.end(document) }
      if (process.argv.includes('--agent-first') && request.url === '/source') releaseInitialHttp = send
      else send()
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as any).port
    await writeFile(join(root!, 'source.html'), document)
    win = new BrowserWindow({ width: 920, height: 640, show: false, useContentSize: true,
      webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
    win.webContents.on('preload-error', (_event, path, error) => { receipt.preloadError = { path, message: error.message, stack: error.stack }; console.error('preload-error', error) })
    win.webContents.on('console-message', (_event, _level, message) => console.log('renderer:', message))
    journal = new BrowserOperationJournal(new BrowserOperationFileStore(join(root!, 'operations.sqlite')))
    manager = new BrowserViewManager(win, { defaultProfileId: () => 'private-profile', resolvePartition: id => `persist:survey-agent-return-${id}` },
      new BrowserRefLedgerStore(join(root!, 'refs.json')),
      { rememberedSchemes: async () => ({}), rememberScheme: async () => { throw Error('No external app permission in fixture') }, openExternal: () => { throw Error('No external app in fixture') } }, journal)
    if (diagnosePhysical) {
      const original = (manager as any).inputSurfaceFailed
      ;(manager as any).inputSurfaceFailed = function (surface: any) {
        const event: any = { at: Date.now(), type: 'manager.inputSurfaceFailed', browserId: surface.entry.id,
          rawFlagBefore: surface.entry.inputIsolation, before: shieldFacts(surface.shield) }; receipt.physical.push(event)
        try { const result = original.call(this, surface); event.rawFlagAfter = surface.entry.inputIsolation; event.after = shieldFacts(surface.shield); return result }
        catch (error: any) { event.thrown = { message: error.message, stack: error.stack }; throw error }
      }
    }
    const send = win.webContents.send.bind(win.webContents)
    win.webContents.send = (channel, ...args) => { if (channel === 'agentmux:browser-presentation-event') receipt.events.push({ at: Date.now(), ...args[0] }); send(channel, ...args) }
    for (const method of ['registerPresentation', 'updatePresentation', 'removePresentation', 'armPresentationCapture', 'ackPresentationCapture', 'activatePresentation'] as const) {
      ipcMain.handle(`browser:${method}`, async (event, ...args) => {
        assert.equal(event.sender, win.webContents); assert.equal(event.senderFrame, win.webContents.mainFrame)
        const row: any = { at: Date.now(), method, args, exactSender: true, exactFrame: true }; receipt.ipc.push(row)
        try {
          const frame = event.senderFrame!
          const result = method === 'registerPresentation'
            ? await manager.prepareForConsumption(args[0].browserId).then(() => manager.registerPresentation(event.sender, frame, args[0], { processId: frame.processId, frameToken: frame.frameToken }))
            : await (manager[method] as any).call(manager, event.sender, frame, ...args)
          row.completedAt = Date.now(); row.result = result; row.after = nativeState(args[0]?.browserId ?? currentId)
          if (method === 'armPresentationCapture' && holdNextArm) {
            holdNextArm = false
            heldArm = { at: Date.now(), capture: result, originalArmCompleted: true, native: nativeState(currentId) }
            receipt.heldArm = heldArm
            await new Promise<void>(resolve => { releaseArm = resolve })
            heldArm.responseReleasedAt = Date.now()
          }
          return result
        } catch (error: any) { row.error = { code: error.code, message: error.message }; throw error }
      })
    }
    await win.loadFile(html!); win.showInactive()
    await until('real renderer fixture', () => win.webContents.executeJavaScript('Boolean(window.agentReturn)'))
    assert.equal(await win.webContents.executeJavaScript('Boolean(window.agentmux?.browser && window.agentmux?.ui)'), true, 'Original preload is available before the presentation scene')
    const protocols = process.argv.includes('--http-only') ? ['http'] : ['http', 'file']
    for (const protocol of protocols) {
      try { await (process.argv.includes('--agent-first') ? runAgentFirstProtocol : runProtocol)(protocol,
        protocol === 'http' ? `http://127.0.0.1:${port}/source` : pathToFileURL(join(root!, 'source.html')).href) }
      catch (error: any) { receipt.protocols.at(-1).failure = { message: error.message, stack: error.stack } }
    }
    receipt.passed = receipt.protocols.length === protocols.length && receipt.protocols.every((row: any) => row.passed)
  } catch (error: any) { receipt.failure = { message: error.message, stack: error.stack } }
  finally {
    try { manager?.dispose(); server?.close() } catch (error: any) { receipt.cleanupError = error.message }
    receipt.cleanup = { managerDisposed: true, windowsBeforeDestroy: BaseWindow.getAllWindows().map(w => ({ id: w.id, visible: w.isVisible() })) }
    win?.destroy(); receipt.cleanup.windowsAfterDestroy = BaseWindow.getAllWindows().map(w => w.id)
    await writeFile(join(evidence!, 'native.json'), JSON.stringify(receipt, null, 2)); if (!receipt.passed) process.exitCode = 1
    app.quit()
  }
})
let currentId = ''
function nativeState(id: string) {
  const entry = (manager as any).entries.get(id)
  if (!entry) return null
  return { browserId: id, contents: entry.view.webContents.id, url: entry.view.webContents.getURL(), navigationId: entry.navigationId,
    visible: entry.visible, viewVisible: entry.view.getVisible(), viewBounds: entry.view.getBounds(), bounds: entry.bounds,
    inputLeaseId: entry.inputLeaseId, control: manager.target(id)?.control, viewport: entry.viewport,
    zoomFactor: entry.view.webContents.getZoomFactor(),
    shells: BaseWindow.getAllWindows().map(w => ({ id: w.id, visible: w.isVisible(), containsSource: w.contentView.children.includes(entry.view) })),
    physical: {
      rawInputIsolation: entry.inputIsolation, hasInputShield: !!entry.inputShield,
      source: viewFacts(entry.view), shield: entry.inputShield ? shieldFacts(entry.inputShield) : null,
      capture: inspect(() => { const held = (manager as any).presentationCaptures.get(entry.captureId); return held ? {
        captureId: held.id, preparingSource: held.preparingSource, granted: held.granted, revoked: held.revoked, trackIds: held.trackIds,
        preparationWindow: held.preparationWindow ? { id: held.preparationWindow.id, visible: held.preparationWindow.isVisible(),
          containsSource: held.preparationWindow.contentView.children.includes(entry.view) } : null } : null })
    } }
}
function viewFacts(view: any) {
  return inspect(() => {
    const contents = view.webContents
    return { contents: contents.id, destroyed: contents.isDestroyed(), bounds: view.getBounds(), visible: view.getVisible(),
      parents: BaseWindow.getAllWindows().filter(window => window.contentView.children.includes(view)).map(window => ({ id: window.id,
        visible: window.isVisible(), index: window.contentView.children.indexOf(view), children: window.contentView.children.map(child => inspect(() => (child as any).webContents?.id ?? null)) })),
      logicalWindow: inspect(() => manager.windowForView(view).id), isBeingCaptured: inspect(() => contents.isBeingCaptured()),
      backgroundThrottling: inspect(() => contents.getBackgroundThrottling()),
      frame: inspect(() => ({ processId: contents.mainFrame.processId, routingId: contents.mainFrame.routingId, frameToken: contents.mainFrame.frameToken })) }
  })
}
function shieldFacts(shield: any) {
  return inspect(() => {
    const entry = manager ? (manager as any).entriesByContents.get(shield.page.webContents) : null
    return { source: viewFacts(shield.page), shield: viewFacts(shield.view), isolated: inspect(() => shield.isolated),
      host: shield.host?.id ?? null, resolvedHost: inspect(() => shield.window().id), disposed: shield.disposed, closeRequested: shield.closeRequested,
      rawInputIsolation: entry?.inputIsolation ?? null, entryStillOwnsShield: entry?.inputShield === shield,
      currentSurfaceStillOwnsShield: manager ? (manager as any).inputSurfaces.get(shield.page)?.shield === shield : null }
  })
}
async function runAgentFirstProtocol(protocol: string, url: string) {
  const id = currentId = `agent-first-${protocol}`, ipcStart = receipt.ipc.length
  const row: any = { protocol, url, scenario: 'agent-first', passed: false, samples: [], frameChecks: [] }
  receipt.protocols.push(row)
  await manager.create(id, url, 'private-workspace', 'private-profile')
  const entry = (manager as any).entries.get(id), source = entry.view.webContents, originalSession = source.session
  const pageFacts = `({href:location.href,phase:window.phase,innerWidth,innerHeight,devicePixelRatio,
    visualViewport:window.visualViewport?{width:visualViewport.width,height:visualViewport.height,scale:visualViewport.scale}:null,
    draft:{value:document.querySelector('#draft').value,start:document.querySelector('#draft').selectionStart,end:document.querySelector('#draft').selectionEnd}})`
  try {
    row.created = nativeState(id)
    assert.equal(row.created.bounds, null, 'Creation has no earlier native presentation bounds')
    assert.equal(row.created.visible, false); assert.equal(row.created.inputLeaseId, null)
    assert.equal(entry.presentationLeaseIds.size, 0, 'No Viewer precedes the Agent program')
    const program = manager.runScript(id, `return await js(${JSON.stringify(`(()=>{const input=document.querySelector('#draft');input.value=${JSON.stringify(`unsent ${protocol} original`)};input.setSelectionRange(4,9);return ${pageFacts}})()`)})`)
    if (protocol === 'http') {
      await until('original program waiting for its initial HTTP document', async () =>
        releaseInitialHttp && entry.initialDocument && entry.activity.operation?.steps.some((step: any) => step.method === 'js') ? true : null)
      row.initialResponseHeldUntilProgramWaiting = true
      releaseInitialHttp!(); releaseInitialHttp = null
    }
    row.program = await program
    row.before = nativeState(id)
    row.executionBefore = await source.executeJavaScript(pageFacts)
    row.identity = { profileId: entry.storage.profileId, workspaceId: entry.workspaceId }
    assert.equal(row.before.bounds, null, 'The Agent starts without prior setBounds')
    assert.equal(row.before.visible, false); assert.equal(row.before.inputLeaseId, null)
    assert.equal(row.before.control.owner, 'agent'); assert.equal(row.before.control.inputIsolation, 'isolated')
    assert.equal(receipt.ipc.length, ipcStart, 'No presentation IPC or native selection preceded runScript')
    assert.deepEqual(row.program.result, row.executionBefore, 'The original Agent program returns the original execution viewport and draft')
    let state = { id, navigationId: entry.navigationId, control: manager.target(id)?.control, protocol,
      visible: true, passive: false, inputSelected: false, viewerSize: { width: 720, height: 420 },
      passiveLayoutHost: true, passiveSize: { width: 480, height: 240 } }
    const show = () => win.webContents.executeJavaScript(`agentReturn.show(${JSON.stringify(state)})`)
    const observeViewer = async (name: string, presentationId: string, expected: { width: number; height: number }, capture: boolean) => {
      const facts = () => win.webContents.executeJavaScript(`agentReturn.facts(${JSON.stringify(presentationId)})`)
      const geometry = await until(`${name} original Stage geometry ACK`, async () => {
        const renderer = await facts()
        const lease: any = [...(manager as any).presentationLeases.values()].find((value: any) =>
          value.entry === entry && value.occurrence.presentationId === presentationId && value.geometry.visible)
        return renderer.stage?.width === expected.width && renderer.stage?.height === expected.height &&
          lease?.geometry.bounds.width === expected.width && lease.geometry.bounds.height === expected.height
          ? { leaseId: lease.id, occurrence: lease.occurrence, geometry: lease.geometry, renderer } : null
      })
      // Observe the original static phase0 before any source JS or repaint after this Viewer change.
      const firstFrame: any = { ready: false, beforeAnySourceReadOrMutation: true, samples: [] }
      const deadline = Date.now() + 2200
      do {
        const observed = await facts(), video = observed.video, pixel = video?.pixel
        const ready = video?.visible && video.rect.width > 0 && video.rect.height > 0 && video.readyState >= 2 && video.width > 0 &&
          pixel && pixel[0] > 170 && pixel[1] < 100
        firstFrame.samples.push({ at: Date.now(), ready: !!ready, observed })
        if (ready) { firstFrame.ready = true; break }
        await pause(60)
      } while (Date.now() < deadline)
      const sample: any = { name, at: Date.now(), ...geometry, firstFrame, native: nativeState(id) }
      if (capture) {
        sample.paint = await Promise.race([win.webContents.executeJavaScript('agentReturn.nextPaint()'), pause(2200).then(() => ({ twoFramesUnconfirmed: true }))])
        const picture = await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })
        const filename = `${protocol}-agent-first-${name}.png`
        await writeFile(join(evidence!, filename), picture.toPNG())
        const renderer = await facts(), size = picture.getSize(), bounds = win.getContentBounds(), stage = renderer.stage
        const x = Math.round((stage.x + stage.width * .5) * size.width / bounds.width)
        const y = Math.round((stage.y + stage.height * .2) * size.height / bounds.height)
        const bitmap = picture.toBitmap(), offset = (y * size.width + x) * 4
        sample.visibleFrame = { imageSize: size, windowContentBounds: bounds, point: { x, y },
          rgba: [bitmap[offset + 2], bitmap[offset + 1], bitmap[offset], bitmap[offset + 3]], renderer }
        receipt.frames.push({ file: filename, pid: process.pid, document: win.webContents.id, originalGuest: source.id,
          presentationId, method: 'Actual Renderer capturePage after original two rAF and static Receiver oracle; non-OS/non-composited' })
      }
      sample.document = await source.executeJavaScript(pageFacts)
      row.samples.push(sample)
      row.frameChecks.push({ name, matched: firstFrame.ready })
      return sample
    }
    await show()
    await observeViewer('passive', `survey:${id}`, state.viewerSize, true)
    // This is the same explicit layoutHost contract used by ConversationCapsule.
    // It registers only after the ordinary passive arm, so it cannot mask the null-bounds branch.
    state = { ...state, visible: false, passive: true }
    await show()
    const layoutHost = await observeViewer('layout-host', `passive:${id}`, state.passiveSize, false)
    const resizeIpcStart = receipt.ipc.length
    state = { ...state, passiveSize: { width: 360, height: 180 } }
    await show()
    const resized = await observeViewer('layout-host-resized', `passive:${id}`, state.passiveSize, true)
    row.layoutHostResize = { sameLease: layoutHost.leaseId === resized.leaseId,
      updates: receipt.ipc.slice(resizeIpcStart).filter((call: any) => call.method === 'updatePresentation' && call.args[0] === layoutHost.leaseId) }
    state = { ...state, passive: false }
    await show()
    await until('Agent-first viewers release their capture', async () => !entry.captureId)
    row.after = nativeState(id)
    row.afterDocument = await source.executeJavaScript(pageFacts)
    if (diagnosePhysical) row.pageTrace = await source.executeJavaScript('window.viewportTrace')
    row.original = { sameContents: source.id === row.before.contents, sameSession: source.session === originalSession,
      sameProfile: entry.storage.profileId === row.identity.profileId, sameWorkspace: entry.workspaceId === row.identity.workspaceId }
    row.presentationCalls = receipt.ipc.slice(ipcStart)
    row.preparations = row.presentationCalls.filter((call: any) => call.method === 'armPresentationCapture' && call.after?.physical.capture?.preparingSource)
      .map((call: any) => ({ at: call.at, captureId: call.result.captureId, native: call.after }))
    assert.ok(Object.values(row.original).every(value => value === true), 'Passive Viewers retain the original Browser, session and resource identity')
    assert.equal(row.presentationCalls.some((call: any) => call.method === 'activatePresentation'), false, 'Passive Viewers never select native input')
    assert.equal(row.layoutHostResize.sameLease, true, 'Viewer resize updates the same explicit layout host lease')
    assert.ok(row.layoutHostResize.updates.some((call: any) => call.args[1]?.visible && call.args[1].bounds.width === 360 && call.args[1].bounds.height === 180),
      'The actual Stage ResizeObserver updates the original layoutHost through production IPC')
    assert.equal(layoutHost.occurrence.layoutHost, true, 'An explicit layoutHost reaches the original manager')
    assert.notDeepEqual(row.samples[0].geometry.bounds, layoutHost.geometry.bounds)
    assert.notDeepEqual(layoutHost.geometry.bounds, resized.geometry.bounds)
    const size = (bounds: any) => ({ width: bounds.width, height: bounds.height })
    // Responsive capture can change the page's observed DPR with its actual track density.
    // Keep that raw observation; it is separate from layout, viewport policy and draft preservation.
    const layout = ({ devicePixelRatio: _density, ...facts }: any) => facts
    row.densityObservations = { before: row.executionBefore.devicePixelRatio, after: row.afterDocument.devicePixelRatio,
      viewers: row.samples.map((sample: any) => ({ name: sample.name, page: sample.document.devicePixelRatio,
        tracks: sample.firstFrame.samples.at(-1)?.observed.video?.tracks })) }
    const originalShield = row.before.physical.shield.shield.contents
    assert.ok(row.preparations.length > 0, 'The original Agent-owned capture preparation is observed')
    for (const prepared of row.preparations) {
      const physical = prepared.native.physical, shield = physical.shield, parent = physical.source.parents[0]
      assert.equal(physical.rawInputIsolation, 'isolated'); assert.equal(shield.isolated, true)
      assert.equal(prepared.native.control.inputIsolation, 'isolated'); assert.equal(shield.shield.contents, originalShield)
      assert.equal(physical.source.parents.length, 1); assert.equal(shield.shield.parents.length, 1)
      assert.equal(parent.id, physical.capture.preparationWindow.id); assert.equal(shield.shield.parents[0].id, parent.id)
      assert.equal(shield.shield.parents[0].index, parent.index + 1)
      assert.deepEqual(size(prepared.native.viewBounds), size(row.before.viewBounds), 'Capture uses the original Agent native size, not the first Viewer')
    }
    for (const sample of [...row.samples, { name: 'viewers-hidden', native: row.after, document: row.afterDocument }]) {
      assert.deepEqual(size(sample.native.viewBounds), size(row.before.viewBounds), `${sample.name}: original native execution dimensions`)
      assert.deepEqual(layout(sample.document), layout(row.executionBefore), `${sample.name}: original CSS viewport, draft and caret`)
      assert.deepEqual(sample.native.control, row.before.control, `${sample.name}: original Agent control and isolation`)
      assert.equal(sample.native.navigationId, row.before.navigationId); assert.deepEqual(sample.native.viewport, row.before.viewport)
      assert.equal(sample.native.zoomFactor, row.before.zoomFactor); assert.equal(sample.native.inputLeaseId, null)
      assert.equal(sample.native.visible, false, 'A passive Viewer does not become the native input presentation')
      assert.equal(sample.native.physical.shield.shield.contents, originalShield); assert.equal(sample.native.physical.shield.isolated, true)
      assert.equal(sample.native.physical.rawInputIsolation, 'isolated')
      assert.equal(sample.native.physical.source.backgroundThrottling, row.before.physical.source.backgroundThrottling, 'Viewer size does not change page policy')
      if (sample.firstFrame) assert.equal(sample.firstFrame.ready, true, `${sample.name}: original static Receiver pixels before source reads`)
      if (sample.visibleFrame) assert.ok(sample.visibleFrame.rgba[0] > 170 && sample.visibleFrame.rgba[1] < 100,
        `${sample.name}: the actual Renderer PNG contains the original red document`)
    }
    row.passed = true
  } finally {
    await win.webContents.executeJavaScript('agentReturn.show(null)'); await pause(200)
    await manager.close(id)
  }
}
async function runProtocol(protocol: string, url: string) {
  const id = currentId = `original-${protocol}`, row: any = { protocol, url, passed: false, phases: [], frameChecks: [] }
  receipt.protocols.push(row)
  await manager.create(id, url, 'private-workspace', 'private-profile')
  const entry = (manager as any).entries.get(id), source = entry.view.webContents, originalSession = source.session
  await until('original document loaded', async () => source.getURL() === url && !source.isLoading())
  await source.executeJavaScript(`document.querySelector('#draft').value='unsent ${protocol} original';document.querySelector('#draft').setSelectionRange(4,9)`)
  let state = { id, navigationId: entry.navigationId, control: manager.target(id)?.control, protocol, visible: true, passive: false }
  const show = (visible: boolean) => win.webContents.executeJavaScript(`agentReturn.show(${JSON.stringify({ ...state, visible })})`)
  const facts = () => win.webContents.executeJavaScript('agentReturn.facts()')
  await show(true)
  await until('original native-selected human presentation', async () => {
    const current = nativeState(id); return current?.visible && current.inputLeaseId ? current : null
  })
  row.human = { native: nativeState(id), renderer: await facts() }
  // An actual original Browser program establishes Agent control; no control state is injected.
  row.program = await manager.runScript(id, `return await js("({href:location.href,phase:window.phase})")`)
  assert.equal(manager.target(id)?.control?.owner, 'agent')
  const before = nativeState(id); row.before = before
  state = { ...state, control: manager.target(id)?.control }
  await show(true); await pause(1200)
  row.phases.push({ name: 'initial-survey', native: nativeState(id), renderer: await facts() })
  row.phases.at(-1).document = await source.executeJavaScript('({hidden:document.hidden,visibilityState:document.visibilityState,innerWidth,innerHeight,focused:document.hasFocus()})')
  row.executionViewportBefore = { width: row.phases.at(-1).document.innerWidth, height: row.phases.at(-1).document.innerHeight }
  await show(false)
  await until('last visible presentation retired', async () => !(manager as any).entries.get(id).captureId)
  row.phases.push({ name: 'focus-hidden', native: nativeState(id), renderer: await facts() })
  row.phases.at(-1).document = await source.executeJavaScript('({hidden:document.hidden,visibilityState:document.visibilityState,innerWidth,innerHeight,focused:document.hasFocus()})')
  if (process.argv.includes('--arm-response-race')) holdNextArm = true
  await show(true)
  if (process.argv.includes('--arm-response-race')) {
    await until('original Main arm executed before its IPC response', async () => heldArm && releaseArm)
    row.armRace = { held: heldArm, eventsBeforeHide: receipt.events.length }
    await show(false)
    await until('Main revoked this exact armed capture while its response was held', async () => receipt.events.find((event: any) =>
      event.type === 'capture-revoked' && event.captureId === heldArm.capture.captureId && event.reason === 'no-visible-presentations'))
    row.armRace.revoked = receipt.events.find((event: any) => event.type === 'capture-revoked' && event.captureId === heldArm.capture.captureId)
    // Return is an original Stage prop change, not a source action or fake lease.
    await show(true)
    row.armRace.returnedBeforeResponse = { at: Date.now(), renderer: await facts(), native: nativeState(id) }
    releaseArm!(); releaseArm = null
  }
  await pause(700)
  // Read only the receiving video, before any source JS/paint/capture after return.
  // Dynamic phase changes below cannot stand in for the first static page frame.
  row.staticReturn = { beforeAnySourceMutation: true, samples: [] }
  const staticDeadline = Date.now() + 2200
  do {
    const observed = await facts(), pixel = observed.video?.pixel
    const matched = !!pixel && pixel[0] > 170 && pixel[1] < 100
    row.staticReturn.samples.push({ at: Date.now(), matched, observed })
    if (matched) { row.staticReturn.matched = true; break }
    await pause(90)
  } while (Date.now() < staticDeadline)
  if (!row.staticReturn.matched) {
    const file = `${protocol}-static-return-unconfirmed.png`
    await writeFile(join(evidence!, file), (await win.webContents.capturePage()).toPNG())
    receipt.frames.push({ file, pid: process.pid, document: win.webContents.id, originalGuest: source.id,
      method: 'Renderer receiver capture only, after static video oracle already failed; no source screenshot or DOM mutation' })
  }
  for (const phase of [1, 2, 3]) {
    await source.executeJavaScript(`setPhase(${phase})`)
    const deadline = Date.now() + 2200; let matched = false, observed
    do {
      observed = await facts(); const pixel = observed.video?.pixel
      matched = !!pixel && (phase % 2 ? pixel[1] > 130 && pixel[0] < 100 : pixel[0] > 170 && pixel[1] < 100)
      if (matched) break
      await pause(90)
    } while (Date.now() < deadline)
    row.frameChecks.push({ phase, matched, observed, source: await source.executeJavaScript('({phase:window.phase,color:getComputedStyle(document.body).backgroundColor,hidden:document.hidden,visibilityState:document.visibilityState,innerWidth,innerHeight})'), native: nativeState(id) })
  }
  // A second real Stage shares the original media owner; hiding the selected
  // lease must keep the passive reader's already acquired stream useful.
  state = { ...state, passive: true }
  await show(true); await pause(250)
  const captureBeforePassive = entry.captureId
  await show(false); await pause(250)
  row.passive = { captureBefore: captureBeforePassive, captureAfter: entry.captureId, native: nativeState(id), checks: [] }
  for (const phase of [4, 5]) {
    await source.executeJavaScript(`setPhase(${phase})`)
    let observed: any, matched = false
    const deadline = Date.now() + 2200
    do { observed = await facts(); const pixel = observed.video?.pixel
      matched = !!pixel && (phase % 2 ? pixel[1] > 130 && pixel[0] < 100 : pixel[0] > 170 && pixel[1] < 100)
      if (matched) break; await pause(90)
    } while (Date.now() < deadline)
    row.passive.checks.push({ phase, matched, observed, source: await source.executeJavaScript('({phase:window.phase,hidden:document.hidden,visibilityState:document.visibilityState,innerWidth,innerHeight})') })
  }
  // One actual React commit removes the last visible passive Stage while
  // revealing the retained primary Stage. Main may receive remove before the
  // primary's update; the late revocation must not leave this reader blank.
  row.finalHandoff = { at: Date.now(), from: 'passive', to: 'retained-primary', oneReactCommit: true }
  state = { ...state, passive: false }; await show(true)
  row.finalReceiver = { ready: false, beforeAnySourceReadOrMutation: true, samples: [] }
  const receiverDeadline = Date.now() + 2200
  do {
    const observed = await facts(), video = observed.video, pixel = video?.pixel
    const ready = video?.visible && video.rect.width > 0 && video.rect.height > 0 && video.readyState >= 2 && video.width > 0 &&
      pixel && pixel[1] > 130 && pixel[0] < 120 && pixel[2] < 150
    row.finalReceiver.samples.push({ at: Date.now(), ready: !!ready, observed })
    if (ready) { row.finalReceiver.ready = true; break }
    await pause(60)
  } while (Date.now() < receiverDeadline)
  row.receiverBeforePaint = await facts()
  row.receiverPaint = await Promise.race([win.webContents.executeJavaScript('agentReturn.nextPaint()'), pause(2200).then(() => ({ twoFramesUnconfirmed: true }))])
  row.receiverAfterPaint = await facts()
  const filename = `${protocol}-returned.png`
  const picture = await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })
  await writeFile(join(evidence!, filename), picture.toPNG())
  row.receiverAfterCapture = await facts()
  const size = picture.getSize(), bounds = win.getContentBounds(), stage = row.receiverAfterCapture.stage
  const x = Math.round((stage.x + stage.width * .5) * size.width / bounds.width)
  const y = Math.round((stage.y + stage.height * .2) * size.height / bounds.height)
  const bitmap = picture.toBitmap(), offset = (y * size.width + x) * 4
  row.visibleFrame = { imageSize: size, windowContentBounds: bounds, point: { x, y },
    rgba: [bitmap[offset + 2], bitmap[offset + 1], bitmap[offset], bitmap[offset + 3]] }
  receipt.frames.push({ file: filename, pid: process.pid, document: win.webContents.id, originalGuest: source.id,
    method: 'Actual Renderer capturePage after original two rAF; visible Receiver pixels checked separately, non-OS/non-composited' })
  row.after = nativeState(id)
  row.original = { sameContents: source.id === row.before.contents, sameSession: source.session === originalSession,
    draft: await source.executeJavaScript(`({value:document.querySelector('#draft').value,start:document.querySelector('#draft').selectionStart,end:document.querySelector('#draft').selectionEnd})`) }
  assert.equal(row.finalReceiver.ready, true, 'The final Receiver must show its original static phase5 before any source read or mutation')
  assert.equal(row.original.sameContents, true); assert.equal(row.original.sameSession, true)
  assert.equal(row.original.draft.value, `unsent ${protocol} original`)
  assert.equal(row.after.navigationId, before!.navigationId); assert.deepEqual(row.after.control, before!.control)
  const originalShield = before!.physical.shield?.shield.contents
  const preparations = receipt.ipc.filter((call: any) => call.method === 'armPresentationCapture' && call.after?.browserId === id &&
    call.after.control?.owner === 'agent' && call.after.physical.capture?.preparingSource)
  row.preparations = preparations.map((call: any) => ({ at: call.at, captureId: call.result.captureId, physical: call.after.physical, control: call.after.control }))
  assert.ok(originalShield && preparations.length > 0, 'An original shield and real Agent-owned preparation are observed')
  for (const prepared of row.preparations) {
    const physical = prepared.physical, sourceParent = physical.source.parents, shield = physical.shield
    assert.equal(physical.rawInputIsolation, 'isolated', 'Preparation does not replace isolation with unknown')
    assert.equal(prepared.control.inputIsolation, 'isolated', 'The original preparation projects confirmed isolation')
    assert.equal(shield?.shield.contents, originalShield, 'Capture keeps the same original shield')
    assert.equal(shield?.isolated, true, 'The original shield remains actually isolated during preparation')
    assert.equal(sourceParent.length, 1); assert.equal(shield.shield.parents.length, 1)
    assert.equal(sourceParent[0].id, physical.capture.preparationWindow.id)
    assert.equal(shield.shield.parents[0].id, sourceParent[0].id)
    assert.equal(shield.shield.parents[0].index, sourceParent[0].index + 1, 'Original page and shield remain adjacent in their actual capture host')
  }
  assert.equal(row.after.physical.shield?.shield.contents, originalShield, 'Return retains the same original input shield')
  assert.equal(row.after.physical.shield?.isolated, true, 'Return confirms original native isolation without a second handoff')
  assert.deepEqual(row.after.viewport, before!.viewport); assert.equal(row.after.zoomFactor, before!.zoomFactor)
  assert.ok(row.frameChecks.every((check: any) => check.source.innerWidth === row.executionViewportBefore.width && check.source.innerHeight === row.executionViewportBefore.height), 'The Agent execution CSS viewport remains the original size')
  assert.ok(row.frameChecks.every((check: any) => check.matched), 'Each returned preview must deliver distinct fresh original page pixels')
  assert.equal(row.staticReturn.matched, true, 'The static original page appears before any source repaint is triggered')
  assert.equal(row.passive.captureAfter, row.passive.captureBefore, 'An original passive reader retains the same capture')
  assert.ok(row.passive.checks.every((check: any) => check.matched), 'A remaining passive Stage keeps receiving original new pixels')
  assert.ok(row.receiverAfterCapture.video?.visible && row.receiverAfterCapture.video.rect.width > 0 && row.receiverAfterCapture.video.pixel,
    'The final revealed Receiver must actually contain a visible video after the passive reader leaves')
  assert.ok(row.visibleFrame.rgba[1] > 130 && row.visibleFrame.rgba[0] < 120 && row.visibleFrame.rgba[2] < 150,
    'The actual Renderer screenshot must contain the original green phase5 page in its visible Stage')
  row.passed = true
  await win.webContents.executeJavaScript('agentReturn.show(null)'); await pause(200); await manager.close(id)
}
