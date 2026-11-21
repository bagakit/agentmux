import { fixturePath as _hygiene_fixturePath } from "./lib/fixture-values.mjs"
import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { captureOsWindow } from './browser-window-visual-capture.mjs'
import { installNativeBoundsObserver } from './browser-native-bounds-observer.mjs'
import { createNativeRestartLifecycleObserver } from './browser-native-restart-lifecycle-observer.mjs'
import { observeOriginalStageDelivery } from './browser-stage-delivery-observer.mjs'
import { validateNativeReceipt } from './lib/browser-capability-proof-join.mjs'

// Actual product Main/Renderer/Browser owners, ordinary quit and the same private userData.
// No saved Workbench seeding, Store setter, bridge replacement or manual storage flush.
const repositoryRoot = resolve(import.meta.dirname, '../../..')
const desktopRoot = join(repositoryRoot, 'apps/desktop')
const privateCase = process.argv.includes('--case-private')
const collaborationCase = process.argv.includes('--case-collaboration')
const collaborationReceipt = process.env.AGENTMUX_BROWSER_COLLABORATION_RECEIPT
const collaborationPayload = process.env.AGENTMUX_BROWSER_COLLABORATION_PAYLOAD
assert.ok(!collaborationCase || (collaborationReceipt && collaborationPayload),
  'Pass the collaboration runner’s exact receipt and payload paths.')
const zoomCase = process.argv.includes('--case-zoom')
const taskDataCase = process.argv.includes('--case-task-data-outcomes')
const dailyCase = process.argv.includes('--case-daily-workface')
const bootstrapCase = collaborationCase || zoomCase || taskDataCase || dailyCase
const ordinaryCase = privateCase || bootstrapCase
const privateApp = process.env.AGENTMUX_BROWSER_PRIVATE_APP ? resolve(process.env.AGENTMUX_BROWSER_PRIVATE_APP) : null
assert.ok(!privateApp || privateCase, 'The optional qualification App belongs only to the private Browser case')
const qualificationRoot = privateApp ? resolve(privateApp, '../../../../..') : repositoryRoot
if (privateApp) assert.equal(privateApp, join(qualificationRoot, 'apps/desktop/release/mac/AgentMux.app'), 'Consume the exact qualification release without copying or installing it')
const packageRoot = privateApp ? join(privateApp, 'Contents/Resources/app') : collaborationCase ? collaborationPayload : null
const runtimeApplicationRoot = packageRoot ?? desktopRoot
const coreRoot = packageRoot ? join(packageRoot, 'node_modules/@agentmux/core') : join(repositoryRoot, 'packages/core')
const mainPath = packageRoot ? join(packageRoot, 'out/main/index.js') : join(desktopRoot, 'out/main/index.js')
const appExecutable = privateApp ? join(privateApp, 'Contents/MacOS/AgentMux') : null
const require = createRequire(join(desktopRoot, 'package.json'))
const { listProbeProcesses, signalOwnedProbeProcess } = await import(pathToFileURL(join(desktopRoot, 'scripts/probe-process.mjs')))
const { macosHostServiceAddress, macosHostServiceRegistration } = await import(pathToFileURL(join(repositoryRoot, 'apps/host/dist/macos-service.js')).href)
const { connectAgentMuxRpc } = await import(pathToFileURL(join(coreRoot, 'dist/index.js')))
const exec = promisify(execFile)
const digest = value => createHash('sha256').update(value).digest('hex')
const delay = ms => new Promise(done => setTimeout(done, ms))
const root = await mkdtemp(_hygiene_fixturePath("tmp/amx-browser-recovery-"))
const userData = join(root, 'user-data'), privateHome = join(root, 'home'), runtimeDirectory = join(root, 'runtime')
const privateService = macosHostServiceAddress(join(runtimeDirectory, 'control.sock'))
const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: join(runtimeDirectory, 'control.sock') } })
const workspacePath = join(root, 'workspace'), codexHome = join(privateHome, 'codex')
const workspaceId = 'private-browser-recovery', workspaceName = 'Private Browser recovery'
const children = new Set(), connections = new Set()
const launchedProbes = new Set()
const privateCrash = process.argv.includes('--private-crash')
const privateVisual = process.argv.includes('--private-visual')
assert.ok(!privateCrash || privateCase); assert.ok(!privateVisual || privateCase)
// Original human approval does not consume later observation budgets; each Daily wait stays finite.
const deadline = dailyCase ? Infinity : Date.now() + (collaborationCase || taskDataCase ? 360_000 : privateCase ? 180_000 : 120_000)
const receipt = { schema: 'agentmux.browser-recovery-restart.v1', completeGate: false, cleanup: {} }
const downloadCase = process.argv.includes('--case-download')
const uploadCase = process.argv.includes('--case-upload')
const demonstrationCase = process.argv.includes('--case-demonstration')
const overlayCase = process.argv.includes('--case-overlay')
const taskAssetsCase = process.argv.includes('--case-task-assets')
const taskDownloadCase = process.argv.includes('--case-task-outcome-download')
const framesCase = process.argv.includes('--case-frames')
const localRecoveryKind = process.argv.includes('--case-local-recovery-locator') ? 'locator' : process.argv.includes('--case-local-recovery-navigation') ? 'navigation' : null
assert.ok(!(process.argv.includes('--case-local-recovery-locator') && process.argv.includes('--case-local-recovery-navigation')), 'Each real failure needs its own ordinary two-process receipt')
const localRecoveryCase = localRecoveryKind !== null
const browserToolsCase = process.argv.includes('--case-browser-tools')
const structuredCase = process.argv.includes('--case-structured-output')
const outcomeCase = process.argv.includes('--case-outcome')
const continuityCase = process.argv.includes('--case-continuity')
const observeOverlayMenuReadiness = process.env.AGENTMUX_OBSERVE_OVERLAY_MENU_READINESS === '1'
assert.ok(!observeOverlayMenuReadiness || overlayCase, 'Menu readiness observation belongs to the private overlay recovery case')
if(observeOverlayMenuReadiness)receipt.diagnosticMode='explicit-overlay-menu-readiness-observation'
const observeRestartLifecycle = process.env.AGENTMUX_OBSERVE_RESTART_LIFECYCLE === '1'
assert.ok(!observeRestartLifecycle || overlayCase, 'Restart lifecycle observation belongs to the private overlay recovery case')
const observeStageDelivery = process.argv.includes('--observe-stage-delivery')
const observeNativeBounds = observeStageDelivery || process.argv.includes('--observe-native-bounds')
assert.ok(!observeStageDelivery || structuredCase, 'Stage delivery observation belongs to one private structured-output diagnostic')
assert.ok(!observeNativeBounds || structuredCase, 'Main bounds observation belongs to one private structured-output diagnostic')
if(observeRestartLifecycle)receipt.diagnosticMode='passive-original-second-process-lifecycle'
if(observeStageDelivery)receipt.diagnosticMode='original-stage-conditional-breakpoints'
if(overlayCase && process.env.AGENTMUX_OVERLAY_OBSERVE_ORIGINAL_PAINT === '1')receipt.diagnosticMode='original-overlay-paint-conditional-breakpoints'
assert.ok([downloadCase,uploadCase,demonstrationCase,overlayCase,taskAssetsCase,taskDownloadCase,framesCase,localRecoveryCase,browserToolsCase,structuredCase,outcomeCase,continuityCase,zoomCase,privateCase,collaborationCase,taskDataCase,dailyCase].filter(Boolean).length<=1,'A product scenario has one owning outcome')
const downloadPayload = Buffer.from([0,255,128,13,10,1,2,0,254])
const downloadRequests = []
if(downloadCase)receipt.case='download'
if(uploadCase)receipt.case='upload'
if(demonstrationCase)receipt.case='demonstration'
if(overlayCase)receipt.case='overlay'
if(taskAssetsCase)receipt.case='task-assets'
if(taskDataCase){receipt.case='task-data-outcomes';receipt.taskDataProbeId=process.env.AGENTMUX_TASK_DATA_PROBE_ID??randomUUID()}
if(dailyCase){receipt.case='daily-workface';receipt.dailyProbeId=process.env.AGENTMUX_DAILY_PROBE_ID??randomUUID()}
if(taskDownloadCase)receipt.case='task-outcome-download'
if(framesCase)receipt.case='frames'
if(localRecoveryCase){receipt.case='local-recovery';receipt.localRecoveryKind=localRecoveryKind}
if(browserToolsCase)receipt.case='browser-tools'
if(structuredCase)receipt.case='structured-output'
if(outcomeCase)receipt.case='outcome'
if(continuityCase)receipt.case='continuity'
if(zoomCase)receipt.case='zoom'
if(privateCase){receipt.case='private';receipt.privateExitKind=privateCrash?'crash':'ordinary'}
if(collaborationCase)receipt.case='collaboration'
await mkdir(join(repositoryRoot,'.tmp'),{recursive:true})
const captureDirectory = await mkdtemp(join(repositoryRoot,'.tmp/browser-operation-visual-'))
receipt.visual = { captureDirectory, captureOnly: true, aestheticReview: 'not-performed', frames: [],
  compositorBoundary: 'The original Renderer webContents and native Browser WebContentsView are captured separately without compositing. These images are not an OS whole-window capture. Actual DOM and native bounds prove their shared geometry.' }
const fixtureEnvironment = { HOME: privateHome, AGENTMUX_DESKTOP_USER_DATA: userData, AGENTMUX_RUNTIME_DIRECTORY: runtimeDirectory, AGENTMUX_STATE_DIRECTORY: join(runtimeDirectory, 'state'),
  AGENTMUX_MESSAGE_QUEUE_PATH: join(userData, 'private-messages.ndjson'), CODEX_HOME: codexHome }
