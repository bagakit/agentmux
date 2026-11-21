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
const document = `<!doctype html><meta charset="utf-8"><title>Original Agent-owned document</title><style>body{margin:0;background:rgb(220,40,60);color:white;font:22px system-ui}#paint{height:260px;padding:28px}input{font:20px system-ui;margin:16px;width:400px}</style><div id="paint">Original page · phase <span id="phase">0</span></div><input id="draft" aria-label="Original unsent input"><script>window.phase=0;window.setPhase=n=>{phase=n;document.querySelector('#phase').textContent=n;document.body.style.background=n%2?'rgb(30,180,90)':'rgb(220,40,60)'};</script>`
let win: BrowserWindow, manager: BrowserViewManager, server: ReturnType<typeof createServer>, journal: BrowserOperationJournal
let holdNextArm = false, releaseArm: (() => void) | null = null
let heldArm: any = null
const until = async (name: string, read: () => Promise<any>, timeout = 7000) => {
  const deadline = Date.now() + timeout; let last
  do { last = await read(); if (last) return last; await pause(60) } while (Date.now() < deadline)
  throw new Error(`Did not observe ${name}; last=${JSON.stringify(last)}`)
}
app.whenReady().then(async () => {
  try {
    server = createServer((_request, response) => { response.setHeader('Content-Type', 'text/html'); response.end(document) })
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
          row.result = result; row.after = nativeState(args[0]?.browserId ?? currentId)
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
      try { await runProtocol(protocol, protocol === 'http' ? `http://127.0.0.1:${port}/source` : pathToFileURL(join(root!, 'source.html')).href) }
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