let phase = 'prepare', failure, first, second, server, dailyExtensionFixture, dailySupport, ownedResourcePending
const sampleOwnedResources = stage => {
  if(!dailySupport)return Promise.resolve()
  if(ownedResourcePending)return ownedResourcePending
  ownedResourcePending=(async()=>{
    let pids=[]
    try{pids=await listProbeProcesses(0,root)}catch(error){receipt.ownedResourcePidObservationError={code:error.code??null,message:error.message}}
    await dailySupport.recordDailyOwnedResources(receipt,{stage,root,captureDirectory,pids:[process.pid,...pids,...[...children].map(child=>child.pid)]})
  })().catch(error=>{
    const observation={stage,at:new Date().toISOString(),state:'unconfirmed',code:error.code??null,message:error.message}
    ;(receipt.ownedResourceObservationErrors??=[]).push(observation)
    try{process.stdout.write(JSON.stringify({ownedResourceObservation:observation})+'\n')}catch{}
  }).finally(()=>{ownedResourcePending=null})
  return ownedResourcePending
}
async function waitFor(label, read, budget = 20_000) {
  const end = Math.min(deadline, Date.now() + budget)
  while (Date.now() < end) { const result = await read(); if (result) return result; await delay(60) }
  throw new Error(`Browser recovery timed out: ${label}`)
}
async function connectCdp(url, role, observeDiagnosticEvent) {
  const socket = new WebSocket(url), pending = new Map(), pauses = []
  const error = (message, method, requestId) => Object.assign(new Error(message), {
    privateCdp: { role, method, ...(requestId === undefined ? {} : { requestId }) }
  })
  const cdp = { pauses, close: () => socket.close() }
  connections.add(cdp)
  let serial = 0
  await new Promise((done, fail) => {
    const timer = setTimeout(() => fail(error('Private CDP handshake timed out', 'handshake')), 12_000)
    socket.addEventListener('open', () => { clearTimeout(timer); done() }, { once: true })
    socket.addEventListener('error', error => { clearTimeout(timer); fail(error) }, { once: true })
  })
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data)
    if (message.method === 'Debugger.paused') pauses.push(message.params)
    if (message.method) observeDiagnosticEvent?.(message)
    const request = pending.get(message.id)
    if (!request) return
    pending.delete(message.id); clearTimeout(request.timer)
    message.error ? request.fail(error(message.error.message, request.method, message.id)) : request.done(message.result)
  })
  socket.addEventListener('close', () => { for (const [id, request] of pending) { clearTimeout(request.timer); request.fail(error('Private CDP closed', request.method, id)) }; pending.clear() })
  const call = (method, params = {}) => new Promise((done, fail) => {
    const id = ++serial, timer = setTimeout(() => { pending.delete(id); fail(error(`CDP timed out: ${method}`, method, id)) }, 12_000)
    pending.set(id, { done, fail, timer, method }); socket.send(JSON.stringify({ id, method, params }))
  })
  Object.assign(cdp, { call, async evaluate(expression, awaitPromise = true) {
    const result = await call('Runtime.evaluate', { expression, awaitPromise, returnByValue: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
    return result.result.value
  } })
  return cdp
}
// Only this invocation's unique root can authorize a signal. Recheck each positive
// PID immediately before signalling; no process-group or invented sentinel signal.
async function cleanupOwnedProbes(temporaryRoot) {
  const errors=[]
  for(const name of ['SIGTERM','SIGKILL']){
    try{
      for(const pid of await listProbeProcesses(0,temporaryRoot)){try{await signalOwnedProbeProcess(pid,temporaryRoot,name)}catch(error){errors.push(error.message)}}
      const cleanupDeadline=Date.now()+2_000
      while(Date.now()<cleanupDeadline){if(!(await listProbeProcesses(0,temporaryRoot)).length)break;await delay(60)}
    }catch(error){errors.push(error.message)}
  }
  let remaining
  try{remaining=await listProbeProcesses(0,temporaryRoot);assert.deepEqual(remaining,[])}catch(error){errors.push(error.message)}
  return {remaining:remaining??null,errors}
}
async function identity() {
  const rendererFiles = (await readdir(join(packageRoot ?? desktopRoot, 'out/renderer/assets'))).filter(name => /\.(js|css)$/.test(name))
  assert.ok(rendererFiles.length > 0)
  const files = ['apps/desktop/out/main/index.js', 'apps/desktop/out/preload/index.cjs', 'apps/desktop/out/renderer/index.html',
    ...rendererFiles.map(name => `apps/desktop/out/renderer/assets/${name}`),
    'packages/core/dist/index.js', 'packages/core/dist/public-rpc-client.js',
    'packages/core/dist/public-rpc-wire.js', 'packages/core/dist/rpc-business-codec.js', 'packages/core/dist/public-rpc-frame.js',
    'apps/desktop/src/main/browser-view-manager.ts', 'apps/desktop/src/main/ipc.ts', 'apps/desktop/src/main/index.ts',
    'packages/browser/src/browser-operation-journal.ts', 'packages/browser/src/browser-step-evidence.ts',
    'apps/desktop/src/main/browser-local-recovery.ts',
    'apps/desktop/src/preload/index.ts', 'apps/desktop/src/shared/contracts.ts', 'apps/desktop/src/renderer/src/store.ts',
    'apps/desktop/src/renderer/src/components/BrowserPane.tsx', 'apps/desktop/src/renderer/src/lib/browser-state.ts',
    'apps/desktop/src/renderer/src/hooks/useBrowserAnnotationMarkers.ts',
    'apps/desktop/src/renderer/src/components/WindowOverlayHost.tsx',
    'apps/desktop/src/renderer/src/lib/browser-stage-geometry.ts', 'apps/desktop/package.json', 'packages/core/package.json', 'pnpm-lock.yaml',
    'apps/desktop/src/renderer/src/components/BrowserOperationSurface.tsx', 'apps/desktop/src/renderer/src/styles/browser-operation-surface.css',
    'apps/desktop/src/renderer/src/components/BrowserStepEvidence.tsx', 'apps/desktop/src/renderer/src/styles/browser-step-evidence.css',
    'apps/desktop/src/renderer/src/styles/browser.css', 'apps/desktop/src/renderer/src/styles/index.css',
    'apps/desktop/src/renderer/src/lib/workbench-persistence.ts', 'apps/desktop/scripts/probe-process.mjs',
    'apps/desktop/scripts/verify-browser-recovery-restart.mjs',
    ...(privateCase ? ['apps/desktop/out/renderer/release.json','apps/desktop/src/main/renderer-updates.ts','apps/desktop/src/main/client-observation.ts',
      'apps/desktop/src/renderer/src/lib/desktop-spatial-state.ts','packages/core/src/spatial-state.ts','packages/core/dist/spatial-state.js','apps/desktop/scripts/browser-private-probe-scenario.mjs','apps/desktop/scripts/verify-browser-private.mjs',
      'apps/desktop/src/renderer/src/components/GlobalSurveySurface.tsx','apps/desktop/src/renderer/src/components/BrowserProfilesPanel.tsx',
      'apps/desktop/src/renderer/src/lib/survey-browser-creation.ts','apps/desktop/src/main/browser-input-history.ts',
      'apps/desktop/src/shared/browser-input-history.ts','packages/core/src/browser-targets.ts','packages/core/src/control-codec.ts',
      'packages/core/src/control-browser-targets.ts','packages/core/src/agentmux-cli-commands.ts','packages/core/src/agentmux-cli-browser-guide.ts',
      'packages/core/dist/agentmux.js','packages/core/dist/control-codec.js','packages/core/dist/control-browser-targets.js',
      'packages/core/dist/browser-targets.js','packages/core/dist/agentmux-cli-commands.js','packages/core/dist/agentmux-cli-browser-guide.js'] : []),
    'apps/desktop/scripts/lib/browser-capability-proof-join.mjs',
    'apps/desktop/scripts/browser-window-visual-capture.mjs',
    ...(observeNativeBounds ? ['apps/desktop/scripts/browser-native-bounds-observer.mjs'] : []),
    ...(observeRestartLifecycle ? ['apps/desktop/scripts/browser-native-restart-lifecycle-observer.mjs'] : []),
    ...(observeStageDelivery ? ['apps/desktop/scripts/browser-stage-delivery-observer.mjs'] : []),
    ...(demonstrationCase || taskAssetsCase || taskDownloadCase || localRecoveryCase || taskDataCase || dailyCase ? ['apps/desktop/src/main/browser-demonstration-recorder.ts','apps/desktop/src/main/browser-demonstration-capture.ts',
      'apps/desktop/src/main/browser-semantic-target.ts','apps/desktop/src/shared/browser-demonstration.ts','apps/desktop/src/main/browser-cdp-session.ts',
      'apps/desktop/src/renderer/src/components/BrowserDemonstrationSurface.tsx','apps/desktop/scripts/browser-demonstration-probe-scenario.mjs',
      'apps/desktop/scripts/browser-demonstration-probe-diagnostics.mjs',
      'apps/desktop/scripts/verify-browser-demonstration.mjs'] : []),
    ...(taskAssetsCase || taskDownloadCase || localRecoveryCase || taskDataCase || dailyCase ? ['apps/desktop/src/main/browser-task-assets.ts','apps/desktop/src/main/browser-replay-compiler.ts',
      'apps/desktop/src/shared/browser-task-assets.ts','apps/desktop/src/renderer/src/components/BrowserTaskAssetEditor.tsx',
      'apps/desktop/src/renderer/src/styles/browser-task-assets.css','apps/desktop/scripts/browser-task-assets-probe-scenario.mjs',
      'apps/desktop/scripts/verify-browser-task-assets.mjs','apps/desktop/src/main/browser-outcome-criteria.ts',
      'packages/browser/src/model/browser-outcome-criteria.ts','apps/desktop/src/main/browser-completion-control.ts',
      'packages/browser/src/browser-page-dispatch.ts','apps/desktop/src/main/browser-downloads.ts',
      'packages/browser/src/model/browser-download.ts','apps/desktop/src/main/workspace-files.ts'] : []),
    ...(taskDownloadCase ? ['apps/desktop/scripts/browser-task-download-outcome-probe-scenario.mjs'] : []),
    ...(taskDataCase || dailyCase ? ['apps/desktop/scripts/browser-task-data-outcomes-probe-scenario.mjs','apps/desktop/scripts/verify-browser-task-data-outcomes.mjs',
      'apps/desktop/src/shared/browser-task-completion.ts','packages/browser/src/browser-operation-result.ts',
      'apps/desktop/src/shared/browser-task-reliability.ts','apps/desktop/src/renderer/src/components/BrowserTaskExtractEditor.tsx',
      'apps/desktop/src/renderer/src/components/BrowserTaskStepFailure.tsx','packages/core/src/browser-task-control.ts',
      'packages/core/src/browser-result-read.ts','packages/core/src/agentmux-cli-commands.ts',
      'packages/core/src/control-codec.ts','packages/core/src/rpc-business-codec.ts',
      'apps/desktop/resources/bin/agentmux-workspace-move',
      'apps/desktop/scripts/build-workspace-move-helper.mjs','apps/host/scripts/build-workspace-move-helper.mjs',
      'apps/host/native/workspace-move.c','apps/host/native/workspace-file.inc','apps/host/native/workspace-path.inc',
      'packages/core/dist/browser-task-control.js','packages/core/dist/browser-result-read.js',
      'packages/core/dist/agentmux.js','packages/core/dist/agentmux-cli-commands.js',
      'packages/core/test/fixtures/fake-codex-cli.mjs'] : []),
    ...(localRecoveryCase ? ['apps/desktop/scripts/browser-local-recovery-probe-scenario.mjs','apps/desktop/scripts/verify-browser-local-recovery.mjs',
      'apps/desktop/scripts/browser-outcome-probe-scenario.mjs','packages/core/src/browser-completion-facts.ts',
      'packages/core/src/control.ts','packages/core/src/control-host.ts','packages/browser/src/browser-outcome-journal.ts'] : []),
    ...(framesCase || dailyCase ? ['apps/desktop/scripts/browser-frame-probe-scenario.mjs','apps/desktop/scripts/verify-browser-frame-observation.mjs',
      'packages/browser/src/browser-page-snapshot.ts','packages/browser/src/browser-snapshot-query.ts',
      'packages/browser/src/browser-frame-documents.ts','apps/desktop/src/main/browser-cdp-session.ts',
      'packages/browser/src/browser-page-dispatch.ts','packages/browser/src/browser-ref-resolve.ts',
      'packages/browser/src/browser-ref-ledger.ts','packages/browser/src/browser-ref-ledger-store.ts',
      'packages/browser/src/browser-selection-script.ts','packages/core/src/browser-page-capability.ts'] : []),
    ...(overlayCase ? ['apps/desktop/src/main/native-overlay-surfaces.ts','apps/desktop/src/shared/native-overlay.ts',
      'apps/desktop/src/renderer/src/lib/native-overlay-regions.ts','apps/desktop/src/renderer/src/hooks/useNativeOverlayChrome.ts',
      'apps/desktop/src/renderer/src/components/browser-screenshot/ScreenshotEditor.tsx',
      'packages/client-ui/src/image-annotation/canvas-render.ts',
      'packages/client-ui/src/image-annotation/drawing-model.ts',
      'apps/desktop/scripts/browser-overlay-probe-scenario.mjs','apps/desktop/scripts/browser-native-chrome-stage-observer.mjs',
      'apps/desktop/scripts/browser-native-page-paint-diagnostic.mjs',
      'apps/desktop/scripts/verify-browser-overlay-visibility.mjs'] : []),
    ...(overlayCase && process.env.AGENTMUX_OVERLAY_OBSERVE_ORIGINAL_PAINT === '1' ? ['apps/desktop/scripts/browser-overlay-paint-observer.mjs'] : []),
    ...(downloadCase ? ['apps/desktop/src/main/browser-downloads.ts','packages/browser/src/model/browser-download.ts',
      'apps/desktop/src/main/workspace-files.ts','apps/host/src/workspace-file-bytes.ts',
      'packages/browser/src/browser-page-dispatch.ts','packages/browser/src/browser-page-snapshot.ts',
      'packages/browser/src/browser-snapshot-query.ts','apps/desktop/src/main/browser-cdp-session.ts',
      'packages/core/src/browser-page-capability.ts','packages/core/src/control.ts','packages/core/src/control-host.ts',
      'packages/core/dist/browser-page-capability.js','apps/desktop/scripts/verify-browser-files.mjs'] : []),
    ...(uploadCase ? ['apps/desktop/src/main/browser-uploads.ts','apps/desktop/src/shared/browser-upload.ts',
      'apps/desktop/src/main/workspace-files.ts','packages/browser/src/browser-page-dispatch.ts',
      'apps/host/src/workspace-file-bytes.ts','packages/core/src/browser-page-capability.ts',
      'packages/core/src/control-host.ts','apps/desktop/scripts/verify-browser-files.mjs'] : []),
    ...(browserToolsCase ? ['apps/desktop/src/renderer/src/App.tsx',
      'apps/desktop/src/renderer/src/components/BrowserPane.tsx','apps/desktop/src/renderer/src/components/BrowserToolsPanel.tsx',
      'apps/desktop/src/renderer/src/components/BrowserToolbarPreferences.tsx','apps/desktop/src/renderer/src/components/BrowserAnnotationsPanel.tsx',
      'apps/desktop/src/renderer/src/components/SurfaceNavigation.tsx','apps/desktop/src/renderer/src/components/TopRowChrome.tsx',
      'apps/desktop/src/renderer/src/lib/surface-tool-dock.ts','apps/desktop/src/shared/client-observation.ts',
      'apps/desktop/src/renderer/src/styles/agent.css','apps/desktop/src/renderer/src/styles/browser.css','apps/desktop/src/renderer/src/styles/dock.css',
      'apps/desktop/src/renderer/src/components/SurfaceToolDock.tsx',
      'apps/desktop/src/renderer/src/components/BrowserProfilesPanel.tsx','apps/desktop/src/renderer/src/lib/browser-annotations.ts',
      'apps/desktop/src/main/browser-profile-store.ts','apps/desktop/src/main/browser-profile-manager.ts',
      'apps/desktop/src/main/config-owner.ts','apps/desktop/src/main/config-store.ts',
      'apps/desktop/scripts/browser-tools-probe-scenario.mjs','apps/desktop/scripts/verify-browser-tools.mjs',
      'apps/desktop/scripts/browser-demonstration-probe-scenario.mjs','apps/desktop/scripts/browser-demonstration-probe-diagnostics.mjs'] : []),
    ...(structuredCase || outcomeCase || taskDataCase || dailyCase ? ['packages/browser/src/browser-structured-output.ts','packages/browser/src/browser-structured-target.ts',
      'packages/browser/src/browser-page-dispatch.ts','packages/browser/src/browser-page-snapshot.ts',
      'packages/browser/src/browser-snapshot-query.ts','packages/browser/src/browser-frame-documents.ts',
      'apps/desktop/src/main/browser-cdp-session.ts','packages/browser/src/browser-result-artifact.ts',
      'packages/browser/src/model/browser-structured-output.ts','packages/browser/src/model/browser-result-artifact.ts',
      'packages/browser/src/model/browser-step-evidence.ts','apps/desktop/src/renderer/src/components/BrowserStructuredFields.tsx',
      'apps/desktop/src/renderer/src/styles/browser-structured-fields.css','packages/core/src/browser-page-capability.ts',
      'packages/core/src/control.ts','packages/core/src/control-host.ts','packages/core/dist/browser-page-capability.js',
      'apps/desktop/scripts/browser-structured-probe-scenario.mjs','apps/desktop/scripts/verify-browser-structured-output.mjs'] : []),
    ...(outcomeCase || taskDataCase || dailyCase ? ['packages/core/src/browser-completion-facts.ts','packages/core/dist/browser-completion-facts.js',
      'apps/desktop/scripts/lib/browser-capability-cost-collector.mjs',
      'apps/desktop/src/main/browser-completion-control.ts','apps/desktop/src/main/browser-outcome-criteria.ts',
      'packages/browser/src/browser-outcome-journal.ts','packages/browser/src/model/browser-outcome-criteria.ts',
      'apps/desktop/src/renderer/src/components/BrowserOutcomeCriteria.tsx','apps/desktop/scripts/browser-outcome-probe-scenario.mjs',
      'apps/desktop/scripts/browser-demonstration-probe-scenario.mjs','apps/desktop/scripts/browser-demonstration-probe-diagnostics.mjs'] : []),
    ...(zoomCase ? ['apps/desktop/scripts/browser-zoom-probe-scenario.mjs','apps/desktop/src/main/zoom-commands.ts',
      'apps/desktop/src/main/application-menu.ts','apps/desktop/src/shared/browser-zoom.ts','apps/desktop/src/renderer/src/lib/zoom-command.ts',
      'apps/desktop/src/renderer/src/main.tsx'] : []),
    ...(continuityCase ? ['apps/desktop/scripts/browser-continuity-probe-scenario.mjs','apps/desktop/src/shared/browser-page-memory.ts',
      'apps/desktop/src/main/browser-recovery-preview.ts','apps/desktop/src/renderer/src/lib/browser-last-seen-favicons.ts',
      'apps/desktop/src/renderer/src/components/GlobalSurveySurface.tsx','apps/desktop/src/renderer/src/components/SurveyZoneItem.tsx',
      'apps/desktop/src/renderer/src/components/BrowserFindBar.tsx','apps/desktop/src/renderer/src/components/BrowserPresentationStage.tsx',
      'apps/desktop/src/shared/browser-page-shortcuts.ts','apps/desktop/src/renderer/src/lib/browser-shortcuts.ts'] : []),
    ...(dailyCase ? ['apps/desktop/scripts/browser-daily-workface-probe-scenario.mjs','apps/desktop/scripts/browser-daily-extension-hooks.mjs',
      'apps/desktop/scripts/browser-daily-workface-support.mjs','apps/desktop/scripts/verify-browser-daily-workface.mjs',
      'apps/desktop/scripts/fixtures/browser-profile-extensions/https-source.mjs',
      'apps/desktop/out/main/agentmux-host.js','apps/desktop/out/renderer/release.json',
      'apps/desktop/src/main/native-desktop-owner.ts','packages/native-desktop/macos/.build/debug/agentmux-native-macos',
      'packages/native-desktop/macos/Package.swift','packages/native-desktop/scripts/build-macos.mjs',
      'apps/desktop/src/main/control-ipc-bridge.ts','apps/desktop/test/desktop-focus-navigation.test.tsx',
      'apps/desktop/src/main/browser-profile-extensions.ts','apps/desktop/src/main/browser-profile-extension-online.ts',
      'apps/desktop/src/main/browser-profile-extension-package.ts','apps/desktop/src/main/browser-profile-extension-record.ts',
      'apps/desktop/src/main/browser-profile-manager.ts','apps/desktop/src/main/browser-profile-store.ts',
      'apps/desktop/src/main/browser-profile-session.ts','apps/desktop/src/main/browser-profile-environment.ts',
      'apps/desktop/src/renderer/src/components/settings/BrowserProfileExtensions.tsx',
      'packages/client-ui/src/components/InlineComposer.tsx','packages/client-ui/src/components/AgentComposer.tsx',
      'packages/client-ui/src/components/ComposerHost.tsx','packages/client-ui/src/components/ComposerCompletionEditor.tsx',
      'apps/desktop/src/renderer/src/components/AgentSessionComposer.tsx','apps/desktop/src/renderer/src/components/SessionPane.tsx',
      'apps/desktop/test/browser-store-consumer-costs.test.tsx','apps/desktop/src/renderer/src/components/WorkspaceWorkbench.tsx',
      'apps/desktop/src/renderer/src/lib/workbench-session-subscriptions.ts',
      'apps/desktop/scripts/browser-frame-probe-scenario.mjs','apps/desktop/scripts/lib/browser-capability-cost-collector.mjs'] : [])]
  if (dailyCase) {
    const collect = async directory => {
      for (const entry of await readdir(join(repositoryRoot, directory), { withFileTypes: true })) {
        const path = directory + '/' + entry.name
        if (entry.isDirectory()) await collect(path)
        else if (path.endsWith('.ts') && directory.includes('/src') || path.endsWith('.js') && directory.includes('/dist') || path.endsWith('.swift') && directory.includes('/Sources')) files.push(path)
      }
    }
    // The original Core SDK/CLI eagerly imports its exported module closure.
    // Bind the current provider/capability/ACK sources and compiled modules,
    // including the peer changes that deliberately invalidate older proof caches.
    for (const directory of ['packages/core/src', 'packages/core/dist', 'packages/native-desktop/src', 'packages/native-desktop/dist', 'packages/native-desktop/macos/Sources']) await collect(directory)
  }
  const values = await Promise.all(files.map(async name => {
    let source = join(repositoryRoot, name)
    if (packageRoot && name.startsWith('apps/desktop/out/')) source = join(packageRoot, name.slice('apps/desktop/'.length))
    else if (packageRoot && name.startsWith('packages/core/dist/')) source = join(coreRoot, name.slice('packages/core/'.length))
    else if (privateApp && !name.startsWith('apps/desktop/scripts/')) source = join(qualificationRoot, name)
    const bytes = await readFile(source); assert.ok(bytes.length > 0, name)
    if (privateApp && (name.startsWith('apps/desktop/out/') || name.startsWith('packages/core/dist/'))) {
      assert.equal(digest(bytes), digest(await readFile(join(qualificationRoot, name))), 'Package bytes must equal the qualification build: ' + name)
    }
    return [name, digest(bytes)]
  }))
  const executable = appExecutable ?? require('electron'); values.push([executable, digest(await readFile(executable))])
  if (privateApp) {
    const packageIdentity = JSON.parse(await readFile(join(packageRoot, 'package-identity.json'), 'utf8'))
    assert.equal(packageIdentity.schema, 'agentmux.package-identity.v1')
    assert.equal(packageIdentity.sourceCommit, (await exec('git', ['rev-parse', 'HEAD'], { cwd: qualificationRoot })).stdout.trim())
    assert.equal(packageIdentity.sourceTree, (await exec('git', ['rev-parse', 'HEAD^{tree}'], { cwd: qualificationRoot })).stdout.trim())
    const info = JSON.parse((await exec('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(privateApp, 'Contents/Info.plist')])).stdout)
    assert.equal(info.CFBundleExecutable, 'AgentMux'); assert.equal(info.CFBundleShortVersionString, packageIdentity.appVersion)
    for (const name of files.filter(name => name.includes('/src/') || name.endsWith('package.json') || name === 'pnpm-lock.yaml')) {
      assert.equal(digest(await readFile(join(qualificationRoot, name))), digest((await exec('git', ['show', packageIdentity.sourceCommit + ':' + name], { cwd: qualificationRoot, maxBuffer: 8 * 1024 * 1024 })).stdout), 'Qualification source must match its package commit: ' + name)
    }
    const artifacts = Object.fromEntries(await Promise.all(['Contents/Info.plist', 'Contents/Resources/app/package-identity.json', 'Contents/Resources/app/package.json'].map(async name => [name, digest(await readFile(join(privateApp, name)))])))
    values.push(...Object.entries(artifacts))
    receipt.qualificationApp = { app: privateApp, packageIdentity, executable, executableSha256: digest(await readFile(executable)), artifacts,
      core: 'Actual package Core SDK and CLI, byte-equal to the qualification build.', boundary: 'Non-installed production App with private home, userData and Runtime; no OS default-browser setter.' }
  }
  return Object.fromEntries(values)
}
async function launch(label) {
  const launchStartedAt = new Date().toISOString()
  phase = `launch-${label}`
  for (const name of ['AGENTMUX_DESKTOP_RECOVERY_SEED', 'AGENTMUX_DESKTOP_RECOVERY_REPORT', 'AGENTMUX_DESKTOP_EXIT_AFTER_READY']) assert.equal(process.env[name], undefined, `Ordinary launch inherited ${name}`)
  const readyFile = join(root, `ready-${label}.json`)
  let entryPath = mainPath
  if (bootstrapCase) {
    // Configure the private Electron host before importing the unmodified ordinary Main.
    // Keep the ordinary Desktop application identity; only its persistent paths are private.
    entryPath = join(collaborationCase ? root : join(desktopRoot, 'out/main'), 'private-' + receipt.case + '-' + label + '.cjs')
    const bootstrap = `const{app}=require('electron');app.setAppPath(${JSON.stringify(runtimeApplicationRoot)});${[['home', privateHome], ['appData', join(root, 'app-data')], ['userData', userData], ['sessionData', userData]].map(([name, path]) => `app.setPath(${JSON.stringify(name)},${JSON.stringify(path)});`).join('')}globalThis.__amxPrivatePathsConfigured=true;import(${JSON.stringify(pathToFileURL(mainPath).href)}).catch(error=>{console.error(error);app.exit(1)});`
    await writeFile(entryPath, bootstrap)
    receipt.privateElectronHosts ??= []
    receipt.privateElectronHosts.push({ label, entry: entryPath, source: bootstrap, sha256: digest(bootstrap), main: mainPath,
      mainSha256: digest(await readFile(mainPath)), boundary: 'Electron public path setup only, before importing the complete original ordinary Main; no Runtime owner, saved state seed or readiness hook.' })
  }
  const child = spawn(appExecutable ?? require('electron'), [bootstrapCase ? '--inspect=0' : '--inspect-brk=0', ...(!privateApp ? [entryPath] : []), '--remote-debugging-port=0', `--agentmux-probe-root=${root}`], {
    cwd: desktopRoot, detached: true, stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...(ordinaryCase ? Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^(?:AGENTMUX_|CTXMUX_|ELECTRON_)/.test(key))) : process.env), ...fixtureEnvironment,
      ...(!ordinaryCase ? { AGENTMUX_DESKTOP_READY_FILE: readyFile } : {}) }
  })
  children.add(child)
  let diagnostics = '', mainUrl, rendererUrl, spawnError
  child.on('error', error => { spawnError = error })
  assert.ok(child.pid > 1)
  child.stderr.on('data', bytes => {
    diagnostics = (diagnostics + bytes).slice(-16_384)
    mainUrl ??= /Debugger listening on (ws:\/\/\S+)/.exec(diagnostics)?.[1]
    rendererUrl ??= /DevTools listening on (ws:\/\/\S+)/.exec(diagnostics)?.[1]
  })
  const alive = () => { if (spawnError) throw spawnError; if (child.exitCode !== null || child.signalCode !== null) throw new Error(`${label} exited ${child.exitCode}/${child.signalCode}: ${diagnostics}`) }
  const main = await connectCdp(await waitFor(`${label} Main inspector`, () => { alive(); return mainUrl }), `${label}:main`)
  const probe = { child, main }
  probe.stderrSnapshot = () => ({ observedAt: new Date().toISOString(), stderr: diagnostics })
  launchedProbes.add(probe)
  await main.call('Runtime.enable')
  let home
  if (!bootstrapCase) {
  // Imports must finish before querying Electron. Pause before the first home-dependent constant;
  // require() during Node's --inspect-brk bootstrap can run an uninitialized module loader.
  await main.call('Debugger.enable')
  const lines = (await readFile(mainPath, 'utf8')).split('\n')
  const anchors = lines.flatMap((line, index) => (privateApp || collaborationCase
    ? /^const SCRATCH_BACKING_PATH = [\w$]+\(app\.getPath\("home"\), "\.agentmux", "scratch"\);$/.test(line)
    : line.includes('const SCRATCH_BACKING_PATH = join(app.getPath("home")')) ? [index] : [])
  assert.equal(anchors.length, 1, 'The compiled home boundary must exist exactly once')
  const breakpoint = await main.call('Debugger.setBreakpointByUrl', { url: pathToFileURL(mainPath).href, lineNumber: anchors[0] })
  await main.call('Runtime.runIfWaitingForDebugger')
  let paused = await waitFor(`${label} initial Main pause`, () => main.pauses.shift())
  if (!paused.hitBreakpoints?.includes(breakpoint.breakpointId)) {
    await main.call('Debugger.resume')
    paused = await waitFor(`${label} home boundary`, () => main.pauses.shift())
  }
  assert.ok(paused.hitBreakpoints?.includes(breakpoint.breakpointId), 'Only the exact pre-home pause permits fixture isolation')
  const isolated = await main.call('Debugger.evaluateOnCallFrame', {
    callFrameId: paused.callFrames[0].callFrameId,
    expression: `(() => { app.setPath('home', ${JSON.stringify(privateHome)}); ${collaborationCase ? `app.setPath('appData',${JSON.stringify(join(root,'app-data'))});app.setPath('userData',${JSON.stringify(userData)});app.setPath('sessionData',${JSON.stringify(userData)});` : ''} return app.getPath('home') })()`, returnByValue: true
  })
  assert.equal(isolated.exceptionDetails, undefined, 'Public Electron home isolation must succeed')
  home = isolated.result.value
  assert.equal(home, privateHome, 'Home must be private before the home-dependent constant is evaluated')
  if (observeNativeBounds) {
    const observed = await main.call('Debugger.evaluateOnCallFrame', {
      callFrameId: paused.callFrames[0].callFrameId,
      expression: `(() => { app.once('browser-window-created', () => {
        try { globalThis.__agentMuxPrivateBoundsObserver = (${installNativeBoundsObserver.toString()})(BrowserViewManager.prototype) }
        catch { globalThis.__agentMuxPrivateBoundsObserverError = 'Original Main bounds observer could not be installed' }
      }); return true })()`, returnByValue: true
    })
    assert.equal(observed.exceptionDetails, undefined, 'Private passive observer bootstrap must install without replacing any Browser fact')
  }
  if (observeRestartLifecycle && label === 'second') {
    const observation = await main.call('Debugger.evaluateOnCallFrame', {
      callFrameId: paused.callFrames[0].callFrameId,
      expression: `(() => { const {app,View,BrowserWindow}=process.getBuiltinModule('module').createRequire(${JSON.stringify(join(desktopRoot,'package.json'))})('electron');
        globalThis.__agentMuxPrivateRestartObserver=(${createNativeRestartLifecycleObserver.toString()})({app,View,BrowserWindow,enabled:true});
        return globalThis.__agentMuxPrivateRestartObserver.drain(); })()`, returnByValue: true
    })
    assert.equal(observation.exceptionDetails, undefined, 'Only the imports-complete private second process installs the passive observer')
    probe.restartLifecycleObserver = true
    receipt.restartLifecycleBootstrap = { pid: child.pid, label, ...observation.result.value }
  }
  await main.call('Debugger.removeBreakpoint', { breakpointId: breakpoint.breakpointId })
  await main.call('Debugger.resume')
  }
  let ready
  const readyStartedAt = new Date().toISOString()
  try { ready = await waitFor(`${label} ready`, async () => {
    alive()
    if (ordinaryCase) return main.evaluate(`(()=>{${bootstrapCase ? 'if(globalThis.__amxPrivatePathsConfigured!==true)return null;' : ''}const {app,BrowserWindow}=process.getBuiltinModule('module').createRequire(${JSON.stringify(join(desktopRoot,'package.json'))})('electron');
      const windows=BrowserWindow.getAllWindows().filter(window=>!window.isDestroyed()&&window.webContents.getURL().startsWith('file:')&&!window.webContents.isLoadingMainFrame());
      return app.isReady()&&windows.length===1?{pid:process.pid,productName:app.name,version:app.getVersion(),packaged:app.isPackaged,executable:process.execPath,appPath:app.getAppPath(),home:app.getPath('home'),appData:app.getPath('appData'),sessionData:app.getPath('sessionData'),userData:app.getPath('userData')}:null})()`, false)
    try { return JSON.parse(await readFile(readyFile, 'utf8')) } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  }) }
  catch (error) {
    const observed = { launchStartedAt, readyStartedAt, failedAt: new Date().toISOString(), pid: child.pid, exitCode: child.exitCode, signal: child.signalCode, stderr: diagnostics,
      mainUrl, rendererUrl, readyFile: { exists: false }, mainPauses: main.pauses.slice(-4).map(pause => ({ reason: pause.reason,
        hitBreakpoints: pause.hitBreakpoints, frames: pause.callFrames.slice(0,4).map(frame => ({ name: frame.functionName, url: frame.url, location: frame.location })) })) }
    const bounded = action => Promise.race([action, new Promise((_, reject) => setTimeout(() => reject(new Error('Launch diagnostic timed out after 2s')), 2000))])
    try { observed.readyFile = { exists: true, text: (await readFile(readyFile, 'utf8')).slice(0,4096) } }
    catch (failure) { observed.readyFile.error = failure.code ?? failure.message }
    try { observed.main = await bounded(main.evaluate(`(()=>{const {app,BrowserWindow}=process.getBuiltinModule('module').createRequire(${JSON.stringify(join(desktopRoot,'package.json'))})('electron');return{ready:app.isReady(),windows:BrowserWindow.getAllWindows().slice(0,8).map(window=>({id:window.id,visible:window.isVisible(),minimized:window.isMinimized(),focused:window.isFocused(),bounds:window.getBounds(),url:window.webContents.getURL(),loading:window.webContents.isLoading(),loadingMainFrame:window.webContents.isLoadingMainFrame(),crashed:window.webContents.isCrashed(),rendererPid:window.webContents.getOSProcessId(),views:window.contentView.children.slice(0,16).map(view=>({id:view.webContents?.id,url:view.webContents?.getURL(),visible:view.getVisible(),bounds:view.getBounds()}))}))}})()`)) }
    catch (failure) { observed.mainError = failure.message }
    if (rendererUrl) {
      try {
        const targets = await (await fetch(`http://${new URL(rendererUrl).host}/json/list`, { signal: AbortSignal.timeout(2000) })).json()
        observed.rendererTargets = targets.slice(0,8).map(target=>({id:target.id,type:target.type,url:target.url,title:target.title}))
        const pages = targets.filter(target=>target.type==='page')
        const renderer = observed.rendererObservation = { state: 'unconfirmed', pageCount: pages.length, errors: [], errorsTruncated: false }
        if(pages.length===1 && pages[0].webSocketDebuggerUrl){
          let diagnostic
          try {
            renderer.targetId = pages[0].id
            diagnostic = await bounded(connectCdp(pages[0].webSocketDebuggerUrl, `${label}:failed-renderer`, event=>{
              if(event.method==='Runtime.exceptionThrown'||event.method==='Log.entryAdded'&&event.params?.entry?.level==='error'){if(renderer.errors.length<64)renderer.errors.push(event);else renderer.errorsTruncated=true}
            }))
            await bounded(diagnostic.call('Runtime.enable')); await bounded(diagnostic.call('Log.enable'))
            renderer.page = await bounded(diagnostic.evaluate(`(()=>{const resources=performance.getEntriesByType('resource');return{readyState:document.readyState,href:location.href,title:document.title,prepareRendererUpdate:typeof window.agentmuxPrepareRendererUpdate,navigation:performance.getEntriesByType('navigation').map(entry=>entry.toJSON()),resources:resources.slice(0,256).map(entry=>entry.toJSON()),resourceCount:resources.length,resourcesTruncated:resources.length>256}})()`))
            renderer.state = 'observed'
          } catch(failure) { renderer.error = { state: 'unconfirmed', message: failure.message } }
          finally { diagnostic?.close() }
        }else renderer.reason = 'No unique original page target with a debugger endpoint was available'
      } catch (failure) { observed.rendererError = { state: 'unconfirmed', message: failure.message } }
    }
    receipt.launchDiagnostics ??= {}; receipt.launchDiagnostics[label] = observed
    throw error
  }
  home ??= ready.home
  assert.equal(home, privateHome, 'The actual Electron host has its original private home')
  if (privateApp) { assert.equal(ready.packaged, true); assert.equal(ready.executable, appExecutable) }
  const endpoint = new URL(await waitFor(`${label} Renderer debugger`, () => { alive(); return rendererUrl }))
  const target = await waitFor(`${label} Renderer target`, async () => (await (await fetch(`http://${endpoint.host}/json/list`)).json()).find(item => item.type === 'page' && item.url.startsWith('file:')))
  const cdp = await connectCdp(target.webSocketDebuggerUrl, `${label}:renderer`); await cdp.call('Runtime.enable')
  probe.cdp = cdp
  receipt.launchUiObservations ??= {}
  receipt.launchUiObservations[label] = await cdp.evaluate('({bridgePresent:Boolean(window.agentmux),projectListPresent:Boolean(document.querySelector(".project-list")),navigationPresent:Boolean(document.querySelector(".surface-navigation")),regionCount:document.querySelectorAll("[data-workbench-region-id]").length,body:document.body.innerText.slice(0,1500)})')
  try {
    // The project sidebar is a persisted user choice. Original window navigation
    // confirms the mounted product shell; actualWorkbench verifies the retained regions below.
    await waitFor(`${label} trusted UI`, () => cdp.evaluate('Boolean(window.agentmux && document.querySelector(".surface-navigation"))'))
  } catch (error) {
    receipt.launchUiObservations[label].afterOriginalTimeout = await cdp.evaluate('({bridgePresent:Boolean(window.agentmux),projectListPresent:Boolean(document.querySelector(".project-list")),navigationPresent:Boolean(document.querySelector(".surface-navigation")),regionCount:document.querySelectorAll("[data-workbench-region-id]").length,body:document.body.innerText.slice(0,2000)})')
    throw error
  }
  const nativeHome = await cdp.evaluate('(async () => (await window.agentmux.sessions.snapshot()).localHome)()')
  assert.equal(nativeHome, privateHome)
  let ordinaryInitialization
  if (ordinaryCase) {
    assert.equal(ready.pid, child.pid); assert.equal(ready.home, privateHome)
    assert.equal(await realpath(ready.userData), await realpath(userData))
    if(collaborationCase || taskDataCase || dailyCase){assert.equal(ready.appData,join(root,'app-data'));assert.equal(ready.sessionData,userData)}
    if (privateApp) assert.equal(await realpath(ready.appPath), await realpath(packageRoot))
    if (bootstrapCase) assert.equal(await realpath(ready.appPath), await realpath(runtimeApplicationRoot), 'The private host must use the ordinary Desktop application root')
    const release = JSON.parse(await readFile(join(packageRoot ?? desktopRoot, 'out/renderer/release.json'), 'utf8'))
    try { ordinaryInitialization = await waitFor(`${label} ordinary loaded Desktop owner`, async () => {
      alive()
      let value
      try { value = (await rpc.call('app.inspect', {})).observation }
      catch (error) { if (error.code === 'CONTROL_UNAVAILABLE') return null; throw error }
      assert.equal(value.main.pid, child.pid, 'The ordinary public observation must belong to this exact launched Main')
      assert.deepEqual(value.main.renderer, { kind: 'bundled', id: release.id, identity: release.identity }, 'The actual RendererUpdates load owner must confirm the bundled release')
      assert.ok(value.main.storage, 'The original Desktop owner must confirm its actual storage root')
      assert.equal(typeof value.main.storage.userState?.path, 'string', 'The current storage observation names its original user-state file')
      assert.equal(await realpath(dirname(value.main.storage.userState.path)), await realpath(userData))
      if (privateApp) assert.deepEqual(value.main.package, receipt.qualificationApp.packageIdentity)
      if(zoomCase)receipt.zoomStartup=value
      return value.workbench.loading ? null : { main: value.main, workbenchLoading: value.workbench.loading }
    }) } catch(error) {
      receipt.ownerStartupFailure={body:await cdp.evaluate('document.body.innerText.slice(-6000)'),logs:{}}
      for(const name of ['agentmux-host.log','crash-log.ndjson'])try{receipt.ownerStartupFailure.logs[name]=(await readFile(join(userData,name),'utf8')).slice(-16000)}catch(failure){receipt.ownerStartupFailure.logs[name]={code:failure.code??null}}
      throw error
    }
  }
  const drainStageDelivery = observeStageDelivery ? await observeOriginalStageDelivery(cdp,desktopRoot) : undefined
  receipt[label] = { pid: child.pid, home, nativeHome, ready, ...(ordinaryInitialization ? { ordinaryInitialization } : {}), origin: await cdp.evaluate('({href:location.href,origin:location.origin})') }
  probe.drainStageDelivery = drainStageDelivery
  return probe
}
async function click(cdp, expression, button = 'left') {
  let point
  try { point = await waitFor('exact visible UI control', () => cdp.evaluate(`(() => {
    const matches = ${expression}; if (matches.length !== 1) return null;
    const element = matches[0]; if (element.disabled || !element.getClientRects().length) return null;
    // Geometry and hit testing flush layout; an occluded window may never deliver an animation frame.
    element.scrollIntoView({block:'nearest'});
    if(!element.isConnected)return null;
    const r=element.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,hit=document.elementFromPoint(x,y);
    if(!r.width||!r.height||!hit||!element.contains(hit))return null;
    const observed={received:null,ariaLabel:element.getAttribute('aria-label'),tag:element.tagName};
    const listener=event=>{observed.received=event.isTrusted&&element.contains(event.target)};
    document.addEventListener('pointerdown',listener,{capture:true,once:true});
    globalThis.__privateBrowserRecoveryClick={observed,dispose:()=>document.removeEventListener('pointerdown',listener,true)};
    return {x,y};
  })()`)) } catch(error) {
    receipt.visual.failedClick={expression,candidates:await cdp.evaluate(`(()=>(${expression}).slice(0,8).map(element=>{
      const r=element.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
      const identity=e=>({tag:e.tagName,ariaLabel:e.getAttribute('aria-label'),classes:typeof e.className==='string'?e.className:undefined,regionId:e.closest('[data-workbench-region-id]')?.dataset.workbenchRegionId});
      return {expected:identity(element),rect:{x:r.x,y:r.y,width:r.width,height:r.height},center:{x,y},disabled:Boolean(element.disabled),connected:element.isConnected,hits:document.elementsFromPoint(x,y).slice(0,8).map(identity)};
    }))()`)}
    throw error
  }
  try {
    await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', button, clickCount: 1, ...point })
    await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', button, clickCount: 1, ...point })
    const observed=await cdp.evaluate('globalThis.__privateBrowserRecoveryClick?.observed')
    receipt.visual.clicks??=[]; assert.ok(receipt.visual.clicks.length<256,'Private UI click observation budget')
    receipt.visual.clicks.push({point,...observed})
    assert.equal(observed?.received,true,'Trusted native UI input must reach the intended control')
  } finally { await cdp.evaluate('globalThis.__privateBrowserRecoveryClick?.dispose();delete globalThis.__privateBrowserRecoveryClick;null') }
}
const selectors = selector => `Array.from(document.querySelectorAll(${JSON.stringify(selector)})).filter(e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden')`
async function state(cdp) { return cdp.evaluate(`(() => { const raw = localStorage.getItem('agentmux-workbench-v1'); return raw ? JSON.parse(raw).state.restoredWorkbench : null })()`) }
async function runBrowser(browserId, code) {
  const operationId=randomUUID()
  const reply=await rpc.call('browser.run',{browserId,operationId,code})
  assert.equal(reply.runOperation.id,operationId)
  return reply
}
async function openBrowser(url, destination) { const result=await rpc.call('browser.open',{url,destination});return result.region }
async function normalQuit(probe) {
  const failedLaunch = Object.values(receipt.launchDiagnostics ?? {}).find(item=>item.pid===probe.child.pid)
  if(failedLaunch&&!failedLaunch.normalQuitRequestedAt)failedLaunch.normalQuitRequestedAt=new Date().toISOString()
  phase = 'normal-quit'
  if(probe.drainStageDelivery){
    receipt.stageDelivery??={}
    try{receipt.stageDelivery[probe.child.pid]=await probe.drainStageDelivery()}
    catch(error){receipt.stageDelivery[probe.child.pid]={installed:false,error:String(error.message).slice(0,512)}}
    probe.drainStageDelivery=undefined
  }
  if (observeNativeBounds) {
    receipt.boundsStages ??= {}
    if (!Object.hasOwn(receipt.boundsStages, String(probe.child.pid))) {
      try {
        receipt.boundsStages[probe.child.pid] = await probe.main.evaluate(`(() => {
          const observer=globalThis.__agentMuxPrivateBoundsObserver;
          return observer ? {installed:true,...observer.restore()} : {installed:false,error:globalThis.__agentMuxPrivateBoundsObserverError??'Private observer was unavailable'};
        })()`)
      } catch (error) {
        receipt.boundsStages[probe.child.pid] = {installed:false,error:String(error.message).slice(0,512)}
      }
    }
  }
  if (probe.restartLifecycleObserver) {
    receipt.restartLifecycle ??= {}
    try {
      receipt.restartLifecycle[probe.child.pid] = await probe.main.evaluate(`(() => {
        const observer=globalThis.__agentMuxPrivateRestartObserver;
        if(!observer)return {installed:false,error:'Private restart observer was unavailable'};
        const result=observer.restore();delete globalThis.__agentMuxPrivateRestartObserver;return result;
      })()`)
    } catch (error) { receipt.restartLifecycle[probe.child.pid] = { installed: false, error: String(error.message).slice(0,512) } }
    probe.restartLifecycleObserver = false
  }
  let replyFailure
  try { await probe.main.evaluate(`process.getBuiltinModule('module').createRequire(${JSON.stringify(join(desktopRoot,'package.json'))})('electron').app.quit()` ) }
  catch (error) { replyFailure = error.message }
  probe.main.close(); probe.cdp?.close()
  const exitDeadline=Date.now()+20_000
  while(probe.child.exitCode===null&&probe.child.signalCode===null&&Date.now()<exitDeadline)await delay(60)
  assert.ok(probe.child.exitCode!==null||probe.child.signalCode!==null,'Actual normal Desktop exit timed out')
  assert.equal(probe.child.exitCode,0); assert.equal(probe.child.signalCode,null)
  return {exitCode:0,signal:null,inspectorReplyFailure:replyFailure ?? null}
}
async function nativePages(probe, urls) {
  return waitFor('actual native page owners and content', () => probe.main.evaluate(`(async () => {
    const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${JSON.stringify(join(desktopRoot,'package.json'))})('electron');
    const window=BrowserWindow.getAllWindows()[0]; if(!window)return null;
    const expected=${JSON.stringify(urls)}, views=window.contentView.children;
    const found=[];
    for(const url of expected){const matches=views.filter(v=>v.webContents&&!v.webContents.isDestroyed()&&v.webContents.getURL()===url);if(matches.length!==1)return null;
      const contents=matches[0].webContents, text=await contents.executeJavaScript('document.body.innerText');
      if(contents.isLoading()||!contents.getTitle()||!text.includes('Private recovery '+new URL(url).pathname.slice(1)))return null;
      found.push({url,title:contents.getTitle(),text,webContentsId:contents.id,bounds:matches[0].getBounds()});}
    return found;
  })()`))
}
// Failed navigation can retain an error document with an empty/different native URL.
// Join its actual owner to the original visible Region geometry, never navigate it for proof.
async function nativeRegionPages(probe, regions) {
  return waitFor('actual native owner for every retained Browser Region',async()=>{
    const stages=await probe.cdp.evaluate(`(${JSON.stringify(regions)}).map(region=>{const e=document.querySelector('[data-workbench-region-id="'+region.regionId+'"] [data-native-browser-stage]');if(!e)return null;const r=e.getBoundingClientRect();return {regionId:region.regionId,x:r.x,y:r.y,width:r.width,height:r.height}})`)
    if(stages.some(stage=>!stage||stage.width<=0||stage.height<=0))return null
    return probe.main.evaluate(`(async()=>{const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${JSON.stringify(join(desktopRoot,'package.json'))})('electron');const win=BrowserWindow.getAllWindows()[0],zoom=win.webContents.getZoomFactor(),stages=${JSON.stringify(stages)},found=[];
      for(const stage of stages){const expected={x:stage.x*zoom,y:stage.y*zoom,width:stage.width*zoom,height:stage.height*zoom};const views=win.contentView.children.filter(view=>{if(!view.webContents||view.webContents.isDestroyed()||!view.getVisible())return false;const r=view.getBounds();return r.width>0&&r.height>0&&['x','y','width','height'].every(key=>Math.abs(r[key]-expected[key])<=2)});if(views.length!==1||views[0].webContents.isLoading())return null;
      const view=views[0],image=await view.webContents.capturePage();if(image.isEmpty())return null;found.push({regionId:stage.regionId,url:view.webContents.getURL(),title:view.webContents.getTitle(),webContentsId:view.webContents.id,bounds:view.getBounds(),visible:view.getVisible(),frameSize:image.getSize(),text:await view.webContents.executeJavaScript('document.body.innerText')})}if(new Set(found.map(page=>page.webContentsId)).size!==stages.length)return null;return found})()`)
  })
}
async function actualWorkbench(probe, expected) {
  const restored=await waitFor('durable Browser identity and exact focus',async()=>{
    const value=await state(probe.cdp);if(!value)return null;
    const tab=value.tabs[expected.tabId];if(!tab||tab.layout.activeRegionId!==expected.focus)return null;
    const browserRegions=Object.values(tab.regions).filter(r=>r.kind==='browser');
    return browserRegions.length===2&&expected.regions.every(e=>browserRegions.some(r=>r.browserId===e.browserId&&r.regionId===e.regionId&&r.url===e.url&&r.title===e.title))?value:null
  })
  const inspected=await rpc.call('space.inspect',{target:{tabId:expected.tabId}});
  assert.equal(inspected.catalog.tabs.length,1);assert.equal(inspected.catalog.tabs[0].tabId,expected.tabId)
  assert.deepEqual(inspected.catalog.regions.map(r=>r.regionId).sort(),expected.regions.map(r=>r.regionId).sort())
  const geometry=await probe.cdp.evaluate(`(${JSON.stringify(expected.regions.map(r=>r.regionId))}).map(id=>{const e=document.querySelector('[data-workbench-region-id="'+id+'"]');if(!e)return null;const r=e.getBoundingClientRect();return {id,width:r.width,height:r.height,active:e.dataset.active}})`)
  assert.equal(geometry.length,2); for(const row of geometry){assert.ok(row&&row.width>100&&row.height>100)}
  const sessions=await probe.cdp.evaluate('(async()=> (await window.agentmux.sessions.snapshot()).sessions.map(s=>({id:s.id,kind:s.kind})))()');assert.equal(sessions.filter(s=>s.kind==='agent').length,0)
  return {restored,inspected,geometry,sessions}
}
async function resize(probe, width, height) {
  const actual = await probe.main.evaluate(`(() => { const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${JSON.stringify(join(desktopRoot,'package.json'))})('electron');
    const win=BrowserWindow.getAllWindows()[0];win.setSize(${width},${height});return {size:win.getSize(),content:win.getContentSize()} })()`)
  await waitFor('actual Renderer resize',()=>probe.cdp.evaluate(`(()=>{const zoom=window.agentmux.ui.getZoomFactor();return Math.abs(innerWidth-${actual.content[0]}/zoom)<=1&&Math.abs(innerHeight-${actual.content[1]}/zoom)<=1})()`))
  return actual.size
}
async function observeNativeFrameReady(probe, url) {
  const attempts = []
  receipt.visual.nativeFramePreflight ??= { captureOnly: true, runs: [] }
  receipt.visual.nativeFramePreflight.runs.push({url,attempts})
  return waitFor('visible, loaded native page with a nonempty compositor frame', async () => {
    const stage = await probe.cdp.evaluate(`(() => {const surfaces=Array.from(document.querySelectorAll('.browser-surface')).filter(surface=>surface.querySelector('[aria-label="Browser address"]')?.value.split('#')[0]===${JSON.stringify(url)});if(surfaces.length!==1)return null;const e=surfaces[0].querySelector('[data-native-browser-stage]');if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,visible:!!e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden'};})()`)
    const state = await probe.main.evaluate(`(async () => {const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${JSON.stringify(join(desktopRoot,'package.json'))})('electron');const win=BrowserWindow.getAllWindows()[0];
      const view=win.contentView.children.find(v=>v.webContents&&!v.webContents.isDestroyed()&&v.webContents.getURL()===${JSON.stringify(url)});
      const window={visible:win.isVisible(),minimized:win.isMinimized(),focused:win.isFocused(),bounds:win.getBounds()};
      if(!view)return {window,view:null};
      const native={url:view.webContents.getURL(),visible:view.getVisible(),bounds:view.getBounds(),loading:view.webContents.isLoading()};
      if(!window.visible||window.minimized||!native.visible||native.loading||!native.bounds.width||!native.bounds.height)return {window,view:native,frame:null};
      try {const image=await view.webContents.capturePage();return {window,view:native,frame:{empty:image.isEmpty(),size:image.getSize()}};}
      catch(error){return {window,view:native,frame:{error:String(error)}};}})()`)
    const observation = { stage, ...state }
    attempts.push(observation)
    const bounds = state.view?.bounds
    const insideStage = stage?.visible && bounds && bounds.x >= stage.x - 1 && bounds.y >= stage.y - 1 &&
      bounds.x + bounds.width <= stage.x + stage.width + 1 && bounds.y + bounds.height <= stage.y + stage.height + 1
    return insideStage && state.frame?.empty === false ? observation : null
  }, 5_000)
}
async function capture(probe, label, content = 'operations', pageUrl) {
  // The original webContents.capturePage below awaits the actual image, including in an occluded window.
  const observation = await probe.cdp.evaluate(`(() => {
    const visible=e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden',scopedPage=${JSON.stringify(content === 'page' && !!pageUrl)},hasPageUrl=${JSON.stringify(!!pageUrl)};
    const surfaces=hasPageUrl?Array.from(document.querySelectorAll('[data-browser-surface]')).filter(e=>e.querySelector('[aria-label="Browser address"]')?.value.split('#')[0]===${JSON.stringify(pageUrl?.split('#')[0])}):[];
    if(hasPageUrl&&surfaces.length!==1)throw Error('Capture requires the unique original Browser surface');
    const reading=scopedPage?surfaces[0]:document,browserId=surfaces[0]?.dataset.browserSurface;
    const rail=scopedPage?undefined:Array.from(document.querySelectorAll('.browser-trace-rail')).find(visible),floating=rail?.classList.contains('browser-trace-rail--floating')??false;
    const stages=hasPageUrl?Array.from(surfaces[0].querySelectorAll('[data-native-browser-stage]')).filter(e=>e.dataset.nativeBrowserStage===browserId&&e.checkVisibility()&&visible(e)):[];
    if(stages.length>1)throw Error('Capture Browser stage ownership is ambiguous');
    const stage=hasPageUrl?stages[0]:(!floating&&rail?.previousElementSibling)||Array.from(document.querySelectorAll('[data-native-browser-stage]')).find(visible);
    const rows=scopedPage?[]:Array.from(document.querySelectorAll('.browser-rsi-timeline__step')).filter(visible);
    const rect=e=>{const r=e.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height}};
    return {observedAt:Date.now(),viewport:{width:innerWidth,height:innerHeight},browserSurface:hasPageUrl?{browserId,url:surfaces[0].querySelector('[aria-label="Browser address"]')?.value,regionId:surfaces[0].closest('[data-workbench-region-id]')?.dataset.workbenchRegionId,visible:surfaces[0].checkVisibility()&&visible(surfaces[0]),bounds:rect(surfaces[0])}:undefined,
      selectedStageBrowserId:stage?.dataset.nativeBrowserStage,stages:Array.from(document.querySelectorAll('[data-native-browser-stage]')).map(e=>({browserId:e.dataset.nativeBrowserStage,url:e.closest('[data-browser-surface]')?.querySelector('[aria-label="Browser address"]')?.value,bounds:rect(e),checkVisibility:e.checkVisibility(),cssVisibility:getComputedStyle(e).visibility})),rows:rows.map(e=>({sequence:e.dataset.sequence,status:e.querySelector('.browser-rsi-timeline__status').textContent,
      selected:e.querySelector('button').getAttribute('aria-pressed'),expanded:e.querySelector('button').getAttribute('aria-expanded')})),
      operationStatus:(()=>{const s=reading.querySelector('.browser-operation-status');return s&&{phase:s.dataset.phase,control:s.dataset.control,operationId:s.dataset.operationId,
        taskRunId:s.dataset.taskRunId,taskVersion:s.dataset.taskVersion,trigger:s.querySelector('button')?.getAttribute('aria-label'),insideToolbar:!!s.closest('.browser-toolbar')};})(),
      trace:rail&&rect(rail),traceMode:rail&&(floating?'floating':'docked'),stage:stage&&rect(stage),payloadCount:reading.querySelectorAll('.browser-rsi-timeline__step-detail').length,
      emptyHistory:rail&&{histories:Array.from(rail.querySelectorAll('.browser-rsi-history')).filter(visible).length,
        empties:Array.from(rail.querySelectorAll('.browser-rsi-history__empty')).filter(visible).map(node=>node.textContent),
        timelines:Array.from(rail.querySelectorAll('.browser-rsi-timeline')).filter(visible).length,
        loading:rail.querySelector('.browser-rsi-history small')?.textContent==='Loading…',errors:rail.querySelectorAll('.browser-rsi-history__error').length},
      demonstration:(()=>{const surface=scopedPage?null:reading.querySelector('[aria-label="Human demonstration draft"]');return surface&&{id:surface.dataset.demonstrationId,
        status:surface.querySelector('[role="status"]')?.textContent,stepsOpen:surface.querySelector('.browser-demonstration__steps')?.open,
        steps:Array.from(surface.querySelectorAll('[data-sequence]')).map(step=>({sequence:step.dataset.sequence,text:step.textContent}))};})(),
      taskAsset:(()=>{const surface=scopedPage?null:reading.querySelector('[aria-label="Editable Browser task asset"]');return surface&&{id:surface.dataset.taskAssetId,
        steps:Array.from(surface.querySelectorAll('[data-task-step-id]')).map(step=>({id:step.dataset.taskStepId,text:step.textContent})),
        version:surface.querySelector('[aria-label="Task asset version"]')?.value,progress:(()=>{const p=surface.querySelector('.browser-task-asset__progress');return p&&{text:p.textContent,status:p.dataset.runStatus,runId:p.dataset.runId,version:p.dataset.runVersion,bounds:rect(p)}})()};})(),
      structured:(()=>{const surface=scopedPage?null:reading.querySelector('[aria-label="Recorded structured fields"]');return surface&&{summary:surface.querySelector('.browser-structured-fields__summary')?.textContent,
        fields:Array.from(surface.querySelectorAll('.browser-structured-fields__values > div')).map(field=>({key:field.querySelector('dt')?.textContent,status:field.dataset.fieldStatus,text:field.querySelector('dd')?.textContent})),
        rawRange:surface.querySelector('.browser-structured-fields__range')?.textContent,rawCharacters:surface.querySelector('pre')?.textContent.length??0};})(),
      floatingContent:Array.from(document.body.children).filter(node=>node.id!=='root').flatMap(node=>[node,...node.querySelectorAll('[data-state="open"],[role="tooltip"],[role="dialog"],[role="menu"]')]).filter(visible).map(node=>({role:node.getAttribute('role'),state:node.getAttribute('data-state'),bounds:rect(node)})),
      searchTools:(()=>{const search=Array.from(document.querySelectorAll('.global-search-surface')).find(visible);return search&&{bounds:rect(search),context:search.querySelector('.global-search-context > span')?.textContent,profiles:search.querySelectorAll('.browser-profiles__catalog article').length,annotations:search.querySelectorAll('.browser-annotations__list article').length};})(),
      focus:document.activeElement?.getAttribute('aria-label'),focusVisible:document.activeElement?.matches(':focus-visible')??false};
  })()`)
  observation.uiZoomFactor=await probe.main.evaluate(`(()=>{const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${JSON.stringify(join(desktopRoot,'package.json'))})('electron');return BrowserWindow.getAllWindows()[0].webContents.getZoomFactor()})()`)
  assert.ok(Number.isFinite(observation.uiZoomFactor)&&observation.uiZoomFactor>0,'Actual Renderer zoom is required for native geometry')
  observation.coordinateSpace='renderer-css'
  receipt.visual.lastCaptureObservation={label,content,observation}
  if(content==='demonstration')assert.ok(observation.demonstration?.id&&observation.demonstration.steps.length>0,'Demonstration review must contain real recorded steps')
  else if(content==='task-assets')assert.ok(observation.taskAsset?.id&&observation.taskAsset.steps.length>0&&Number(observation.taskAsset.version)>0,'Asset review must contain a real editable draft and saved version')
  else if(content==='structured-output')assert.ok(observation.rows.length>0&&observation.structured?.fields.length>0,'Structured review contains the actual selected operation and nonempty retained fields')
  else if(content==='operations')assert.ok(observation.rows.length>0,'Visual review must contain real operation steps')
  else if(content==='empty-operations'){
    assert.deepEqual(observation.rows,[])
    assert.equal(observation.emptyHistory?.histories,1)
    assert.equal(observation.emptyHistory.empties.length,1)
    assert.equal(observation.emptyHistory.timelines,0)
    assert.equal(observation.emptyHistory.loading,false)
    assert.equal(observation.emptyHistory.errors,0)
    assert.ok(observation.emptyHistory.empties[0].trim().length>0)
  }
  let nativeBounds
  if(content==='search-tools') {
    assert.ok(observation.searchTools?.bounds.width>0&&observation.searchTools.bounds.height>0,'The real Search control surface has positive geometry')
    assert.ok(observation.searchTools.profiles>0&&observation.searchTools.annotations>0,'Search review contains real nonempty data')
    assert.equal(observation.stage,undefined,'The native Browser stage is parked while Search is visible')
    nativeBounds=await waitFor('original native Browser owner parked during Search',()=>probe.main.evaluate(`(() => {
      const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${JSON.stringify(join(desktopRoot,'package.json'))})('electron');
      const views=BrowserWindow.getAllWindows()[0].contentView.children.filter(view=>view.webContents&&!view.webContents.isDestroyed()&&view.webContents.getURL().split('#')[0]===${JSON.stringify(pageUrl)});
      if(views.length!==1)return null;const view=views[0],bounds=view.getBounds();
      return !view.getVisible()||bounds.width===0||bounds.height===0?[{browserUrl:view.webContents.getURL(),visible:view.getVisible(),bounds,webContentsId:view.webContents.id,parked:true}]:null;
    })()`))
    assert.equal(nativeBounds.length,1,'Search preserves the original unique native owner')
  } else {

  assert.ok(observation.stage?.width>0&&observation.stage?.height>0,'The actual page keeps positive visible geometry')
  if(observation.trace){
    const s=observation.stage,t=observation.trace
    if(observation.traceMode==='floating'){
      assert.ok(t.width>0&&t.height>0&&t.x>=-1&&t.y>=-1&&t.x+t.width<=observation.viewport.width+1&&t.y+t.height<=observation.viewport.height+1,'The original floating trace is visible within the viewport')
      observation.traceRelationship='floating'
    }else{
      const horizontal=s.x+s.width<=t.x+1||t.x+t.width<=s.x+1
      const vertical=s.y+s.height<=t.y+1||t.y+t.height<=s.y+1
      assert.ok(horizontal||vertical,'Trace does not overlay the native stage')
      observation.traceRelationship=horizontal?'beside':'below'
    }
  }
  else assert.ok(content==='overlay'||content==='page','Operation and demonstration review requires its actual details surface')
    try {
    nativeBounds=await waitFor('native page bounds inside the actual stage',async()=>{
    const bounds=await probe.main.evaluate(`(() => { const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${JSON.stringify(join(desktopRoot,'package.json'))})('electron');
      return BrowserWindow.getAllWindows()[0].contentView.children.filter(v=>v.webContents&&!v.webContents.isDestroyed()&&${localRecoveryCase ? `(()=>{const r=v.getBounds(),s=${JSON.stringify(observation.stage)},z=${observation.uiZoomFactor};return ['x','y','width','height'].every(key=>Math.abs(r[key]-s[key]*z)<=2)})()` : pageUrl ? `v.webContents.getURL().split('#')[0]===${JSON.stringify(pageUrl)}` : "v.webContents.getURL().startsWith('http://127.0.0.1:')"}).map(v=>({...v.getBounds(),visible:v.getVisible(),loading:v.webContents.isLoading(),webContentsId:v.webContents.id,browserUrl:v.webContents.getURL()})); })()`)
    const factor=observation.uiZoomFactor,s={x:observation.stage.x*factor,y:observation.stage.y*factor,width:observation.stage.width*factor,height:observation.stage.height*factor}
    receipt.visual.lastCaptureObservation.nativeFrame={expectedStage:s,owners:bounds}
    const sourceReady=bounds.length===1&&!bounds[0].loading&&bounds[0].width>0&&bounds[0].height>0
    if(sourceReady&&bounds[0].visible&&bounds[0].x>=s.x-1&&bounds[0].y>=s.y-1&&
      bounds[0].x+bounds[0].width<=s.x+s.width+1&&bounds[0].y+bounds[0].height<=s.y+s.height+1){
      observation.presentationProof={kind:'native-fit',webContentsId:bounds[0].webContentsId};return bounds
    }
    if(!sourceReady||!pageUrl||!observation.browserSurface?.browserId)return null
    const preview=await probe.cdp.evaluate(`(()=>{
      const browserId=${JSON.stringify(observation.browserSurface?.browserId)},url=${JSON.stringify(pageUrl?.split('#')[0])};
      const surfaces=Array.from(document.querySelectorAll('[data-browser-surface]')).filter(e=>e.dataset.browserSurface===browserId&&e.querySelector('[aria-label="Browser address"]')?.value.split('#')[0]===url);
      const stages=surfaces.flatMap(e=>Array.from(e.querySelectorAll('[data-native-browser-stage]'))).filter(e=>e.dataset.nativeBrowserStage===browserId);
      if(surfaces.length!==1||stages.length!==1)return {passed:false,browserId,url,surfaces:surfaces.length,stages:stages.length};
      const stage=stages[0],rect=e=>{const r=e.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height}},stageBounds=rect(stage);
      const inside=r=>r.width>0&&r.height>0&&r.x>=stageBounds.x-1&&r.y>=stageBounds.y-1&&r.x+r.width<=stageBounds.x+stageBounds.width+1&&r.y+r.height<=stageBounds.y+stageBounds.height+1;
      const videos=Array.from(stage.querySelectorAll('video')).map(video=>{
        const stream=typeof MediaStream!=='undefined'&&video.srcObject instanceof MediaStream?video.srcObject:null,tracks=stream?.getVideoTracks().map(t=>({id:t.id,kind:t.kind,readyState:t.readyState}))??[];
        const bounds=rect(video),style=getComputedStyle(video),visible=video.checkVisibility({checkOpacity:true,checkVisibilityCSS:true,contentVisibilityAuto:true});
        const scale=Math.min(bounds.width/video.videoWidth,bounds.height/video.videoHeight),paint={x:bounds.x+(bounds.width-video.videoWidth*scale)/2,y:bounds.y+(bounds.height-video.videoHeight*scale)/2,width:video.videoWidth*scale,height:video.videoHeight*scale};
        return{bounds,paint,visible,objectFit:style.objectFit,objectPosition:style.objectPosition,readyState:video.readyState,paused:video.paused,ended:video.ended,width:video.videoWidth,height:video.videoHeight,
          stream:stream?{id:stream.id,active:stream.active,tracks}:null,passed:!!stream&&stream.active&&tracks.length>0&&tracks.every(t=>t.kind==='video'&&t.readyState==='live')&&video.readyState>=HTMLMediaElement.HAVE_CURRENT_DATA&&!video.paused&&!video.ended&&video.videoWidth>0&&video.videoHeight>0&&visible&&style.objectFit==='contain'&&style.objectPosition==='50% 50%'&&inside(bounds)&&inside(paint)};
      });
      return{observedAt:Date.now(),browserId,url,stage:stageBounds,stageVisible:stage.checkVisibility(),videos,passed:stage.checkVisibility()&&videos.length===1&&videos[0].passed};
    })()`)
    receipt.visual.lastCaptureObservation.preview=preview
    if(!preview.passed)return null
    observation.presentationProof={kind:'renderer-preview',webContentsId:bounds[0].webContentsId,preview};return bounds
  })
    } catch(error) {
      try { receipt.visual.lastCaptureObservation.failureWindow=await probe.main.evaluate(`(()=>{const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${JSON.stringify(join(desktopRoot,'package.json'))})('electron');return {pid:process.pid,windows:BrowserWindow.getAllWindows().map(w=>({size:w.getSize(),contentSize:w.getContentSize(),bounds:w.getBounds(),visible:w.isVisible(),minimized:w.isMinimized(),focused:w.isFocused(),zoom:w.webContents.getZoomFactor()}))}})()`) }
      catch(diagnosticError) { receipt.visual.lastCaptureObservation.failureWindow={state:'unconfirmed',message:diagnosticError.message} }
      try { receipt.visual.lastCaptureObservation.failureDocument=await probe.cdp.evaluate(`({observedAt:Date.now(),visibilityState:document.visibilityState,hidden:document.hidden,focused:document.hasFocus(),width:innerWidth,height:innerHeight,browserId:${JSON.stringify(observation.browserSurface?.browserId??observation.selectedStageBrowserId??null)},stages:Array.from(document.querySelectorAll('[data-native-browser-stage]')).filter(e=>e.dataset.nativeBrowserStage===${JSON.stringify(observation.browserSurface?.browserId??observation.selectedStageBrowserId??null)}).map(e=>{const r=e.getBoundingClientRect();return{browserId:e.dataset.nativeBrowserStage,bounds:{x:r.x,y:r.y,width:r.width,height:r.height},checkVisibility:e.checkVisibility()}})})`) }
      catch(diagnosticError) { receipt.visual.lastCaptureObservation.failureDocument={state:'unconfirmed',message:diagnosticError.message} }
      throw error
    }
  }
  if (!receipt.visual.osFrames?.some(frame => frame.label === label)) {
    await captureOsWindow({probe,desktopRoot,receipt,nativePageParked:content==='search-tools'},label)
  }
  const file=join(captureDirectory,`${label}.png`)
  const frame=await probe.main.evaluate(`(async()=>{const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${JSON.stringify(join(desktopRoot,'package.json'))})('electron');
    const image=await BrowserWindow.getAllWindows()[0].webContents.capturePage();if(image.isEmpty())throw new Error('Empty Renderer frame');
    const png=image.toPNG();process.getBuiltinModule('fs').writeFileSync(${JSON.stringify(file)},png);
    return {captureSource:'renderer-webcontents',size:image.getSize(),sha256:process.getBuiltinModule('crypto').createHash('sha256').update(png).digest('hex')};})()`)
  const pageFile=join(captureDirectory,`${label}-native-page.png`)
  const nativePage=content==='search-tools'?{captureSource:'native-browser-parked',owners:nativeBounds}:await probe.main.evaluate(`(async()=>{const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${JSON.stringify(join(desktopRoot,'package.json'))})('electron');
    const views=BrowserWindow.getAllWindows()[0].contentView.children.filter(v=>v.webContents&&!v.webContents.isDestroyed()&&${observation.presentationProof?.kind==='renderer-preview'?'true':'v.getVisible()'}&&!v.webContents.isLoading()&&${localRecoveryCase ? `(()=>{const r=v.getBounds(),s=${JSON.stringify(observation.stage)},z=${observation.uiZoomFactor};return ['x','y','width','height'].every(key=>Math.abs(r[key]-s[key]*z)<=2)})()` : pageUrl ? `v.webContents.getURL().split('#')[0]===${JSON.stringify(pageUrl)}` : "v.webContents.getURL().startsWith('http://127.0.0.1:')"});
    if(views.length!==1||views[0].webContents.id!==${JSON.stringify(nativeBounds[0].webContentsId)})throw new Error('Native capture requires one original loaded source');const view=views[0];

    const image=await view.webContents.capturePage();if(image.isEmpty())throw new Error('Empty native page frame');const png=image.toPNG();
    process.getBuiltinModule('fs').writeFileSync(${JSON.stringify(pageFile)},png);return {captureSource:'native-browser-webcontents',captureRole:${JSON.stringify(observation.presentationProof?.kind==='renderer-preview'?'execution-source':'native-stage')},webContentsId:view.webContents.id,browserUrl:view.webContents.getURL(),file:${JSON.stringify(pageFile)},bounds:view.getBounds(),visible:view.getVisible(),size:image.getSize(),
      sha256:process.getBuiltinModule('crypto').createHash('sha256').update(png).digest('hex')};})()`)
  receipt.visual.frames.push({label,content,file,...frame,observation,nativeBounds,nativePage})
}
async function openActivityTimeline(probe) {
  await click(probe.cdp,selectors('.browser-operation-status__trigger'))
  await click(probe.cdp,selectors('[aria-label="Open browser activity timeline"]'))
}
async function pressKey(probe, key, code = key, windowsVirtualKeyCode) {
  const value = {key,code,...(windowsVirtualKeyCode ? {windowsVirtualKeyCode} : {})}
  await probe.cdp.call('Input.dispatchKeyEvent',{type:'keyDown',...value})
  await probe.cdp.call('Input.dispatchKeyEvent',{type:'keyUp',...value})
}
async function nativePageScript(probe, expression, pageUrl) {
  assert.ok(typeof pageUrl==='string'&&pageUrl.length>0,'The fixture read requires the actual scenario page URL')
  return probe.main.evaluate(`(async()=>{const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${JSON.stringify(join(desktopRoot,'package.json'))})('electron');
    const views=BrowserWindow.getAllWindows()[0].contentView.children.filter(v=>v.webContents&&!v.webContents.isDestroyed()&&v.webContents.getURL().split('#')[0]===${JSON.stringify(pageUrl)});
    if(views.length!==1)throw new Error('Expected exactly one native owner for the actual scenario page');return views[0].webContents.executeJavaScript(${JSON.stringify(expression)});})()`)
}
async function reviewOperationStates(probe, browserId, pageUrl) {
  const pageScript=expression=>nativePageScript(probe,expression,pageUrl)
  const operator={id:'private-browser-status',name:'Private Browser status'}
  const start=async code=>{
    const expression=`globalThis.__privateStatusRun=window.agentmux.browser.runScript(${JSON.stringify(browserId)},${JSON.stringify(code)},${JSON.stringify(operator)})`
    const result=await probe.cdp.call('Runtime.evaluate',{expression,awaitPromise:false})
    assert.equal(result.exceptionDetails,undefined)
  }
  const status=async expected=>waitFor(`actual Browser ${expected} state`,()=>probe.cdp.evaluate(`document.querySelector('.browser-operation-status')?.dataset.phase===${JSON.stringify(expected)}`))
  const frames=async expected=>{
    await status(expected);await openActivityTimeline(probe)
    await waitFor('nonempty actual operation timeline',()=>probe.cdp.evaluate('document.querySelectorAll(".browser-rsi-timeline__step").length>0'))
    for(const [label,width,height] of [['normal',1440,900],['narrow',980,700],['short-window',1440,560]]){
      await resize(probe,width,height);await capture(probe,`${label}-${expected}-status`)
      const actual=receipt.visual.frames.at(-1).observation.operationStatus
      assert.equal(actual.phase,expected);assert.equal(actual.insideToolbar,true)
    }
    await resize(probe,1440,900)
  }
  const held='await js("new Promise(resolve => { globalThis.__finishPrivateStatus = resolve })"); return "private observed operation";'
  receipt.visual.states={}
  await start(held);await frames('running')
  await click(probe.cdp,selectors('.browser-operation-status__trigger'))
  await capture(probe,'normal-running-actions')
  const navigation=[]
  for(let index=0;index<4;index++){
    await pressKey(probe,'ArrowDown','ArrowDown',40)
    const focused=await probe.cdp.evaluate('({role:document.activeElement?.getAttribute("role"),label:document.activeElement?.getAttribute("aria-label"),text:document.activeElement?.textContent})')
    navigation.push(focused)
    if(focused.label==='Stop browser operation')break
  }
  assert.equal(navigation.at(-1).label,'Stop browser operation','Keyboard can reach the real Stop item')
  await pressKey(probe,'Enter','Enter',13)
  await pageScript('globalThis.__finishPrivateStatus?.();null')
  const stopped=await probe.cdp.evaluate('globalThis.__privateStatusRun')
  assert.equal(stopped.outcome.kind,'stopped')
  receipt.visual.states.running={operation:stopped.runOperation,keyboard:navigation,outcome:stopped.outcome}
  await probe.cdp.evaluate(`window.agentmux.browser.returnControl(${JSON.stringify(browserId)})`)
  await start('await waitForElement("Private delayed ready",30000); return "observed ready element";')
  await frames('waiting')
  await pageScript('(()=>{const button=document.createElement("button");button.id="private-delayed-ready";button.textContent="Private delayed ready";document.body.append(button);return true})()')
  const waited=await probe.cdp.evaluate('globalThis.__privateStatusRun')
  assert.equal(waited.outcome.kind,'completed')
  receipt.visual.states.waiting={operation:waited.runOperation,outcome:waited.outcome}
  await pageScript('document.querySelector("#private-delayed-ready").remove();null')
  await start(held);await status('running')
  await pageScript('globalThis.__privateTrustedInput=0;document.addEventListener("mousedown",event=>{if(event.isTrusted)globalThis.__privateTrustedInput++},{once:true});null')
  const nativeInput=await probe.main.evaluate(`(async()=>{const {app,BrowserWindow}=process.getBuiltinModule('module').createRequire(${JSON.stringify(join(desktopRoot,'package.json'))})('electron');
    const window=BrowserWindow.getAllWindows()[0],views=window.contentView.children.filter(v=>v.webContents&&!v.webContents.isDestroyed()&&v.webContents.getURL().startsWith('http://127.0.0.1:'));
    if(views.length!==1)throw new Error('Expected exactly one private native input owner');const view=views[0],bounds=view.getBounds();
    if(!window.isVisible()||window.isMinimized()||!view.getVisible()||bounds.width<=0||bounds.height<=0)throw new Error('Human input requires the actual visible page and window');
    app.focus({steal:true});window.focus();view.webContents.focus();const focusDeadline=Date.now()+2000;
    while(!window.isFocused()&&Date.now()<focusDeadline)await new Promise(done=>setTimeout(done,30));
    if(!window.isFocused())throw new Error('Native input requires the actual BrowserWindow focused');
    const observed={windowFocused:window.isFocused(),pageFocused:view.webContents.isFocused(),visible:view.getVisible(),bounds};
    for(const type of ['mouseDown','mouseUp'])view.webContents.sendInputEvent({type,button:'left',clickCount:1,x:20,y:80});return observed;})()`)
  const trustedInput=await waitFor('trusted native page input',async()=>{const count=await pageScript('globalThis.__privateTrustedInput');return count>0?count:null},2000)
  await frames('human')
  assert.ok(trustedInput>0,'The native page received trusted input, not a page-authored event')
  await pageScript('globalThis.__finishPrivateStatus?.();null')
  const human=await probe.cdp.evaluate('globalThis.__privateStatusRun')
  assert.equal(human.outcome.kind,'stopped')
  receipt.visual.states.human={operation:human.runOperation,nativeInput,trustedInput,inputSource:'Electron native sendInputEvent; physical hardware not tested',outcome:human.outcome}
  await probe.cdp.evaluate(`window.agentmux.browser.returnControl(${JSON.stringify(browserId)})`)
  await click(probe.cdp,selectors('[aria-label="Close browser activity timeline"]'))
}
async function reviewOperationRows(probe, browserId) {
  const operator={id:'private-browser-review',name:'Private Browser review'}
  const run=async code=>probe.cdp.evaluate(`window.agentmux.browser.runScript(${JSON.stringify(browserId)},${JSON.stringify(code)},${JSON.stringify(operator)})`)
  const completed=await run('await snapshot({scope:"page",maxNodes:20}); await pageInfo(); await captureScreenshot(); return "private observed page";')
  assert.equal(completed.outcome.kind,'completed')
  await openActivityTimeline(probe)
  await waitFor('real completed timeline',()=>probe.cdp.evaluate(`document.querySelectorAll('.browser-rsi-timeline__step').length>=2`))
  await resize(probe,1440,900);await capture(probe,'normal-completed-collapsed')
  await resize(probe,980,700);await capture(probe,'narrow-completed-collapsed')
  await click(probe.cdp,selectors('.browser-rsi-timeline__step[data-sequence="1"] button'))
  await waitFor('actual recorded page evidence',()=>probe.cdp.evaluate(`Boolean(document.querySelector('.browser-step-evidence pre'))`))
  await capture(probe,'narrow-recorded-page-evidence')
  await click(probe.cdp,selectors('.browser-rsi-timeline__step[data-sequence="3"] button'))
  await waitFor('actual recorded screenshot evidence',()=>probe.cdp.evaluate(`Boolean(document.querySelector('.browser-step-evidence img')?.naturalWidth)`))
  await click(probe.cdp,selectors('.browser-step-evidence details summary'))
  await capture(probe,'narrow-recorded-screenshot-source')
  const failed=await run('await snapshot({scope:"page",maxNodes:20}); await click("not-a-recorded-ref");')
  assert.equal(failed.outcome.kind,'script-failed')
  await waitFor('real failed row',()=>probe.cdp.evaluate(`Boolean(document.querySelector('.browser-rsi-timeline__step--failed'))`))
  await resize(probe,1440,900);await capture(probe,'normal-failed-status')
  assert.equal(receipt.visual.frames.at(-1).observation.operationStatus.phase,'failed')
  await resize(probe,980,700)
  await click(probe.cdp,selectors('.browser-rsi-timeline__step--failed button'))
  await capture(probe,'narrow-failed-selected')
  await probe.cdp.call('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9,modifiers:8})
  await probe.cdp.call('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9,modifiers:8})
  await waitFor('visible keyboard focus',()=>probe.cdp.evaluate('document.activeElement?.matches(":focus-visible")'))
  await capture(probe,'narrow-keyboard-focus')
  await resize(probe,1440,560);await capture(probe,'short-window-failed')
  await resize(probe,1440,900)
  await click(probe.cdp,selectors('[aria-label="Close browser activity timeline"]'))
  return {completed:completed.runOperation,failed:failed.runOperation}
}
async function reviewDownloads(probe,browserId) {
  phase='native-event-first-downloads'
  const operator={id:'private-browser-files',name:'Private Browser files'}
  const results=[]
  for(const [name,path] of [['Download attribute','attribute.bin'],['Navigation attachment','attachment.bin']]){
    const code=`const page=await snapshot({scope:'page',maxNodes:40});const targets=page.nodes.filter(node=>node.role==='link'&&node.name===${JSON.stringify(name)});if(targets.length!==1)throw new Error('Expected one actual download ref');return {observed:{url:page.url,navigationId:page.navigationId},download:await download(targets[0].ref,{path:${JSON.stringify(path)},timeoutMs:5000})};`
    const report=name==='Navigation attachment'?await runBrowser(browserId,code):await probe.cdp.evaluate(`window.agentmux.browser.runScript(${JSON.stringify(browserId)},${JSON.stringify(code)},${JSON.stringify(operator)})`)
    assert.equal(report.outcome.kind,'completed',JSON.stringify(report.outcome))
    const transfer=report.result.download, reference=transfer.reference
    assert.equal(transfer.status,'completed');assert.ok(reference)
    assert.equal(reference.workspaceId,workspaceId);assert.equal(reference.browserId,browserId)
    assert.equal(reference.operationId,report.runOperation.id);assert.equal(reference.navigationId,report.result.observed.navigationId)
    assert.equal(reference.url,report.result.observed.url);assert.equal(reference.byteLength,downloadPayload.length)
    assert.deepEqual(await readFile(join(workspacePath,path)),downloadPayload)
    await openActivityTimeline(probe)
    await waitFor('nonempty actual download operation timeline',()=>probe.cdp.evaluate('document.querySelectorAll(".browser-rsi-timeline__step").length>0'))
    await click(probe.cdp,`${selectors('.browser-rsi-timeline__step > button')}.slice(-1)`)
    for(const [size,width,height] of [['normal',1440,900],['narrow',980,700]]){
      await resize(probe,width,height);await capture(probe,`${size}-${path}-completed`)
    }
    await resize(probe,1440,900)
    await click(probe.cdp,selectors('[aria-label="Close browser activity timeline"]'))
    const readCode=`return await readDownload(${JSON.stringify(reference)},{offset:1,maxBytes:4});`
    const read=name==='Navigation attachment'?await runBrowser(browserId,readCode):await probe.cdp.evaluate(`window.agentmux.browser.runScript(${JSON.stringify(browserId)},${JSON.stringify(readCode)},${JSON.stringify(operator)})`)
    assert.equal(read.outcome.kind,'completed',JSON.stringify(read.outcome));assert.deepEqual(Buffer.from(read.result.data,'base64'),downloadPayload.subarray(1,5))
    assert.equal(read.result.offset,1);assert.equal(read.result.returnedBytes,4);assert.equal(read.result.totalBytes,downloadPayload.length)
    assert.deepEqual(read.result.reference,reference)
    results.push({trigger:name,operation:report.runOperation,reference,publicToolRead:read.result})
  }
  const entries=await probe.cdp.evaluate(`window.agentmux.files.readDirectory(${JSON.stringify(workspaceId)},'.')`)
  assert.ok(entries.length>0);for(const path of ['attribute.bin','attachment.bin'])assert.ok(entries.some(entry=>entry.name===path&&!entry.isDirectory))
  receipt.downloads={complete:results,workspaceEntries:entries,requests:downloadRequests,payloadSha256:digest(downloadPayload)}
}

async function reviewUploads(probe,browserId,pageUrl) {
  phase='native-upload-filelists-through-public-control'
  const binary=Buffer.from([0,255,128,13,10,1]),text=Buffer.from('hello')
  await writeFile(join(workspacePath,'upload.bin'),binary);await writeFile(join(workspacePath,'second.txt'),text)
  const fileLists=()=>nativePageScript(probe,`(async()=>{const roots=Array.from(document.querySelectorAll('input[type=file]')),frame=document.querySelector('iframe[title="Upload frame"]'),embedded=Array.from(frame?.contentDocument?.querySelectorAll('input[type=file]')??[]);if(roots.length!==2||embedded.length!==1)throw new Error('Expected two root and one embedded native file inputs');return await Promise.all([...roots,...embedded].map(async input=>({name:input.getAttribute('aria-label'),files:await Promise.all(Array.from(input.files).map(async file=>({name:file.name,size:file.size,bytes:Array.from(new Uint8Array(await file.arrayBuffer()))})))})))})()`,pageUrl)
  const reports=[]
  for(const [label,paths] of [['Single file',['upload.bin']],['Multiple files',['upload.bin','second.txt']],['Frame file',['upload.bin']]]) {
    const code=`const page=await snapshot({scope:'page',maxNodes:80});const targets=page.nodes.filter(node=>node.name===${JSON.stringify(label)});if(targets.length!==1)throw new Error('Expected exactly one observed file input');return {page:{url:page.url,navigationId:page.navigationId},targetFrameId:targets[0].frameId,upload:await uploadFiles(targets[0].ref,${JSON.stringify(paths)})};`
    const report=await runBrowser(browserId,code);assert.equal(report.outcome.kind,'completed',JSON.stringify(report.outcome))
    const upload=report.result.upload
    assert.equal(upload.kind,'browser-upload-files');assert.equal(upload.workspaceId,workspaceId);assert.equal(upload.browserId,browserId)
    assert.equal(upload.operationId,report.runOperation.id);assert.equal(upload.navigationId,report.result.page.navigationId)
    assert.deepEqual(upload.files.map(file=>file.path),paths);assert.equal(upload.byteLength,paths.length===1?binary.length:binary.length+text.length)
    assert.ok(report.result.targetFrameId,'The public snapshot must observe the actual target frame')
    if(label==='Frame file')assert.notEqual(report.result.targetFrameId,reports[0].report.result.targetFrameId,'The embedded upload must use its own actual frame identity')
    assert.ok(!JSON.stringify(upload).includes(workspacePath),'The public upload receipt must not expose native absolute paths')
    const lists=await fileLists();assert.equal(lists.length,3)
    const selected=lists.find(input=>input.name===label);assert.ok(selected)
    assert.deepEqual(selected.files,paths.map(path=>({name:path,size:path==='upload.bin'?binary.length:text.length,bytes:Array.from(path==='upload.bin'?binary:text)})))
    reports.push({label,report,fileLists:lists})
  }
  await writeFile(join(workspacePath,'upload.bin'),'changed after native assignment')
  const retained=await fileLists();assert.equal(retained.length,3)
  for(const input of retained)assert.deepEqual(input.files[0].bytes,Array.from(binary),'The native FileList must retain the pinned original bytes')
  await openActivityTimeline(probe)
  await waitFor('the nonempty actual upload evidence step',()=>probe.cdp.evaluate('document.querySelectorAll(".browser-rsi-timeline__step").length>0'))
  await click(probe.cdp,`${selectors('.browser-rsi-timeline__step > button')}.slice(-1)`)
  await capture(probe,'normal-upload-evidence','operations',pageUrl)
  await click(probe.cdp,selectors('[aria-label="Close browser activity timeline"]'))
  receipt.uploads={reports,retainedFileLists:retained,physicalDeviceTested:false}
}

async function recoverUploads(probe,browserId,pageUrl) {
  const lists=await nativePageScript(probe,'[...document.querySelectorAll("input[type=file]"),...(document.querySelector(\'iframe[title="Upload frame"]\')?.contentDocument?.querySelectorAll("input[type=file]")??[])].map(input=>({name:input.getAttribute("aria-label"),count:input.files.length}))',pageUrl)
  assert.deepEqual(lists,[{name:'Single file',count:0},{name:'Multiple files',count:0},{name:'Frame file',count:0}],'Ordinary restart must not replay uploads into root or embedded documents')
  const operations=await probe.cdp.evaluate('window.agentmux.browser.listOperationHistory()')
  assert.ok(operations.length>0)
  for(const item of receipt.uploads.reports)assert.ok(operations.some(operation=>operation.id===item.report.runOperation.id&&operation.browserId===browserId),'The original upload observation must remain in the durable journal')
  receipt.uploads.restartedFileLists=lists;receipt.uploads.complete=true
}
async function startUnfinishedDownload(probe,browserId) {
  phase='native-unfinished-download-before-ordinary-quit'
  const code="const page=await snapshot({scope:'page',maxNodes:40});const targets=page.nodes.filter(node=>node.role==='link'&&node.name==='Unfinished attachment');if(targets.length!==1)throw new Error('Expected one actual unfinished download ref');return await download(targets[0].ref,{path:'unfinished.bin',timeoutMs:120000});"
  const start=await probe.cdp.call('Runtime.evaluate',{expression:`globalThis.__privateUnfinishedDownload=window.agentmux.browser.runScript(${JSON.stringify(browserId)},${JSON.stringify(code)},{id:'private-browser-files',name:'Private Browser files'})`,awaitPromise:false})
  assert.equal(start.exceptionDetails,undefined)
  await waitFor('actual server-held attachment response',()=>downloadRequests.some(request=>request.path==='/unfinished.bin'))
  const ownedReceipt=await waitFor('durable unfinished receipt from the actual Main owner',async()=>{
    const directory=join(userData,'browser-downloads')
    try{
      for(const name of await readdir(directory)){
        if(!name.endsWith('.json'))continue
        const record=JSON.parse(await readFile(join(directory,name),'utf8'))
        if(record.receipt?.browserId===browserId&&record.receipt.path==='unfinished.bin')return record.receipt
      }
    }catch(error){if(error.code!=='ENOENT')throw error}
    return null
  })
  await waitFor('actual pending download operation visible in its split',()=>probe.cdp.evaluate(`Array.from(document.querySelectorAll('.browser-operation-status')).map(element=>element.dataset.operationId).includes(${JSON.stringify(ownedReceipt.operationId)})`))
  assert.equal(ownedReceipt.workspaceId,workspaceId);assert.equal(ownedReceipt.browserId,browserId)
  assert.notEqual(ownedReceipt.status,'completed');assert.equal(ownedReceipt.reference,undefined)
  await assert.rejects(readFile(join(workspacePath,'unfinished.bin')),{code:'ENOENT'})
  receipt.downloads.unfinishedBeforeQuit=ownedReceipt
}
async function recoverDownloads(probe,browserId) {
  phase='native-download-file-read-after-ordinary-restart'
  for(const completed of receipt.downloads.complete){
    const code=`return await readDownload(${JSON.stringify(completed.reference)},{offset:0,maxBytes:64});`
    const report=await probe.cdp.evaluate(`window.agentmux.browser.runScript(${JSON.stringify(browserId)},${JSON.stringify(code)},{id:'private-browser-files',name:'Private Browser files'})`)
    assert.equal(report.outcome.kind,'completed',JSON.stringify(report.outcome));assert.deepEqual(Buffer.from(report.result.data,'base64'),downloadPayload)
    assert.deepEqual(report.result.reference,completed.reference)
    completed.afterRestartPublicToolRead=report.result
  }
  const before=receipt.downloads.unfinishedBeforeQuit
  const record=JSON.parse(await readFile(join(userData,'browser-downloads',`${before.id}.json`),'utf8')).receipt
  assert.ok(['failed','cancelled'].includes(record.status));assert.equal(record.reference,undefined)
  await assert.rejects(readFile(join(workspacePath,'unfinished.bin')),{code:'ENOENT'})
  const forged={...receipt.downloads.complete[0].reference,id:before.id,path:'unfinished.bin',operationId:before.operationId}
  const rejection=await probe.cdp.evaluate(`window.agentmux.browser.runScript(${JSON.stringify(browserId)},${JSON.stringify(`return await readDownload(${JSON.stringify(forged)});`)})`)
  assert.notEqual(rejection.outcome.kind,'completed')
  receipt.downloads.unfinishedAfterRestart={receipt:record,publicToolRejected:rejection.outcome}
}
async function consumeNativeProof(indexPath) {
  const indexBytes=await readFile(resolve(repositoryRoot,indexPath))
  const index=JSON.parse(indexBytes)
  assert.equal(index.schema,'agentmux.browser-native-proof-index.v1')
  const name=localRecoveryCase?`local-recovery:${localRecoveryKind}`:receipt.case??'default'
  const proof=index.cases[name]
  assert.ok(proof,'Explicit Native proof index must contain this exact scenario')
  const bytes=await readFile(resolve(repositoryRoot,proof.receipt.path))
  assert.equal(digest(bytes),proof.receipt.sha256,'Original Native receipt bytes changed')
  const original=JSON.parse(bytes)
  assert.equal(proof.candidate.commit,(await exec('git',['rev-parse','HEAD'],{cwd:repositoryRoot})).stdout.trim(),'Native proof belongs to another current source commit')
  assert.deepEqual(original.identityBefore,await identity(),'Native proof belongs to different current Source or built bytes')
  const validated=await validateNativeReceipt({receipt:original,candidate:proof.candidate,frames:proof.frames,
    readArtifact:reference=>readFile(resolve(repositoryRoot,reference.path))})
  assert.equal(validated.name,name,'Native proof belongs to another scenario')
  assert.deepEqual(await readFile(resolve(repositoryRoot,indexPath)),indexBytes,'Native proof index changed during consumption')
  await writeFile(lastReceiptPath(),bytes)
  process.stdout.write(JSON.stringify({passed:true,completeGate:true,consumedOriginalNativeReceipt:proof.receipt.path})+'\n')
}
function lastReceiptPath() {
  if(zoomCase)return join(repositoryRoot,'.tmp/browser-zoom-restart-last.json')
  if(collaborationCase)return collaborationReceipt
  if(taskDataCase)return join(repositoryRoot,'.tmp/browser-task-data-outcomes-last.json')
  if(dailyCase)return join(repositoryRoot,'.tmp/browser-daily-workface-last.json')
  return join(repositoryRoot,'.tmp',privateCase?(privateCrash?'browser-private-crash-restart-last.json':'browser-private-restart-last.json'):localRecoveryCase?`browser-local-recovery-${localRecoveryKind}-last.json`:framesCase?'browser-frame-observation-last.json':taskDownloadCase?'browser-task-outcome-download-last.json':downloadCase?'browser-files-download-last.json':uploadCase?'browser-files-upload-last.json':demonstrationCase?'browser-demonstration-last.json':overlayCase?'browser-overlay-last.json':taskAssetsCase?'browser-task-assets-last.json':browserToolsCase?'browser-tools-last.json':structuredCase?'browser-structured-output-last.json':outcomeCase?'browser-outcome-last.json':continuityCase?'browser-continuity-last.json':'browser-recovery-restart-last.json')
}
if(process.env.AGENTMUX_BROWSER_NATIVE_PROOF_INDEX) {
  try { await consumeNativeProof(process.env.AGENTMUX_BROWSER_NATIVE_PROOF_INDEX) }
  finally { await rm(root,{recursive:true,force:true});await rm(captureDirectory,{recursive:true,force:true}) }
  process.exit(0)
}
try {
  const demonstration = demonstrationCase || taskAssetsCase ? await import('./browser-demonstration-probe-scenario.mjs') : null
  const overlay = overlayCase ? await import('./browser-overlay-probe-scenario.mjs') : null
  const taskAssets = taskAssetsCase ? await import('./browser-task-assets-probe-scenario.mjs') : null
  const taskDownload = taskDownloadCase ? await import('./browser-task-download-outcome-probe-scenario.mjs') : null
  const taskData = taskDataCase ? await import('./browser-task-data-outcomes-probe-scenario.mjs') : null
  const daily = dailyCase ? await import('./browser-daily-workface-probe-scenario.mjs') : null
  const dailyExtensions = dailyCase ? await import('./browser-daily-extension-hooks.mjs') : null
  dailySupport = dailyCase ? await import('./browser-daily-workface-support.mjs') : null
  const frames = framesCase ? await import('./browser-frame-probe-scenario.mjs') : null
  const localRecovery = localRecoveryCase ? await import('./browser-local-recovery-probe-scenario.mjs') : null
  const browserTools = browserToolsCase ? await import('./browser-tools-probe-scenario.mjs') : null
  const structured = structuredCase ? await import('./browser-structured-probe-scenario.mjs') : null
  const outcome = outcomeCase ? await import('./browser-outcome-probe-scenario.mjs') : null
  const continuity = continuityCase ? await import('./browser-continuity-probe-scenario.mjs') : null
  const zoom = zoomCase ? await import('./browser-zoom-probe-scenario.mjs') : null
  const privateScenario = privateCase ? await import('./browser-private-probe-scenario.mjs') : null
  const collaboration = collaborationCase ? await import('./browser-collaboration-probe-scenario.mjs') : null
  const cost = outcomeCase ? await import('./lib/browser-capability-cost-collector.mjs') : null
  const scenarioContext = (probe,browserId,pageUrl)=>({probe,browserId,pageUrl,urls,receipt,localRecoveryKind,click,selectors,waitFor,runBrowser,setPhase:value=>{phase=value},nativeFrameReady:actualPageUrl=>observeNativeFrameReady(probe,actualPageUrl),nativePageScript:(target,expression,actualPageUrl=pageUrl)=>nativePageScript(target,expression,actualPageUrl),resize,
    rpc,
    diagnoseTarget:process.argv.includes('--diagnose-demonstration-target'),
    capture:(probe,label,content,actualPageUrl=pageUrl)=>capture(probe,label,content??(demonstrationCase||taskAssetsCase||taskDownloadCase?'demonstration':overlayCase?'overlay':browserToolsCase?'page':structuredCase?'structured-output':'operations'),actualPageUrl),desktopRoot,userData,workspacePath,repositoryRoot,coreRoot})
  await Promise.all([mkdir(userData,{recursive:true}),mkdir(workspacePath,{recursive:true}),mkdir(codexHome,{recursive:true,mode:0o700}),mkdir(runtimeDirectory,{recursive:true}),...(collaborationCase || taskDataCase || dailyCase?[mkdir(join(root,'app-data'),{recursive:true})]:[])])
  receipt.identityBefore=await identity();receipt.sourceCommit=(await exec('git',['rev-parse','HEAD'],{cwd:qualificationRoot})).stdout.trim()
  if (collaborationCase) {
    const source = JSON.parse(await readFile(join(packageRoot, 'package-identity.json'), 'utf8'))
    assert.equal(source.sourceCommit, receipt.sourceCommit)
    assert.equal(source.sourceTree, (await exec('git', ['rev-parse', 'HEAD^{tree}'], { cwd: repositoryRoot })).stdout.trim())
    receipt.payloadIdentity = source
  }
  if (privateApp) receipt.verifierCommit=(await exec('git',['rev-parse','HEAD'],{cwd:repositoryRoot})).stdout.trim()
  server=createServer((request,response)=>{
    if(privateScenario?.handlePrivateRequest(request,response,receipt))return
    if(daily?.handleDailyRequest(request,response,receipt))return
    if(taskData?.handleTaskDataRequest(request,response,receipt))return
    if(localRecovery?.handleLocalRecoveryDisconnect(request,response,receipt))return
    if(continuity?.handleContinuityRequest(request,response,receipt))return
    if(taskDownload && request.url==='/task-completion.bin'){
      receipt.taskDownload??={requests:[]}
      // Observe actual durable owner facts at the real HTTP producer; never seed or edit them.
      void Promise.all(['browser-operation-journal.json','browser-task-assets.json'].map(name=>readFile(join(userData,name),'utf8').then(JSON.parse))).then(([journal,tasks])=>{
        const operation=journal.operations.find(item=>item.phase==='running'&&item.outcome?.registration.criteria.some(condition=>condition.kind==='download-readable'))
        assert.ok(operation,'The actual declaration must be durable before its transfer starts')
        const tuple=operation.outcome.registration.assetRun,run=tasks.runs.find(item=>item.id===tuple.runId)
        assert.ok(run&&run.operationIds.includes(operation.id)&&run.assetId===tuple.assetId&&run.version===tuple.version)
        assert.ok(tasks.selectedRuns.some(item=>item.browserId===run.browserId&&item.runId===run.id))
        receipt.taskDownload.requests.push({path:request.url,operationId:operation.id,assetRun:tuple,registeredBeforeProducer:true})
        response.writeHead(200,{'content-type':'application/octet-stream','content-length':taskDownload.taskDownloadPayload.length,'content-disposition':'attachment; filename="artifact.bin"'})
        response.end(taskDownload.taskDownloadPayload)
      }).catch(error=>{receipt.taskDownload.producerObservationFailure=error.message;response.writeHead(500);response.end('Producer registration unavailable')})
      return
    }
    if(uploadCase&&request.url==='/upload-frame'){
      response.writeHead(200,{'content-type':'text/html'});response.end('<!doctype html><input type="file" aria-label="Frame file">');return
    }
    if(downloadCase&&['/attribute.bin','/attachment.bin','/unfinished.bin'].includes(request.url)){
      downloadRequests.push({path:request.url,at:Date.now()})
      const headers={'content-type':'text/plain','content-length':request.url==='/unfinished.bin'?1024:downloadPayload.length,
        ...(request.url==='/attribute.bin'?{}:{'content-disposition':`attachment; filename="${request.url.slice(1)}"`})}
      response.writeHead(200,headers)
      if(request.url==='/unfinished.bin'){response.flushHeaders();response.write(downloadPayload.subarray(0,2));return}
      response.end(downloadPayload);return
    }
    response.writeHead(200,{'content-type':'text/html'});response.end('<!doctype html><html><head><title>Private Browser '+request.url+'</title></head><body><h1>Private recovery '+request.url.slice(1)+'</h1>'+
      (frames?frames.frameFixture(request.url,urls[0]):localRecovery?localRecovery.localRecoveryFixture:taskDownload?taskDownload.taskDownloadFixture:downloadCase?'<a download="attribute.bin" href="/attribute.bin">Download attribute</a><a href="/attachment.bin">Navigation attachment</a><a href="/unfinished.bin">Unfinished attachment</a>':uploadCase?'<input type="file" aria-label="Single file"><input type="file" multiple aria-label="Multiple files"><iframe title="Upload frame" src="/upload-frame"></iframe>':overlay?overlay.overlayFixture:browserTools?browserTools.browserToolsFixture:structured?structured.structuredFixture(request.url):outcome?outcome.outcomeFixture(request.url):demonstration?demonstration.demonstrationFixture:'')+'</body></html>')
  })
  await new Promise((done,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',done)})
  const address=server.address();assert.ok(address&&typeof address==='object');const urls=['a','b'].map(path=>`http://127.0.0.1:${address.port}/${path}`)
  let sourceConsumerMeasurements, privateTaskDataReference, extensionHooks
  if (dailyCase) {
    phase='prepare-daily-original-producers'
    privateTaskDataReference=await dailySupport.retainedPrivateTaskDataReference(repositoryRoot)
    sourceConsumerMeasurements=await dailySupport.prepareDailySourceConsumers({repositoryRoot,captureDirectory,receipt})
    const extensionEvidence=join(captureDirectory,'extension-source');await mkdir(extensionEvidence)
    dailyExtensionFixture=await dailyExtensions.prepareDailyExtensionFixture({repositoryRoot,privateHome,evidenceDirectory:extensionEvidence,pageUrl:urls[0]})
    assert.deepEqual(Object.keys(dailyExtensionFixture.environment),['NODE_EXTRA_CA_CERTS'])
    Object.assign(fixtureEnvironment,dailyExtensionFixture.environment)
    await dailySupport.retainDailyEvidence(receipt,join(extensionEvidence,'fixture-ca.pem'),'private-fixture-public-ca')
    extensionHooks=dailyExtensions.createDailyExtensionHooks({fixture:dailyExtensionFixture,
      confirmNativeReview:dailySupport.createDailyNativeReviewPort({receipt,captureDirectory})})
  }
  await writeFile(join(userData,'agentmux.config.json'),JSON.stringify({version:9,hosts:[{id:'local',kind:'local',label:'Private local'}],executors:dailyCase?daily.dailyProbeExecutors({coreRoot,codexHome,privateHome}):collaborationCase || taskDataCase?{collaboration:{label:'Recovery collaborator',providerId:'codex',command:join(repositoryRoot,'packages/core/test/fixtures/fake-codex-cli.mjs'),args:[],injectAgentMuxGuide:false,env:{CODEX_HOME:codexHome,AGENTMUX_FAKE_READY_MODE:'working-until-resume',AGENTMUX_FAKE_NATIVE_RECORD:'1',AGENTMUX_FAKE_NATIVE_RECORD_DIRECTORY:join(codexHome,'sessions'),AGENTMUX_FAKE_NATIVE_PRESERVE:'1',AGENTMUX_FAKE_NATIVE_CONTEXT:'Original retained Browser collaboration conversation'}}}:{},workspaces:[{id:workspaceId,name:workspaceName,hostId:'local',path:workspacePath,kind:'folder'}],appearance:{terminalTheme:'graphite'},browser:{agentAutomation:true,agentControl:{showDiscussion:false},toolbar:{selectElement:true,screenshot:true,devTools:true,viewport:true,saveBookmark:true,more:true}},notifications:{mode:'off'}}))
  if(dailyCase){
    receipt.dailyUserFocusBefore=await dailySupport.readDailyForegroundApplication()
    assert.equal(receipt.dailyUserFocusBefore.activationPolicy,0,'The real GUI fixture needs an ordinary user desktop; no private App was launched.')
    assert.notEqual(receipt.dailyUserFocusBefore.bundleId,'com.apple.loginwindow','The foreground authentication/system app is retained; no private App was launched.')
  }
  first=await launch('first');phase='create-actual-browser-split'
  if(collaboration){
    await collaboration.reviewCollaboration({...scenarioContext(first,null,urls[0]),workspaceId,runtimeDirectory,privateHome,state,launch,normalQuit,
      retainSecond:probe=>{second=probe}})
  } else if(daily) {
    await daily.reviewDailyWorkface({...scenarioContext(first,null,urls[0]),workspaceId,runtimeDirectory,privateHome,state,launch,normalQuit,
      contextFor:scenarioContext,retainSecond:probe=>{second=probe},extensionHooks,sourceConsumerMeasurements,privateTaskDataReference,
      fixtureTlsEnvironment:dailyExtensionFixture.environment})
  } else if(taskData) {
    await taskData.reviewTaskDataOutcomes({...scenarioContext(first,null,urls[0]),workspaceId,runtimeDirectory,privateHome,state,launch,normalQuit,
      retainSecond:probe=>{second=probe}})
  } else if(privateScenario) {
    await privateScenario.reviewPrivate({ ...scenarioContext(first,null,urls[0]), privateCrash, privateVisual, workspaceId, runtimeDirectory, privateHome,
      state, launch, normalQuit,
      retainSecond: probe => {second=probe},
      crash: async probe => {await signalOwnedProbeProcess(probe.child.pid,root,'SIGKILL');await waitFor('exact crashed private process exits',()=>probe.child.signalCode!==null||probe.child.exitCode!==null);return {exitCode:probe.child.exitCode,signal:probe.child.signalCode}} })
  } else if(zoom) {
    await zoom.runZoom({...scenarioContext(first,null,urls[0]),launch,normalQuit,openBrowser,retainSecond:probe=>{second=probe}})
  } else if(continuity) {
    await continuity.runContinuity({...scenarioContext(first,null,urls[0]),launch,normalQuit,retainSecond:probe=>{second=probe}})
  } else {
  await click(first.cdp,selectors(`.project-rail-row[data-workspace-id="${workspaceId}"]`))
  await click(first.cdp,selectors('[aria-label="Search: search and manage browsers"]'))
  if(browserTools) {
    await click(first.cdp,selectors('[aria-label="Search or enter a web address"]'))
    await first.cdp.call('Input.insertText',{text:urls[0]})
    await click(first.cdp,selectors('[aria-label="Search or open page"]'))
    receipt.browserTools={queryOpenedInCurrentWorkspace:true}
  } else await click(first.cdp,selectors('[aria-label="New Browser"]'))
  const initial=await waitFor('actual UI-created Browser Region',async()=>{const s=await state(first.cdp);if(!s)return null;return Object.values(s.tabs).flatMap(tab=>Object.values(tab.regions).map(surface=>({tab,surface}))).find(x=>x.surface.kind==='browser'&&x.surface.workspaceId===workspaceId)})
  if(browserTools)assert.equal(initial.surface.url,urls[0],'Search creates the observed URL in the explicit current Workspace')
  else await first.cdp.evaluate(`window.agentmux.browser.navigate(${JSON.stringify(initial.surface.browserId)},${JSON.stringify(urls[0])})`)
  await waitFor('actual first page before visual operation',()=>nativePages(first,[urls[0]]))
  // Observe genuine readiness; do not override the product's overlay/focus visibility decisions.
  await observeNativeFrameReady(first,urls[0])
  receipt.visual.beforeOperation=await first.main.evaluate(`(() => {const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${JSON.stringify(join(desktopRoot,'package.json'))})('electron');const win=BrowserWindow.getAllWindows()[0];return {window:{visible:win.isVisible(),minimized:win.isMinimized(),bounds:win.getBounds()},views:win.contentView.children.filter(v=>v.webContents).map(v=>({url:v.webContents.getURL(),visible:v.getVisible(),bounds:v.getBounds(),loading:v.webContents.isLoading()}))};})()`)
  phase = `first-process-${receipt.case ?? 'operation'}-scenario`
  if(downloadCase)await reviewDownloads(first,initial.surface.browserId)
  else if(taskDownload)await taskDownload.reviewTaskDownloadOutcome(scenarioContext(first,initial.surface.browserId,urls[0]))
  else if(localRecovery)await localRecovery.reviewLocalRecovery(scenarioContext(first,initial.surface.browserId,urls[0]))
  else if(frames)await frames.reviewFrameObservation(scenarioContext(first,initial.surface.browserId,urls[0]))
  else if(uploadCase)await reviewUploads(first,initial.surface.browserId,urls[0])
  else if(browserTools)await browserTools.reviewBrowserTools(scenarioContext(first,initial.surface.browserId,urls[0]))
  else if(structured)await structured.reviewStructuredOutput(scenarioContext(first,initial.surface.browserId,urls[0]))
  else if(outcome)await outcome.reviewBrowserOutcome(scenarioContext(first,initial.surface.browserId,urls[0]))
  else if(taskAssets)await taskAssets.reviewTaskAssets(scenarioContext(first,initial.surface.browserId,urls[0]))
  else if(demonstration)await demonstration.reviewDemonstration(scenarioContext(first,initial.surface.browserId,urls[0]))
  else if(overlay)await overlay.reviewOverlay(scenarioContext(first,initial.surface.browserId,urls[0]))
  else{
    await reviewOperationStates(first,initial.surface.browserId,urls[0])
    receipt.visual.operations=await reviewOperationRows(first,initial.surface.browserId)
  }
  const sibling=await openBrowser(urls[1],{kind:'split',direction:'right',region:{kind:'region',regionId:initial.surface.regionId}})
  await rpc.call('space.focus',{target:{kind:'region',regionId:initial.surface.regionId}})
  const regions=localRecoveryCase?(await waitFor('both actual durable Browser projections',async()=>{const value=await state(first.cdp),tab=value?.tabs[initial.tab.id];if(!tab)return null;const actual=[initial.surface.regionId,sibling.regionId].map(id=>tab.regions[id]);return actual.every(region=>region?.kind==='browser')?actual:null})).map(({browserId,regionId,url,title})=>({browserId,regionId,url,title})):null
  const pages=localRecoveryCase?await nativeRegionPages(first,regions):await nativePages(first,urls)
  const expected={tabId:initial.tab.id,focus:initial.surface.regionId,regions:regions??[{browserId:initial.surface.browserId,regionId:initial.surface.regionId,url:urls[0],title:pages[0].title},{browserId:sibling.browserId,regionId:sibling.regionId,url:urls[1],title:pages[1].title}]}
  const before=await actualWorkbench(first,expected)
  if(downloadCase)await startUnfinishedDownload(first,initial.surface.browserId)
  if(demonstrationCase)await demonstration.startInterruptedDemonstration(scenarioContext(first,initial.surface.browserId,urls[0]))
  if(outcome)await outcome.observeMinimumBrowserOutcome(scenarioContext(first,initial.surface.browserId,urls[0]))
  if(cost) {
    // One explicit sibling read supplies a real unrelated journal cursor before the observation window.
    const baseline=await runBrowser(sibling.browserId,'return await snapshot({scope:"page",maxNodes:40});')
    assert.equal(baseline.outcome.kind,'completed')
    receipt.capabilityMeasurementBaseline=baseline
    receipt.capabilityMeasurements=await cost.collectBrowserCapabilityMeasurements(scenarioContext(first,initial.surface.browserId,urls[0]),{
      relatedOperationId:receipt.browserOutcome.initial.id,siblingBrowserId:sibling.browserId})
  }
  // The ordinary product quit path itself is the acceptance boundary. No manual flush or seed.
  if(browserTools)await browserTools.prepareSearchRestart(scenarioContext(first,initial.surface.browserId,urls[0]))
  receipt.firstUi={expected,pages,...before};receipt.firstExit=await normalQuit(first)
  second=await launch('second');phase='actual-second-process-recovery'
  if(browserTools)await browserTools.restoreSearchRestart(scenarioContext(second,initial.surface.browserId,urls[0]))
  const after=await actualWorkbench(second,expected), restoredPages=localRecoveryCase?await nativeRegionPages(second,expected.regions):await nativePages(second,urls)

  assert.deepEqual(after.restored,before.restored)
  const ensure=await second.cdp.evaluate(`window.agentmux.browser.create(${JSON.stringify(expected.regions[0].browserId)},'http://127.0.0.1:1/stale')`)
  assert.equal(ensure.id,expected.regions[0].browserId);assert.equal(ensure.url,expected.regions[0].url);if(!localRecoveryCase)assert.equal(ensure.error,null)
  const pagesAfterEnsure=localRecoveryCase?await nativeRegionPages(second,expected.regions):await nativePages(second,urls);assert.deepEqual(pagesAfterEnsure,restoredPages)
  phase = `second-process-${receipt.case ?? 'operation'}-scenario`
  if(downloadCase)await recoverDownloads(second,expected.regions[0].browserId)
  if(uploadCase)await recoverUploads(second,expected.regions[0].browserId,urls[0])
  if(demonstrationCase)await demonstration.recoverDemonstration(scenarioContext(second,expected.regions[0].browserId,urls[0]))
  if(taskAssets)await taskAssets.recoverTaskAssets(scenarioContext(second,expected.regions[0].browserId,urls[0]))
  if(taskDownload)await taskDownload.recoverTaskDownloadOutcome(scenarioContext(second,expected.regions[0].browserId,urls[0]))
  if(localRecovery)await localRecovery.recoverLocalRecovery(scenarioContext(second,expected.regions[0].browserId,urls[0]))
  if(frames)await frames.recoverFrameObservation(scenarioContext(second,expected.regions[0].browserId,urls[0]))
  if(browserTools)await browserTools.recoverBrowserTools(scenarioContext(second,expected.regions[0].browserId,urls[0]))
  if(structured)await structured.recoverStructuredOutput(scenarioContext(second,expected.regions[0].browserId,urls[0]))
  if(outcome)await outcome.recoverBrowserOutcome(scenarioContext(second,expected.regions[0].browserId,urls[0]))
  if(overlay)await overlay.recoverOverlay(scenarioContext(second,expected.regions[0].browserId,urls[0]))
  receipt.secondUi={...after,pages:restoredPages,ensure};receipt.secondExit=await normalQuit(second)
  }
  receipt.identityAfter=await identity();assert.deepEqual(receipt.identityAfter,receipt.identityBefore)
  receipt.completeGate=true
} catch(error) {
  failure={phase,name:error.name,code:error.code??null,message:error.message,stack:error.stack,...(error.privateCdp ? { privateCdp: error.privateCdp } : {})};const active=second??first
  if(active&&active.child.exitCode===null&&active.child.signalCode===null){try{receipt.failureWorkbench=dailyCase?await active.cdp.evaluate('window.agentmux.spatial.read()'):await state(active.cdp);receipt.failureDom=await active.cdp.evaluate('document.body.innerText.slice(-5000)')}catch(error){receipt.diagnosticError=error.message}}
  if(dailyCase&&active)receipt.failureStderr=active.stderrSnapshot?.()
  if(collaborationCase||dailyCase){
    receipt.failureOwnerLogs={}
    for(const name of ['agentmux-host.log','crash-log.ndjson'])try{receipt.failureOwnerLogs[name]=(await readFile(join(userData,name),'utf8')).slice(-32768)}catch(error){receipt.failureOwnerLogs[name]={code:error.code??null}}
  }
} finally {
  if(ownedResourcePending)await ownedResourcePending
  if(dailyCase&&dailySupport)await sampleOwnedResources('before-private-shutdown')
  const errors=[]
  try{await rpc.dispose()}catch(error){errors.push(error.message)}
  if(dailyCase&&receipt.dailyUserFocusBefore){
    try{receipt.dailyUserFocusReturn=await dailySupport.restoreDailyForegroundApplication(receipt.dailyUserFocusBefore,[...launchedProbes].map(probe=>probe.child.pid))}
    catch(error){receipt.dailyUserFocusReturn={outcome:'unconfirmed',code:error.code??null,message:error.message}}
  }
  for(const probe of [...launchedProbes].reverse()){if(probe.child.exitCode===null&&probe.child.signalCode===null){try{await normalQuit(probe)}catch(error){errors.push(error.message)}}}
  for(const connection of connections){try{connection.close()}catch(error){errors.push(error.message)}}
  // launchd restarts the private Host after every exit, so its job leaves before the owned processes are reaped.
  // bootout returns while that Host is still exiting, and the job stays listed until it has.
  try{if(await macosHostServiceRegistration(privateService))await exec('/bin/launchctl',['bootout',privateService.target],{timeout:10_000})
    for(const deadline=Date.now()+10_000;await macosHostServiceRegistration(privateService);await delay(200))if(Date.now()>deadline)throw new Error('The private Host job is still registered with launchd')}catch(error){errors.push(error.message)}
  const ownedCleanup=await cleanupOwnedProbes(root)
  const nativeObservers=dailyCase?await cleanupOwnedProbes(captureDirectory):null
  if(nativeObservers){
    errors.push(...nativeObservers.errors)
    try{await dailySupport.retainDailyNativeObserverEvidence(receipt,captureDirectory)}catch(error){errors.push(error.message)}
  }
  const cleanupObservations=privateCase&&ownedCleanup.remaining?.length===0?ownedCleanup.errors:[]
  if(!privateCase||ownedCleanup.remaining?.length!==0)errors.push(...ownedCleanup.errors)
  const remaining=ownedCleanup.remaining
  try{if(server){server.closeAllConnections();await new Promise((done,fail)=>server.close(error=>error?fail(error):done()))}}catch(error){errors.push(error.message)}
  if(dailyExtensionFixture){
    try{await dailyExtensionFixture.close();receipt.dailyExtensionFixture={sourceIdentity:dailyExtensionFixture.sourceIdentity,requests:dailyExtensionFixture.requests}
      for(const artifact of dailyExtensionFixture.artifacts)await dailySupport.retainDailyEvidence(receipt,artifact.file,artifact.kind)
    }catch(error){errors.push(error.message)}
  }
  receipt.cleanup={remaining:remaining??null,errors,...(nativeObservers?{nativeObservers}:{}),...(cleanupObservations.length?{observations:cleanupObservations}:{}),privateProcessesReaped:errors.length===0&&remaining?.length===0&&(!nativeObservers||nativeObservers.remaining?.length===0),temporaryRootRemoved:false}
  if(dailyCase&&dailySupport)await sampleOwnedResources('before-owned-root-removal')
  if(receipt.cleanup.privateProcessesReaped){try{await rm(root,{recursive:true,force:true});receipt.cleanup.temporaryRootRemoved=true}catch(error){errors.push(error.message)}}
  if(dailyCase){
    try{receipt.dailyUserFocusFinal=await dailySupport.readDailyForegroundApplication()}catch(error){receipt.dailyUserFocusFinal={outcome:'unconfirmed',message:error.message}}
    try{const file=join(captureDirectory,'user-app-focus.json');await writeFile(file,JSON.stringify({before:receipt.dailyUserFocusBefore,return:receipt.dailyUserFocusReturn,final:receipt.dailyUserFocusFinal},null,2)+'\n');await dailySupport.retainDailyEvidence(receipt,file,'original-app-level-focus')}
    catch(error){receipt.dailyUserFocusEvidenceError={code:error.code??null,message:error.message}}
  }
  if(errors.length&&!failure)failure={phase:'cleanup',message:errors.join('; ')}
}
receipt.passed=!failure&&receipt.completeGate;receipt.failure=failure??null
await mkdir(join(repositoryRoot,'.tmp'),{recursive:true})
try{await writeFile(lastReceiptPath(),JSON.stringify(receipt,null,2)+'\n')}
catch(error){
  // The existing stdout pipe is emergency evidence only, never a second Store
  // or an accepted receipt. Other legacy case receipts keep their original boundary.
  // Only this private daily fixture receipt has the reviewed stdout boundary.
  if(dailyCase){
    try{await new Promise((done,fail)=>process.stdout.write(JSON.stringify({receiptUnpersisted:true,writeFailure:{code:error.code??null,message:error.message},receipt})+'\n',outputError=>outputError?fail(outputError):done()))}
    catch(outputError){error.emergencyOutputError={code:outputError.code??null,message:outputError.message}}
  }
  throw error
}
process.stdout.write(JSON.stringify({passed:receipt.passed,completeGate:receipt.completeGate,failure:receipt.failure,cleanup:receipt.cleanup})+'\n')
process.exitCode=receipt.passed?0:1
