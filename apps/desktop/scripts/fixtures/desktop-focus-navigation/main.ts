import { seedStoredDemand } from '../../../../../test/fixtures/stored-demand.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createHostMoteMainReader } from '../../../../host/src/mote-dialogue'
import { MOTE_QUICK_MODE_PATH, serializeMoteQuickMode } from '../../../../host/src/mote-quick-mode'
import { scratchTopicIdentityPath, scratchTopicLogicalPath } from '../../../../host/src/mote-topic-model'
import fs from 'node:fs/promises'
import path from 'node:path'
import { execFile as execFileCallback } from 'node:child_process'
import { promisify } from 'node:util'
import { app, BrowserWindow, ipcMain } from 'electron'
import { AgentMuxClient, AgentMuxControlServer, AgentMuxFileAgentSessionStore, defaultCtxmuxStateDirectory } from '@agentmux/core'
import { AgentMuxSpatialStateStore, type AgentMuxSpatialCommit } from '@agentmux/core/spatial-state'
import { agentMuxCliMatch } from '../../../../../packages/core/src/agentmux-cli-commands'
import { openDemandStore } from '@agentmux/demand'
import { RuntimeController } from '../../../src/main/runtime-controller'
import { DesktopControlIpcBridge } from '../../../src/main/control-ipc-bridge'
import { inspectDesktopClient } from '../../../src/main/client-observation'
import { observeLegacyChromiumStorage } from '../../../test/helpers/legacy-chromium-storage-observation'
import { parseDesktopClientObservation } from '../../../src/shared/client-observation'
import { ConfigOwner } from '../../../src/main/config-owner'
import { WorktreeService } from '../../../src/main/worktree-service'
import { registerWorkspace } from '../../../src/main/settings-workspace-add-control'
import { createSpaceZoneResource } from '../../../src/main/space-zone-resources'
import { ScratchTopics } from '../../../src/main/scratch-topics'
import { PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { AppConfig } from '../../../src/shared/contracts'

const execFile = promisify(execFileCallback)
const [html, privateRoot, phase, preload, evidence, nodeExecutable, cliPath, sourceCommit, sourceTree, rendererId, identityJson] = process.argv.slice(2)
assert.ok(privateRoot && path.isAbsolute(privateRoot), 'The Focus spatial fixture requires its explicit private root')
process.env.AGENTMUX_RUNTIME_DIRECTORY = path.join(privateRoot, 'runtime')
process.env.AGENTMUX_STATE_DIRECTORY = path.join(privateRoot, 'runtime', 'state')
process.env.AGENTMUX_SPATIAL_STATE_STORE = path.join(privateRoot, 'runtime', 'state', 'spatial-state.json')
process.env.AGENTMUX_MESSAGE_QUEUE_PATH = path.join(privateRoot, 'messages.ndjson')
const configFile = path.join(privateRoot, 'config.json')
const initialConfig: AppConfig = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Private proof' }],
  executors: { fixture: { label: 'Private fixture', providerId: 'codex', command: nodeExecutable,
    args: [path.join(privateRoot, 'fake-codex-cli.mjs')], env: {
      CODEX_HOME: path.join(privateRoot, 'codex-private'), AGENTMUX_FAKE_READY_MODE: 'before',
      AGENTMUX_FAKE_NATIVE_RECORD: '1', AGENTMUX_FAKE_NATIVE_PRESERVE: '1',
      AGENTMUX_FAKE_NATIVE_RECORD_DIRECTORY: path.join(privateRoot, 'codex-private', 'sessions')
    }, injectAgentMuxGuide: false } },
  workspaces: [
    { id: 'source', hostId: 'local', name: 'Source project', path: path.join(privateRoot, 'repo'), kind: 'folder' },
    { id: 'source-side', hostId: 'local', name: 'Side Zone', path: path.join(privateRoot, 'repo-side'), kind: 'worktree', repoPath: path.join(privateRoot, 'repo'), branch: 'side' },
    { id: 'target', hostId: 'local', name: 'Target directory', path: path.join(privateRoot, 'target'), kind: 'folder' },
    { id: 'empty', hostId: 'local', name: 'Empty directory', path: path.join(privateRoot, 'empty'), kind: 'folder' },
    { id: SCRATCH_WORKSPACE_ID, hostId: 'local', name: 'Topics', path: path.join(privateRoot, 'scratch'), kind: 'folder' }],
  appearance: { terminalTheme: 'graphite' }, browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } }
let config = phase === 'seed' ? initialConfig : JSON.parse(await fs.readFile(configFile, 'utf8')) as AppConfig
const store = new AgentMuxFileAgentSessionStore(path.join(privateRoot, 'agent-sessions.json'))
const spatialState = new AgentMuxSpatialStateStore(process.env.AGENTMUX_SPATIAL_STATE_STORE)
const topics = new ScratchTopics()
const demands = openDemandStore({ root: path.join(privateRoot, 'user-data', 'demands') })
const startupObservations: string[] = []
const runtime = new RuntimeController(store, async (host, sessions) => {
  assert.equal(host.id, 'local')
  const local = new AgentMuxClient({ store: sessions })
  // A slow activation keeps the same client and daemon under the phase watchdog.
  for (;;) {
    try { await local.connect(); return local }
    catch (error: any) {
      if (error?.code !== 'CTXMUX_STARTUP_PENDING') { await local.dispose(); throw error }
      startupObservations.push(error.message)
    }
  }
}, topics)
const configOwner = new ConfigOwner({ read: () => config,
  save: async next => { await fs.writeFile(configFile, JSON.stringify(next)); return next }, publish: next => { config = next } })
const worktrees = new WorktreeService(id => runtime.executionHost(id), { save: (next, before) => configOwner.edit(before, next) })
const calls: { operation: string; args: unknown[]; at: number }[] = []
const result: Record<string, any> = { schema: 'agentmux.desktop-focus-navigation.phase.v1', phase, pid: process.pid,
  startupObservations, profile: Object.fromEntries(['home', 'appData', 'userData', 'sessionData'].map(key => [key, app.getPath(key as any)])),
  candidate: { sourceCommit, sourceTree, rendererId }, passed: false, steps: [], cli: [], screenshots: [] }
const diagnosticOnly = process.env.AGENTMUX_FOCUS_PROOF_DIAGNOSTIC === 'delayed-input'
let coldDiagnosticActive = false
const coldMain: { kind: string; at: number; [key: string]: unknown }[] = []
const coldPoint = (kind: string, facts: Record<string, unknown> = {}) => {
  if (coldDiagnosticActive && coldMain.length < 256) coldMain.push({ kind, at: Date.now(), ...facts })
}
let win: BrowserWindow
let server: AgentMuxControlServer
const disposeSpatial = spatialState.subscribe(state => {
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('focus-proof:spatial-changed', state)
})
let finishing = false
let emptySnapshot = phase === 'empty-restore'
let canonicalReleased = phase !== 'empty-restore'
let releaseCanonical: (() => void) | undefined
const canonicalGate = phase === 'empty-restore' ? new Promise<void>(resolve => { releaseCanonical = resolve }) : null
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const client = () => (runtime as any).hosts.get('local').client
const scratch = () => config.workspaces.find(one => one.id === SCRATCH_WORKSPACE_ID)!
async function moteDocument() {
  const topic = await topics.read(scratch(), PMO_TEAMS_TOPIC_ID)
  assert.ok(topic)
  const logicalDirectory = scratchTopicLogicalPath(scratch(), topic)
  const zonePath = scratchTopicIdentityPath(scratch(), topic)
  const file = path.join(zonePath, MOTE_QUICK_MODE_PATH)
  assert.ok(logicalDirectory && file.startsWith(privateRoot + path.sep))
  return { file, zonePath, logicalDirectory, relative: path.join(logicalDirectory, MOTE_QUICK_MODE_PATH) }
}
const mainReader = createHostMoteMainReader({ configurationPath: configFile, spatial: spatialState,
  files: { async read(input: any) {
    assert.equal(input.path, MOTE_QUICK_MODE_PATH)
    const { file, zonePath, logicalDirectory, relative } = await moteDocument()
    const content = await fs.readFile(file, 'utf8')
    const revision = 'sha256:' + createHash('sha256').update(content).digest('hex')
    return { resource: { ...input.expectedResource, zoneId: input.zoneId, zonePath, logicalDirectory, path: relative },
      result: { status: 'read', document: { path: relative, content, revision } } }
  } } as any })

const bridge = new DesktopControlIpcBridge({ isAvailable: () => Boolean(win && !win.isDestroyed()),
  sendRequest: request => {
    coldPoint('main-control-send', { requestId: request.requestId, operation: request.operation })
    win.webContents.send('agentmux:control-request', request)
  },
  sendCancellation: cancellation => {
    coldPoint('main-control-cancel', { requestId: cancellation.requestId, code: cancellation.code })
    win.webContents.send('agentmux:control-cancel', cancellation)
  } })
ipcMain.on('control:response', (_event, response) => {
  const accepted = bridge.accept(response)
  coldPoint('main-control-accept', { requestId: response.requestId, ok: response.ok, accepted })
})
ipcMain.handle('focus-proof:request', async (_event, operation, ...args) => {
  calls.push({ operation, args, at: Date.now() })
  if (operation === 'topics' || operation === 'flush') coldPoint('main-boundary-request', { operation })
  switch (operation) {
    case 'setup': return { phase, config }
    case 'spatial-read': return spatialState.read()
    case 'spatial-retain-labels': return spatialState.retainDisplayLabels(args[0])
    case 'spatial-commit': return spatialState.commit(args[0] as AgentMuxSpatialCommit)
    case 'dialogue': {
      const main = await mainReader.readCurrentMoteMain(args[0])
      result.mainObservation = main
      return { main, links: [], incarnation: null, throughSequence: 0, next: null, coverage: 'linked-sources-only',
        sourceStatus: 'read', sourceIssue: null }
    }
    case 'providers': {
      // The private connector owns one local Core and has no hosted RPC route.
      const catalog = client().catalog()
      return args[0]?.observation ? { catalog, catalogsByHost: { local: catalog }, warnings: [] } : catalog
    }
    case 'topics': return topics.list(scratch())
    case 'demands': return demands.list()
    case 'ensure-topic': return args[1] === PMO_TEAMS_TOPIC_ID ? topics.ensureMote(scratch(), args[1]) : topics.ensure(scratch(), args[1])
    case 'ensure-mote': return topics.ensureMote(scratch(), args[1])
    case 'read-topic': return topics.read(scratch(), args[1])
    case 'detect': return runtime.detect(args[0], args[1], config)
    case 'create-resource': return createSpaceZoneResource(args[0], { config: () => config, topics: () => topics.list(scratch()),
      host: id => runtime.executionHost(id), worktrees, register: fields => registerWorkspace(fields, configOwner, id => runtime.executionHost(id)) })
    case 'launch-agent': return runtime.launchAgent(args[0], config)
    case 'launch-terminal': return runtime.launchTerminal(args[0], config)
    case 'creation': return runtime.agentCreation(args[0], args[1])
    case 'snapshot': {
      if (emptySnapshot) { emptySnapshot = false; result.emptySnapshotInjected = true; return { sessions: [], timelines: {}, recoveryCandidates: [] } }
      const actual = await runtime.snapshot(config)
      if (!canonicalReleased && canonicalGate) {
        result.canonicalSnapshotHeld = { agentSessionIds: actual.sessions.filter(one => one.kind === 'agent').map(one => one.id),
          runIds: actual.sessions.map(one => one.control.run.runId) }
        await canonicalGate
      }
      return actual
    }
    case 'recover': {
      const outcome = await runtime.recoverSession(args[0], config, args[1], args[2], args[3])
      result.recoveries ??= []
      result.recoveries.push({ operationId: args[2], kind: outcome.kind,
        control: 'session' in outcome ? outcome.session?.control : undefined })
      return outcome
    }
    case 'attach': return runtime.attachSession(win.webContents.id, args[0], args[1], config)
    case 'replay': return runtime.readSessionReplay(win.webContents.id, args[0], args[1])
    case 'detach': return runtime.detachSession(win.webContents.id, args[0])
    case 'resize': return runtime.resizeSessionAttachment(win.webContents.id, args[0], args[1], args[2])
    case 'write': return runtime.write(args[0], args[1], args[2])
    case 'paste': return runtime.paste(args[0], args[1], args[2])
    case 'respond': return runtime.respondInteraction(args[0], args[1])
    case 'submit': return runtime.submitPrompt(args[0], args[1], args[2], args[3], undefined, args[4], args[5])
    case 'resolve': return runtime.resolveSession(args[0], config)
    case 'refresh': return runtime.refresh(args[0], config)
    case 'stop': return runtime.stopSession(args[0])
    case 'flush': win.webContents.session.flushStorageData(); return
    default: throw new Error(`Unsupported private boundary: ${operation}`)
  }
})
const state = () => win.webContents.executeJavaScript('window.focusProofState()')
const evaluate = (expression: string) => win.webContents.executeJavaScript(expression)
// Compare the durable selection, never the process-local entry token or its transient effects.
const floatingSelection = (value: any) => value && JSON.parse(JSON.stringify({
  open: value.open, preview: value.preview, targetTopicId: value.targetTopicId, targetTabId: value.targetTabId,
  targetAgent: value.targetAgent, reference: value.reference, groupSelection: value.groupSelection,
  agentTarget: value.agentTarget, conversationIntent: value.conversationIntent ?? 'main', railMode: value.railMode,
  size: value.size, focusChatTopicId: value.focusChatTopicId, inboxGroups: value.inboxGroups ?? [], linkedMotes: value.linkedMotes ?? []
}))
const durable = (value: any) => ({ tabs: value.tabs, layouts: value.layouts,
  activeWorkspaceId: value.activeWorkspaceId, mainSurface: value.mainSurface, selectedDemandId: value.selectedDemandId,
  workbenchSpaceSelection: value.workbenchSpaceSelection, agentComposerDrafts: value.agentComposerDrafts,
  agentFocus: value.agentFocus, viewModes: value.viewModes, floating: floatingSelection(value.floating) })
const until = async (expression: string, budget = 15000) => {
  const deadline = Date.now() + budget
  do { const value = await evaluate(expression); if (value) return value; await delay(35) } while (Date.now() < deadline)
  throw new Error(`Private condition did not settle: ${expression}`)
}
async function recordStep(name: string, run: () => Promise<any>) {
  process.stderr.write(`focus-proof-step ${phase}:${name}\n`)
  const step: Record<string, any> = { name, startedAt: Date.now(), passed: false }
  result.steps.push(step)
  try { step.facts = await run(); step.passed = true; return step.facts }
  finally { step.finishedAt = Date.now(); await fs.writeFile(path.join(evidence, `${phase}-progress.json`), JSON.stringify(result, null, 2)) }
}
async function screenshot(name: string) {
  const filename = `${phase}-${name}.png`
  await fs.writeFile(path.join(evidence, filename), (await win.capturePage()).toPNG())
  const observed = await state()
  result.screenshots.push({ path: filename, selection: { mainSurface: observed.mainSurface, activeWorkspaceId: observed.activeWorkspaceId,
    goalId: observed.selectedDemandId, space: observed.workbenchSpaceSelection }, floating: observed.floating, caret: observed.caret })
}
async function cli(args: string[], expectedExit: number | 'surface' = 0) {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
  for (const name of ['AGENTMUX_ENV', 'AGENTMUX_AGENT_SESSION_ID', 'AGENTMUX_AGENT_CAPABILITY', 'AGENTMUX_RUN_ID',
    'AGENTMUX_WORKSPACE_ID', 'AGENTMUX_REGION_ID', 'AGENTMUX_TAB_ID', 'AGENTMUX_VIEW_ID']) delete env[name]
  env.AGENTMUX_AGENT_SESSION_STORE = path.join(privateRoot, 'agent-sessions.json')
  const startedAt = Date.now()
  coldPoint('main-cli-start')
  let stdout = '', stderr = '', exitCode = 0
  try { const output = await execFile(nodeExecutable, [cliPath, '--endpoint', `unix:${server.path}`, ...args], { env, timeout: args[0] === 'agent' && args[1] === 'open' ? 120000 : 25000, maxBuffer: 1024 * 1024 }); stdout = output.stdout; stderr = output.stderr }
  catch (error: any) { stdout = error.stdout ?? ''; stderr = error.stderr ?? ''; exitCode = typeof error.code === 'number' ? error.code : -1 }
  const lines = stdout.trim().split('\n')
  const entry: Record<string, any> = { args, stdout, stderr, exitCode, startedAt, finishedAt: Date.now() }
  coldPoint('main-cli-end', { exitCode })
  result.cli.push(entry)
  assert.equal(lines.length, 1, 'The public CLI returns one JSON receipt')
  const receipt = JSON.parse(lines[0])
  const cold = expectedExit === 'surface' && receipt.result?.presentation?.state === 'pending'
  assert.equal(exitCode, expectedExit === 'surface' ? Number(cold) : expectedExit, `${args.join(' ')}: ${stdout}\n${stderr}`)
  const match = agentMuxCliMatch(args)
  assert.ok(match, 'The invocation must belong to the original unique command registry')
  assert.ok(receipt && typeof receipt === 'object' && !Array.isArray(receipt))
  assert.deepEqual(Object.keys(receipt).sort(), ['ok', 'operation', 'result', ...(Object.hasOwn(receipt, 'operationId') ? ['operationId'] : [])].sort())
  assert.equal(receipt.operation, match.command.method)
  entry.receipt = receipt
  assert.equal(receipt.ok, true, stdout)
  return receipt.result as any
}
const lifecycle = (entries: typeof calls) => entries.filter(one => ['launch-agent', 'launch-terminal', 'stop', 'submit', 'write', 'paste', 'create-resource', 'recover', 'refresh', 'ensure-topic', 'ensure-mote', 'read-topic', 'detect'].includes(one.operation))
async function preservation(name: string, args: string[], presentation = 'main-visible') {
  return recordStep(name, async () => {
    const beforeCalls = calls.length, before = durable(await state())
    const surface = args[0] === 'app' && args[1] === 'focus'
    const receipt = await cli(args, surface ? 'surface' : presentation === 'main-visible' ? 0 : 1)
    let settled
    if (surface) {
      assert.equal(receipt.navigation.selection.surface, args[3])
      if (receipt.presentation.state === 'pending') {
        assert.equal(receipt.partial, true)
        assert.deepEqual(receipt.issues.map((one: any) => one.code), ['DESKTOP_PRESENTATION_PARTIAL'])
        // A cold React surface may commit after the command. Observe it without issuing a second focus.
        const deadline = Date.now() + 15_000
        do {
          settled = parseDesktopClientObservation((await cli(['app', 'inspect'])).observation).workbench.desktop
          assert.deepEqual(settled.selection, receipt.navigation.selection)
        } while (settled.presentation.state === 'pending' && Date.now() < deadline)
        assert.deepEqual(settled.input, receipt.input.after)
      }
    }
    const input = await evaluate('window.focusProofPreservedInput()')
    assert.ok(input.sameElement && input.sameView && input.sameAnchor && input.sameFocus && input.sameOffsets && input.sameValue,
      `Original Mote caret/View changed: ${JSON.stringify(input)}`)
    assert.deepEqual(input.events.filter((one: any) => ['focusin', 'focusout', 'compositionend'].includes(one.type)), [])
    assert.equal(receipt.input.outcome, 'preserved')
    assert.equal(receipt.input.after.scope, 'floating')
    assert.equal((settled ?? receipt).presentation.state, presentation)
    assert.equal(receipt.partial, Boolean(settled) || presentation !== 'main-visible')
    assert.deepEqual(lifecycle(calls.slice(beforeCalls)), [], 'Navigation never authorizes lifecycle, preparation or input')
    const after = durable(await state())
    assert.deepEqual(after.agentComposerDrafts, before.agentComposerDrafts)
    assert.deepEqual(after.floating, before.floating)
    return { receipt, settled, actualInput: input, beforeCalls, afterCalls: calls.length }
  })
}
async function waitForNoticeClearance() {
  await until(`(() => {
    const box = document.querySelector('[data-workbench-borrowed-view-notice]')?.getBoundingClientRect()
    const panel = document.querySelector('[data-pmo-teams-topic-floating]')?.getBoundingClientRect()
    return box && panel?.height > 0 && (panel.top >= box.bottom || panel.right <= box.left)
  })()`)
}
async function observeBorrowedHomeNotice(tabId: string, regionId: string) {
  await until(`document.querySelector('.workbench-tab-slot[data-workbench-tab-id=' + CSS.escape(${JSON.stringify(tabId)}) + '] [data-workbench-borrowed-view-notice]')`)
  const notice = await evaluate(`(() => {
    const markers = [...document.querySelectorAll('[data-workbench-borrowed-view-notice]')]
    const visible = element => { if (!element?.isConnected || element.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
      const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' &&
        rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight }
    const unobscured = element => { if (!visible(element)) return false; const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2); return Boolean(hit && element.contains(hit)) }
    const actual = markers.filter(visible)
    if (actual.length !== 1) throw new Error('Expected one actually visible Main borrowed View notice, got ' + actual.length)
    const marker = actual[0], serviceWindow = marker.querySelector('.service-window'), slot = marker.closest('.workbench-tab-slot')
    const lines = ['step', 'mode', 'restore'].map(name => { const element = serviceWindow?.querySelector(name === 'step' ? '.surface-state__title' : '.service-window__' + name);
      return { name, present: Boolean(element), visible: visible(element), unobscured: unobscured(element), text: element?.textContent ?? null } })
    const rect = serviceWindow?.getBoundingClientRect(), hit = rect ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) : null
    const panel = document.querySelector('[data-pmo-teams-topic-floating]')
    const region = panel?.querySelector('[data-workbench-region-id=' + CSS.escape(${JSON.stringify(regionId)}) + ']')
    return { markerCount: markers.length, visibleMarkerCount: actual.length, tabId: slot?.dataset.workbenchTabId ?? null,
      main: !marker.closest('[data-pmo-teams-topic-floating]'), outsideInbox: !marker.closest('.global-system-notices'),
      serviceVisible: visible(serviceWindow), role: serviceWindow?.getAttribute('role'), ariaLive: serviceWindow?.getAttribute('aria-live'),
      unobscured: Boolean(hit && serviceWindow?.contains(hit)), lines,
      originalViewFloating: Boolean(region?.isConnected && region.closest('.retained-workbench-view') && region.closest('[data-pmo-teams-topic-floating]')) }
  })()`)
  assert.ok(notice.markerCount > 0 && notice.visibleMarkerCount === 1)
  assert.equal(notice.tabId, tabId)
  assert.ok(notice.main && notice.outsideInbox && notice.serviceVisible && notice.unobscured && notice.originalViewFloating)
  assert.equal(notice.role, 'status'); assert.equal(notice.ariaLive, 'polite')
  assert.deepEqual(notice.lines, [
    { name: 'step', present: true, visible: true, unobscured: true, text: 'Selected View is in Mote' },
    { name: 'mode', present: true, visible: true, unobscured: true, text: 'This Tab is selected here. Its original View remains in the floating window.' },
    { name: 'restore', present: true, visible: true, unobscured: true, text: 'Close Mote to return this View to Space.' }
  ])
  return notice
}
async function freshTerminalInput(name: string, address: any, character: string, precedingReceipt?: any) {
  return recordStep(name, async () => {
    const beforeDom = await evaluate(`({ liveReady: window.focusProofReadyTerminal(${JSON.stringify(address.to.regionId)}, ${JSON.stringify(address.agent.agentSessionId)}, ${JSON.stringify(address.agent.runId)}),
      regionPresent: Boolean(document.querySelector('[data-workbench-region-id=' + CSS.escape(${JSON.stringify(address.to.regionId)}) + ']')) })`)
    const receipt = precedingReceipt ?? await cli(['space', 'focus', '--region', address.to.regionId, '--input', 'target'])
    // Explicit target transfers the original terminal to Space. Preserve, tested above, leaves it borrowed.
    assert.equal(receipt.presentation.state, 'main-visible')
    assert.equal(receipt.partial, false)
    assert.equal(receipt.input.after.scope, 'main')
    assert.equal(receipt.input.after.tabId, address.to.tabId)
    assert.equal(receipt.input.outcome, 'transferred')
    assert.equal(receipt.input.after.regionId, address.to.regionId)
    assert.equal(receipt.input.after.sessionId, address.agent.agentSessionId)
    await until(`window.focusProofReadyTerminal(${JSON.stringify(address.to.regionId)}, ${JSON.stringify(address.agent.agentSessionId)}, ${JSON.stringify(address.agent.runId)})`)
    const before = (await client().readRunReplay({ runId: address.agent.runId })).run
    const cursor = calls.length
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'char', text: character })
    let replay: any, rawNewOutput = ''
    const deadline = Date.now() + 15000
    do { replay = await client().readRunReplay({ runId: address.agent.runId }, before.latestOutputBytes)
      rawNewOutput = replay.replay.map((chunk: any) => Buffer.from(chunk.dataBytes).toString('utf8')).join('')
      if (replay.run.acceptedInputBytes > before.acceptedInputBytes && rawNewOutput.includes(character) && rawNewOutput.includes('codex-composer-rendered:')) break
      await delay(35)
    } while (Date.now() < deadline)
    assert.ok(replay.run.acceptedInputBytes > before.acceptedInputBytes && replay.run.latestOutputBytes > before.latestOutputBytes)
    assert.ok(rawNewOutput.includes(character) && rawNewOutput.includes('codex-composer-rendered:'))
    assert.ok(rawNewOutput.includes(`\u001b[32m${character}\u001b[0m`) || rawNewOutput.includes(`\u001b[36m${character}\u001b[0m`), 'The exact new character is present in a fresh Provider composer frame')
    assert.ok(rawNewOutput.includes('\u001b[?2026h\u001b[22;3H') && rawNewOutput.includes('\u001b[?2026l'), 'The post-cursor bytes contain the actual complete composer frame')
    const writes = calls.slice(cursor).filter(one => one.operation === 'write' && one.args[1] === character && one.args[2] === 'user')
    assert.equal(writes.length, 1)
    assert.deepEqual(writes[0].args[0], { kind: 'agent', hostId: 'local', agentSessionId: address.agent.agentSessionId, run: { runId: address.agent.runId } })
    await screenshot(name)
    return { receipt, beforeDom, precedingPublicCaretReceipt: Boolean(precedingReceipt), agentSessionId: address.agent.agentSessionId, runId: address.agent.runId,
      before: { acceptedInputBytes: before.acceptedInputBytes, latestOutputBytes: before.latestOutputBytes },
      after: { acceptedInputBytes: replay.run.acceptedInputBytes, latestOutputBytes: replay.run.latestOutputBytes },
      rawNewOutput, writes }
  })
}
async function finish(passed: boolean) {
  if (finishing) return
  finishing = true
  result.passed = passed
  result.calls = calls
  if (win && !win.isDestroyed()) result.final = await state().catch(() => null)
  result.persisted = (await store.load()).map(one => ({ agentSessionId: one.agentSessionId, run: one.run,
    nativeHandle: one.nativeHandle, workspacePath: one.workspacePath, creation: one.creation }))
    .sort((a, b) => a.agentSessionId.localeCompare(b.agentSessionId))
  try { result.runs = (await client().listRuns()).filter((one: any) => one.state === 'running').map((one: any) => ({ runId: one.runId, pid: one.pid })) }
  catch (error) { result.runObservationFailure = String(error) }
  try { result.spatialState = await spatialState.read() }
  catch (error) { result.spatialObservationFailure = String(error); result.passed = false }
  disposeSpatial()
  bridge.dispose()
  try { await server?.stop(); await runtime.dispose() }
  catch (error) { result.cleanupFailure = String(error); result.passed = false }
  await fs.writeFile(path.join(evidence, `${phase}.json`), JSON.stringify(result, null, 2))
  if (win && !win.isDestroyed()) win.destroy()
  app.exit(result.passed ? 0 : 1)
}
app.whenReady().then(async () => {
  try {
    if (phase === 'seed') {
      await fs.writeFile(configFile, JSON.stringify(config))
      await topics.ensure(scratch(), 'view:focus-proof-topic', 'Private Topic')
      await topics.ensure(scratch(), 'view:focus-proof-empty', 'Private empty Topic')
      await topics.ensureMote(scratch(), PMO_TEAMS_TOPIC_ID)
      await seedStoredDemand(demands, { id: 'private-goal-linked', title: 'First linked Goal', status: 'in_progress' })
      await seedStoredDemand(demands, { id: 'private-goal-exact', title: 'Exact requested Goal', status: 'in_progress', description: 'This exact Goal must stay selected.' })
    }
    runtime.commit(await runtime.prepare(config))
    if (phase === 'seed') {
      // Stage the real, private Electron Hook interpreter before timing public navigation.
      // It has its own fixture reference, never an Agent's creation or delivery identity.
      await recordStep('prepare-private-hook-interpreter', async () => {
        const directory = path.join(defaultCtxmuxStateDirectory(), 'hooks')
        assert.equal(directory, path.join(privateRoot, 'runtime/state/ctxmux/hooks'))
        const { prepareManagedHookRuntime } = await import(/* @vite-ignore */ path.join(privateRoot, 'node_modules/@agentmux/core/dist/managed-hook-runtime.js'))
        const use = { runtimeId: client().runtimeIdentity().runtimeId, operationId: 'private:focus:fixture-interpreter' }
        const prepared = await prepareManagedHookRuntime(directory, undefined, use)
        assert.ok(prepared.nodePath.startsWith(directory + path.sep) && prepared.runnerPath.startsWith(directory + path.sep))
        return { ...prepared, use }
      })
    }
    win = new BrowserWindow({ width: 1250, height: 880, show: false,
      webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false, preload } })
    win.webContents.on('console-message', (_event, level, message) => { if (level >= 2) process.stderr.write(`Renderer: ${message}\n`) })
    runtime.attach(win.webContents)
    await win.loadFile(html)
    win.webContents.debugger.attach('1.3')
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
    await until('window.focusProofReady === true && !window.focusProofState().loading')
    const loadedRenderer = { kind: 'bundled' as const, id: rendererId, identity: JSON.parse(identityJson) }
    server = new AgentMuxControlServer({ spatialState, execute: request => request.operation === 'inspect.client'
      ? inspectDesktopClient(request, { pid: process.pid,
        package: { schema: 'agentmux.package-identity.v1', sourceCommit, sourceTree, appVersion: 'private-proof', platform: process.platform, arch: process.arch },
        renderer: () => loadedRenderer, generation: () => runtime.rendererGeneration(win.webContents),
        storage: () => observeLegacyChromiumStorage(win.webContents.session, { userData: app.getPath('userData'), sessionData: app.getPath('sessionData') }),
        runtimes: () => runtime.connectedRuntimeIdentities(), execute: input => bridge.execute(input) })
      : bridge.execute(request) })
    await server.start()
    result.initial = await state()
    let ids: any
    if (phase === 'seed') {
      ids = await recordStep('authorized-initial-setup', async () => {
        // Renderer loading completes before the Core spatial and Scratch owners have published.
        const deadline = Date.now() + 15000
        while (true) {
          const graph = (await spatialState.read())?.graph
          if (graph && ['source', 'target', 'empty'].every(id => graph.zones.some(zone => zone.workspaceId === id)) &&
            graph.spaces.some(space => space.kind === 'mote') &&
            ['view:focus-proof-topic', 'view:focus-proof-empty'].every(id =>
              graph.spaces.some(space => space.kind === 'topic' && space.topicId === id))) break
          if (Date.now() >= deadline) throw new Error('The original Workspaces, Mote and Topics were not published by Core.')
          await delay(100)
        }
        const catalog = (await cli(['space', 'ls'])).catalog
        const zone = (id: string) => catalog.zones.find((one: any) => one.workspaceId === id)
        const moteSpace = catalog.spaces.find((one: any) => one.kind === 'mote')
        const topicSpace = catalog.spaces.find((one: any) => one.kind === 'topic' && one.topicId === 'view:focus-proof-topic')
        const emptyTopicSpace = catalog.spaces.find((one: any) => one.kind === 'topic' && one.topicId === 'view:focus-proof-empty')
        assert.ok(zone('source') && zone('target') && zone('empty') && moteSpace && topicSpace && emptyTopicSpace)
        const open = async (key: string, flags: string[]) => {
          const opened = await cli(['agent', 'open', '--executor', 'fixture', ...flags, '--prompt', `Private ${key} setup`, '--operation-id', `private:focus:${key}`])
          assert.equal(opened.outcome, 'opened'); assert.equal(opened.agent.initialPrompt, 'confirmed')
          return opened
        }
        const source = await open('source', ['--zone', zone('source').zoneId, '--new-tab', '--focus'])
        assert.equal(typeof source.to.spaceId, 'string')
        assert.ok(catalog.bindings.some((binding: { zoneId: string; spaceId: string }) => binding.zoneId === source.to.zoneId && binding.spaceId === source.to.spaceId))
        const target = await open('target', ['--zone', zone('target').zoneId, '--new-tab'])
        const mote = await open('mote', ['--space', moteSpace.spaceId, '--new-tab'])
        const moteSecond = await cli(['agent', 'open', '--session', mote.agent.agentSessionId,
          '--region', mote.to.regionId, '--split', 'right', '--operation-id', 'private:focus:mote-second-projection'])
        assert.equal(moteSecond.outcome, 'opened')
        assert.equal(moteSecond.agent.agentSessionId, mote.agent.agentSessionId)
        assert.equal(moteSecond.agent.runId, mote.agent.runId)
        assert.equal(moteSecond.to.tabId, mote.to.tabId)
        assert.notEqual(moteSecond.to.regionId, mote.to.regionId)
        await cli(['space', 'focus', '--region', mote.to.regionId], 1)
        await cli(['space', 'focus', '--region', source.to.regionId], 1)
        const topic = await open('topic', ['--space', topicSpace.spaceId, '--new-tab'])
        await demands.linkSession('private-goal-linked', source.agent.agentSessionId)
        await evaluate('window.focusProofRefreshDemands()')
        const mainReference = { hostId: 'local', sessionId: mote.agent.agentSessionId, displayWorkspaceId: SCRATCH_WORKSPACE_ID,
          groupId: mote.to.groupId, tabId: mote.to.tabId, regionId: mote.to.regionId }
        const hover = async (confirmed: boolean) => recordStep(confirmed ? 'actual-hover-preview-readonly' : 'unconfirmed-hover-preview', async () => {
          const before = await state(), cursor = calls.length
          const box = await evaluate(`(() => { const button = document.querySelector('[data-pmo-teams-topic-launcher] button');
            if (!button) throw new Error('Actual Mote launcher absent'); const rect = button.getBoundingClientRect();
            return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, width: rect.width, height: rect.height } })()`)
          assert.ok(box.width > 0 && box.height > 0)
          await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y })
          await until('window.focusProofState().floating?.preview === true')
          if (confirmed) await until(`(() => {
            const panel = document.querySelector('[data-pmo-teams-topic-floating]')
            const node = panel?.querySelector('[data-workbench-region-id=' + CSS.escape(${JSON.stringify(mote.to.regionId)}) + ']')
            return node?.getBoundingClientRect().height > 0 && !node.closest('[hidden],[inert],[aria-hidden="true"]')
          })()`)
          const current = await state()
          assert.equal(current.floating.open, false)
          assert.deepEqual(current.tabs, before.tabs)
          assert.equal(current.caret.regionId, before.caret.regionId)
          assert.deepEqual(lifecycle(calls.slice(cursor)), [], 'Hover preview grants no lifecycle/input/preparation authority')
          const observed = parseDesktopClientObservation((await cli(['app', 'inspect'])).observation)
          const observation = { observed, dom: await evaluate(`(() => {
            const panel = document.querySelector('[data-pmo-teams-topic-floating]')
            const id = ${JSON.stringify(observed.workbench.desktop.floating.regionId)}
            const nodes = [...document.querySelectorAll('[data-workbench-region-id]')].filter(node => node.dataset.workbenchRegionId === id)
            const facts = node => { const rect = node.getBoundingClientRect(), css = getComputedStyle(node); return {
              tag: node.tagName, className: node.className, connected: node.isConnected,
              rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
              hidden: Boolean(node.closest('[hidden], [aria-hidden="true"]')), inert: Boolean(node.closest('[inert]')),
              display: css.display, visibility: css.visibility, panelContains: Boolean(panel?.contains(node)) } }
            return { panel: panel ? { ...facts(panel), popoverOpen: panel.matches(':popover-open'), topic: panel.dataset.moteTargetTopic, tab: panel.dataset.moteTargetTab, region: panel.dataset.moteTargetRegion } : null,
              observedRegion: id, sameIdentityCount: nodes.length, candidates: nodes.map(facts) }
          })()`) }
          assert.equal(observed.workbench.desktop.floating.state, 'preview')
          assert.equal(observed.workbench.desktop.floating.tabId, mote.to.tabId)
          const { panel, candidates } = observation.dom
          assert.ok(panel?.popoverOpen && panel.rect.width > 0 && panel.rect.height > 0 && !panel.hidden && !panel.inert)
          assert.equal(panel.region, observed.workbench.desktop.floating.regionId)
          const visibleRegions = candidates.filter((one: any) => one.panelContains && !one.inert && !one.hidden &&
            one.rect.width > 0 && one.rect.height > 0 && one.visibility === 'visible')
          if (confirmed) {
            const main = result.mainObservation
            assert.equal(main?.status, 'ready', main?.issue)
            assert.deepEqual(main.current, mainReference)
            assert.ok(main.documentRevision && main.roleRevision)
            assert.ok(calls.slice(cursor).some(one => one.operation === 'dialogue' && one.args[0].spaceId === moteSpace.spaceId))
          }
          assert.equal(visibleRegions.length, confirmed ? 1 : 0)
          assert.equal(observed.workbench.desktop.floating.sessionId, mote.agent.agentSessionId)
          assert.equal(observed.workbench.desktop.floating.regionId, mote.to.regionId)
          assert.equal(observed.workbench.desktop.floating.presentation, confirmed ? 'visible' : 'pending')
          await screenshot(confirmed ? 'actual-hover-preview' : 'unconfirmed-hover-preview')
          await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 10, y: 10 })
          await until('window.focusProofState().floating?.preview === false && window.focusProofState().floating?.open === false')
          const closed = parseDesktopClientObservation((await cli(['app', 'inspect'])).observation)
          assert.equal(closed.workbench.desktop.floating.state, 'closed')
          assert.deepEqual(lifecycle(calls.slice(cursor)), [])
          return { before: { caret: before.caret, floating: before.floating }, box, current: { caret: current.caret, floating: current.floating }, observation, ...(confirmed ? { main: result.mainObservation } : {}), closed }
        })
        await hover(false)
        const { file } = await moteDocument()
        const original = await fs.readFile(file, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error })
        await fs.writeFile(file, serializeMoteQuickMode(original, { conversation: mainReference }))
        await evaluate('window.focusProofObserveMain(); true')
        await hover(true)
        await evaluate(`window.focusProofInitializeMote(${JSON.stringify(mote.to.tabId)}, ${JSON.stringify(mote.agent.agentSessionId)}); true`)
        await until('window.focusProofMoteInput() && window.focusProofMoteInput().getBoundingClientRect().height > 0')
        await recordStep('explicit-member-visible', async () => {
          const observed = parseDesktopClientObservation((await cli(['app', 'inspect'])).observation)
          const { floating } = observed.workbench.desktop
          assert.equal(floating.tabId, mote.to.tabId)
          assert.equal(floating.regionId, mote.to.regionId)
          assert.equal(floating.sessionId, mote.agent.agentSessionId)
          assert.equal(floating.presentation, 'visible')
          await screenshot('explicit-member')
          return observed
        })
        await evaluate('window.focusProofFocusMoteInput(); true')
        await win.webContents.debugger.sendCommand('Input.insertText', { text: 'Private unsent Mote draft' })
        await until(`window.focusProofState().agentComposerDrafts[${JSON.stringify(mote.agent.agentSessionId)}]?.includes('Private unsent Mote draft')`)
        const setupIds = { source, target, mote, moteSecond, topic, empty: zone('empty'), sourceSpace: source.to.spaceId, moteSpace, topicSpace, emptyTopicSpace }
        await fs.writeFile(path.join(privateRoot, 'ids.json'), JSON.stringify(setupIds))
        return setupIds
      })
      result.baselineCalls = calls.length
      result.baselineRuns = (await client().listRuns()).filter((one: any) => one.state === 'running').map((one: any) => ({ runId: one.runId, pid: one.pid }))
      await recordStep('native-ime-start', async () => {
        await win.webContents.debugger.sendCommand('Input.imeSetComposition', { text: '草', selectionStart: 1, selectionEnd: 1 })
        await until("window.focusProofEvents.some(one => one.type === 'compositionstart')")
        return evaluate('window.focusProofCaptureInput()')
      })
      await preservation('space-zone-preserve', ['space', 'focus', '--zone', ids.source.to.zoneId])
      await screenshot('source-space-with-mote')
      await preservation('exact-tab-preserve', ['space', 'focus', '--tab', ids.target.to.tabId])
      await preservation('exact-region-preserve', ['space', 'focus', '--region', ids.source.to.regionId])
      const goal = await preservation('exact-goal-preserve', ['goal', 'focus', '--goal', 'private-goal-exact'])
      assert.equal(goal.receipt.navigation.selection.goalId, 'private-goal-exact')
      await screenshot('exact-goal-with-mote')
      for (const surface of ['space', 'focus', 'goals', 'survey']) await preservation(`surface-${surface}-preserve`, ['app', 'focus', '--surface', surface])
      assert.equal((await state()).selectedDemandId, 'private-goal-exact')
      const borrowed = await preservation('borrowed-view-partial', ['space', 'focus', '--region', ids.mote.to.regionId], 'floating')
      await recordStep('borrowed-home-service-window-visible', async () => {
        const before = durable(await state()), cursor = calls.length
        const notice = await observeBorrowedHomeNotice(ids.mote.to.tabId, ids.mote.to.regionId)
        const input = await evaluate('window.focusProofPreservedInput()')
        assert.ok(input.sameElement && input.sameView && input.sameAnchor && input.sameFocus && input.sameOffsets && input.sameValue)
        assert.deepEqual(input.events.filter((one: any) => ['focusin', 'focusout', 'compositionend'].includes(one.type)), [])
        assert.deepEqual(durable(await state()), before)
        assert.deepEqual(lifecycle(calls.slice(cursor)), [])
        await screenshot('borrowed-view-partial-inline-service-window')
        // Qualify both sizes while the original primary is still borrowed, before directed terminal input returns it.
        const [width, height] = win.getSize()
        const panelHeight = "document.querySelector('[data-pmo-teams-topic-floating]').getBoundingClientRect().height"
        const originalHeight = await evaluate(panelHeight)
        const narrowNotices = []
        for (const [w, h] of [[920, 750], [980, 660]]) {
          win.setSize(w, h)
          await until(`window.outerWidth === ${w} && window.outerHeight === ${h}`)
          await waitForNoticeClearance()
          narrowNotices.push(await observeBorrowedHomeNotice(ids.mote.to.tabId, ids.mote.to.regionId))
          await screenshot(w === 920 ? 'narrow-borrowed-inline-service-window' : 'short-borrowed-inline-service-window')
        }
        win.setSize(width, height)
        await until(`window.outerWidth === ${width} && window.outerHeight === ${height}`)
        await until(`${panelHeight} === ${originalHeight}`)
        const resized = await evaluate('window.focusProofPreservedInput()')
        assert.ok(resized.sameElement && resized.sameView && resized.sameAnchor && resized.sameFocus && resized.sameOffsets && resized.sameValue)
        assert.deepEqual(resized.events.filter((one: any) => ['focusin', 'focusout', 'compositionend'].includes(one.type)), [])
        assert.deepEqual(durable(await state()), before)
        assert.deepEqual(lifecycle(calls.slice(cursor)), [])
        return { receipt: borrowed.receipt, notice, narrowNotices, input, resized, calls: calls.slice(cursor) }
      })
      await recordStep('zero-tab-no-lifecycle', async () => {
        const cursor = calls.length, before = await state(), runs = await client().listRuns()
        const receipt = await cli(['space', 'focus', '--zone', ids.empty.zoneId])
        assert.equal(receipt.navigation.selection.space.tabId, null)
        assert.equal(receipt.navigation.selection.space.zoneId, ids.empty.zoneId)
        assert.equal(receipt.presentation.state, 'main-visible')
        await delay(300)
        assert.deepEqual(lifecycle(calls.slice(cursor)), [])
        const after = await state()
        assert.deepEqual(after.tabs, before.tabs)
        assert.deepEqual((await client().listRuns()).map((one: any) => one.runId), runs.map((one: any) => one.runId))
        return { receipt, calls: calls.slice(cursor), tabs: Object.keys(after.tabs), runs: runs.map((one: any) => one.runId) }
      })
      await recordStep('strict-native-targets', async () => {
        const before = durable(await state()), cursor = calls.length
        const ambiguous = await cli(['space', 'focus', '--space', ids.sourceSpace], 1)
        assert.equal(ambiguous.navigation.state, 'rejected')
        assert.ok(ambiguous.issues[0].candidates.length >= 2)
        const mismatch = await cli(['space', 'focus', '--space', ids.sourceSpace, '--region', ids.target.to.regionId], 1)
        assert.equal(mismatch.navigation.state, 'rejected')
        const unknown = await cli(['space', 'focus', '--zone', 'private:unknown-zone'], 1)
        assert.equal(unknown.navigation.state, 'rejected')
        assert.deepEqual(durable(await state()), before)
        assert.deepEqual(lifecycle(calls.slice(cursor)), [])
        return { ambiguous, mismatch, unknown }
      })
      await recordStep('native-ime-complete', async () => {
        const still = await evaluate('window.focusProofPreservedInput()')
        assert.ok(still.sameElement && still.sameView && still.sameOffsets)
        await win.webContents.debugger.sendCommand('Input.insertText', { text: '草稿' })
        await until("window.focusProofEvents.some(one => one.type === 'compositionend')")
        await win.webContents.debugger.sendCommand('Input.insertText', { text: ' continues' })
        await delay(80)
        const actual = await state()
        assert.ok(actual.agentComposerDrafts[ids.mote.agent.agentSessionId].includes('草稿 continues'))
        assert.equal(actual.caret.regionId, ids.mote.to.regionId)
        return { events: actual.events.filter((one: any) => one.type.startsWith('composition')), draft: actual.agentComposerDrafts[ids.mote.agent.agentSessionId], caret: actual.caret }
      })
      await recordStep('group-over-borrowed-member', async () => {
        const cursor = calls.length
        const before = durable(await state())
        const [width, height] = win.getSize()
        const receipt = await cli(['space', 'focus', '--region', ids.mote.to.regionId], 1)
        assert.equal(receipt.presentation.state, 'floating')
        win.setSize(980, 660)
        await until('window.outerWidth === 980 && window.outerHeight === 660')
        await evaluate(`document.querySelector('[data-pmo-teams-topic-floating] [aria-label="创建群聊"]').click(); true`)
        await until('document.querySelector(".mote-group--create")?.getBoundingClientRect().height > 0')
        await waitForNoticeClearance()
        const notice = await observeBorrowedHomeNotice(ids.mote.to.tabId, ids.mote.to.regionId)
        await screenshot('short-group-over-borrowed-member')
        assert.deepEqual(lifecycle(calls.slice(cursor)), [])
        const returnCursor = calls.length
        await evaluate('document.querySelector(".mote-group--create .mote-group__header button").click(); true')
        await until('!document.querySelector(".mote-group--create") && window.focusProofMoteInput()?.getBoundingClientRect().height > 0')
        win.setSize(width, height)
        await until(`window.outerWidth === ${width} && window.outerHeight === ${height}`)
        const deadline = Date.now() + 10000
        while (!calls.slice(returnCursor).some(call => call.operation === 'read-topic') && Date.now() < deadline) await delay(35)
        const after = durable(await state())
        assert.deepEqual(after.floating, before.floating)
        assert.deepEqual(after.agentComposerDrafts, before.agentComposerDrafts)
        const preparation = lifecycle(calls.slice(returnCursor)).map(({ operation, args }) => ({ operation, args }))
        assert.deepEqual(preparation, ['ensure-mote', 'read-topic'].map(operation => ({
          operation, args: [SCRATCH_WORKSPACE_ID, before.floating.targetTopicId]
        })))
        return { receipt, notice, preparation }
      })
      await freshTerminalInput('mounted-target-native-input', ids.source, 'q')
      await freshTerminalInput('target-native-input', ids.target, 'x')
      await evaluate(`window.focusProofHumanViewMode(${JSON.stringify(ids.mote.agent.agentSessionId)}, 'terminal'); true`)
      await freshTerminalInput('mote-native-input', ids.mote, 'm')
      await evaluate(`window.focusProofHumanViewMode(${JSON.stringify(ids.mote.agent.agentSessionId)}, 'activity'); true`)
      await until('window.focusProofMoteInput()')
      await evaluate('window.focusProofFocusMoteInput(); window.focusProofCaptureInput()')
      const delayedTarget = await recordStep('delayed-exact-input-owner', async () => {
        const cursor = calls.length
        coldDiagnosticActive = true
        coldPoint('main-diagnostic-begin')
        await evaluate(`window.focusProofBeginColdDiagnostics(${JSON.stringify(ids.target.to.regionId)}); true`)
        try {
          await evaluate(`window.focusProofHoldTargetInput(${JSON.stringify(ids.target.to.regionId)}); true`)
          const pending = cli(['space', 'focus', '--region', ids.target.to.regionId, '--input', 'target'])
          await until(`window.focusProofState().regionCaretFocus?.regionId === ${JSON.stringify(ids.target.to.regionId)}`)
          coldPoint('main-nonce-observed')
          await evaluate("window.focusProofColdPoint('fixture-nonce-observed'); true")
          const held = await state()
          assert.equal(held.caret.regionId, ids.mote.to.regionId)
          coldPoint('main-70ms-delay-begin')
          await delay(70)
          coldPoint('main-70ms-delay-end')
          await evaluate('window.focusProofReleaseTargetInput(); true')
          const receipt = await pending
          assert.equal(receipt.input.outcome, 'transferred')
          assert.equal(receipt.input.after.regionId, ids.target.to.regionId)
          assert.equal(receipt.input.after.sessionId, ids.target.agent.agentSessionId)
          assert.equal((await state()).regionCaretFocus, null)
          assert.deepEqual(lifecycle(calls.slice(cursor)), [])
          await screenshot('delayed-target-input')
          return { boundaryFault: 'One exact existing Region host is temporarily inert; its original input owner waits.', held, receipt }
        } finally {
          const renderer = await evaluate('window.focusProofEndColdDiagnostics()').catch(error => ({ failure: String(error) }))
          coldPoint('main-diagnostic-end')
          result.coldDiagnostics = { scope: 'One cold delayed-input step only; metadata, no draft/output content.', main: coldMain, renderer }
          coldDiagnosticActive = false
        }
      })
      if (diagnosticOnly) {
        result.diagnosticOnly = 'delayed-input'
        await finish(true)
        return
      }
      await freshTerminalInput('delayed-target-native-input', ids.target, 'd', delayedTarget.receipt)
      await evaluate('window.focusProofFocusMoteInput(); window.focusProofCaptureInput()')
      await recordStep('later-human-navigation-cancels-input', async () => {
        const cursor = calls.length, before = await state()
        const moteDom = await evaluate(`window.focusProofCaptureMoteRegions(${JSON.stringify(ids.mote.to.regionId)}, ${JSON.stringify(ids.moteSecond.to.regionId)})`)
        await evaluate(`window.focusProofHoldTargetInput(${JSON.stringify(ids.target.to.regionId)}); true`)
        const pending = cli(['space', 'focus', '--region', ids.target.to.regionId, '--input', 'target'], 1)
        await until(`window.focusProofState().regionCaretFocus?.regionId === ${JSON.stringify(ids.target.to.regionId)}`)
        const held = await state()
        result.humanNavigationDiagnostics = { moteDom, before, held }
        const humanNavigationRequestedAt = Date.now()
        await evaluate("window.focusProofHumanNavigate(); true")
        await until(`window.focusProofState().mainSurface === "agents" && document.querySelector('[aria-label="Search contexts"]')?.getBoundingClientRect().width > 0`)
        await evaluate(`document.querySelector('[aria-label="Search contexts"]').focus(); true`)
        const humanNavigationReturnedAt = Date.now()
        const receipt = await pending
        result.humanNavigationDiagnostics.receipt = receipt
        assert.equal(receipt.navigation.state, 'unconfirmed')
        assert.equal(receipt.navigation.selection.surface, 'focus')
        assert.notEqual(receipt.input.outcome, 'transferred')
        assert.equal((await state()).regionCaretFocus, null)
        assert.equal(await evaluate(`document.activeElement === document.querySelector('[aria-label="Search contexts"]')`), true, 'The later human Focus input action owns its actual input')
        const humanInput = await evaluate('window.focusProofCaptureInput()')
        assert.equal(humanInput.caret.tag, 'INPUT')
        assert.ok(humanInput.caret.connected && humanInput.caret.visible && !humanInput.caret.inert)
        assert.equal(typeof humanInput.value, 'string')
        assert.ok(Number.isSafeInteger(humanInput.caret.selectionStart) && Number.isSafeInteger(humanInput.caret.selectionEnd))
        await evaluate('window.focusProofReleaseTargetInput(); true')
        await delay(100)
        const preserved = await evaluate('window.focusProofPreservedInput()')
        assert.ok(preserved.sameElement && preserved.sameValue)
        assert.equal(preserved.caret.selectionStart, humanInput.caret.selectionStart)
        assert.equal(preserved.caret.selectionEnd, humanInput.caret.selectionEnd)
        assert.deepEqual(preserved.events.filter((one: any) => ['focusin', 'focusout'].includes(one.type)), [])
        const afterHuman = await state(), moteNodes = await evaluate('window.focusProofCheckMoteRegions()')
        Object.assign(result.humanNavigationDiagnostics, { afterHuman, moteNodes, humanInput, preserved })
        assert.ok(moteNodes.leftSame && moteNodes.rightSame && moteNodes.leftValueSame && moteNodes.rightValueSame, 'The original Mote DOM and values survive independently of the human input move')
        assert.deepEqual(afterHuman.agentComposerDrafts, before.agentComposerDrafts)
        assert.equal(afterHuman.regionCaretFocus, null)
        await screenshot('later-navigation-keeps-human-focus-input')
        const returned = await cli(['space', 'focus', '--region', ids.target.to.regionId], 1)
        // Retained Focus keeps the original Search node hidden and inert. Chromium releases its caret.
        // Display navigation reports unavailable and never replays the cancelled target caret.
        const hiddenFocus = await evaluate('window.focusProofCapturedInputState()')
        const afterReturn = await state()
        Object.assign(result.humanNavigationDiagnostics, { returned, hiddenFocus, afterReturn })
        const { spaceId, zoneId, workspaceId, groupId, tabId, regionId } = ids.target.to
        assert.equal(returned.navigation.state, 'applied')
        assert.deepEqual(returned.navigation.requested, { kind: 'space', regionId })
        assert.deepEqual(returned.navigation.selection.space, { spaceId, zoneId, workspaceId, groupId, tabId, regionId, topicId: null })
        assert.deepEqual(afterReturn.workbenchSpaceSelection, returned.navigation.selection.space)
        assert.deepEqual(returned.presentation, { provenance: 'observed', state: 'main-visible', tabId, regionId, blockers: [] })
        assert.equal(returned.partial, true)
        assert.equal(returned.input.policy, 'preserve')
        assert.equal(returned.input.outcome, 'unavailable')
        assert.ok(hiddenFocus.capturedExists && hiddenFocus.capturedWasFocusInput && hiddenFocus.currentFocusInputCount === 1 &&
          hiddenFocus.capturedIsFocusInput && hiddenFocus.capturedConnected && hiddenFocus.capturedHidden && hiddenFocus.capturedInert,
          'The single original Search input stays mounted, hidden and inert after leaving Focus')
        assert.deepEqual(returned.input.before, { provenance: 'observed', scope: 'main', ownerKind: 'other',
          tabId: null, regionId: null, sessionId: null, connected: true, visible: true, inert: false })
        // At receipt time Chromium can still report the same hidden Search before releasing it.
        assert.deepEqual(returned.input.after, returned.input.after.scope === 'main'
          ? { ...returned.input.before, visible: false, inert: true }
          : { provenance: 'observed', scope: 'none', ownerKind: null,
              tabId: null, regionId: null, sessionId: null, connected: null, visible: null, inert: null })
        assert.equal(hiddenFocus.activeConnected, true)
        assert.equal(hiddenFocus.activeSameCaptured, false)
        assert.equal(hiddenFocus.activeEditable, false, 'Default return never assigns another editable input owner')
        assert.equal(afterReturn.regionCaretFocus, null)
        assert.ok(humanInput.eventCursor > 0, 'The actual focus event stream was populated before cancellation')
        assert.deepEqual(afterReturn.events.slice(humanInput.eventCursor).filter((one: any) => one.type === 'focusin' && one.editableTarget), [])
        assert.deepEqual(afterReturn.agentComposerDrafts, before.agentComposerDrafts)
        assert.deepEqual(lifecycle(calls.slice(cursor)), [])
        await screenshot('default-target-does-not-replay-cancelled-input')
        return { boundaryFault: 'Exact target temporarily inert while a later human navigation wins.', held, receipt,
          humanNavigationRequestedAt, humanNavigationReturnedAt, humanInput, preserved, moteDom, moteNodes, before, afterHuman, returned, hiddenFocus, afterReturn }
      })
      await recordStep('readonly-inspect-client', async () => {
        await delay(160)
        const beforeState = await state(), before = durable(beforeState), cursor = calls.length
        const inputBefore = await evaluate('window.focusProofCaptureInput()')
        const inputPresence = await evaluate('({ connected: Boolean(document.activeElement?.isConnected), body: document.activeElement === document.body, editable: Boolean(document.activeElement?.isContentEditable || ["INPUT", "TEXTAREA"].includes(document.activeElement?.tagName)) })')
        assert.equal(inputPresence.connected, true, 'The current active DOM element actually exists')
        await evaluate('window.focusProofBeginInspect(); true')
        // Observe the same cold request through the original shared Main schema.
        const observed = parseDesktopClientObservation((await cli(['app', 'inspect'])).observation)
        assert.equal(observed.main.pid, process.pid)
        assert.equal(observed.workbench.desktop.floating.tabId, ids.mote.to.tabId)
        if (!inputPresence.editable) {
          if (inputPresence.body) assert.equal(inputBefore.caret.tag, 'BODY')
          else assert.ok(inputBefore.caret.tag, 'A real non-input control is the current active element')
          assert.deepEqual(observed.workbench.desktop.input, { provenance: 'observed', scope: 'none', ownerKind: null,
            tabId: null, regionId: null, sessionId: null, connected: null, visible: null, inert: null })
        } else {
          assert.ok(inputBefore.caret.tag, 'A nonempty actual editable owner is required')
          const input = observed.workbench.desktop.input
          assert.equal(input.provenance, 'observed')
          assert.equal(input.scope, inputBefore.caret.floating ? 'floating' : 'main')
          assert.equal(input.regionId, inputBefore.caret.regionId)
          assert.equal(input.connected, inputBefore.caret.connected)
          assert.equal(input.visible, inputBefore.caret.visible)
          assert.equal(input.inert, inputBefore.caret.inert)
          if (inputBefore.caret.regionId) {
            const tabs = Object.values(beforeState.tabs).filter((tab: any) => Boolean(tab.regions[inputBefore.caret.regionId])) as any[]
            assert.equal(tabs.length, 1, 'The actual input Region resolves to one nonempty original Tab')
            assert.equal(input.tabId, tabs[0].id)
            assert.equal(input.sessionId, tabs[0].regions[inputBefore.caret.regionId].sessionId ?? null)
          } else {
            assert.equal(input.tabId, null)
            assert.equal(input.sessionId, null)
          }
        }
        assert.ok(!JSON.stringify(observed).includes('Private unsent Mote draft'))
        assert.deepEqual(durable(await state()), before)
        assert.deepEqual(calls.slice(cursor).filter(one => one.operation !== 'topics'), [])
        const inputAfter = await evaluate('window.focusProofPreservedInput()')
        assert.ok(inputAfter.sameElement && inputAfter.sameValue)
        assert.equal(inputAfter.caret.selectionStart, inputBefore.caret.selectionStart)
        assert.equal(inputAfter.caret.selectionEnd, inputBefore.caret.selectionEnd)
        const stable = await evaluate('window.focusProofInspectEnd()')
        assert.deepEqual(stable, { stateSame: true, writes: 0, caretSame: true })
        return { observed, inputBefore, inputPresence, inputAfter, calls: calls.slice(cursor), stable }
      })
      await recordStep('empty-topic-original-mote-pointer', async () => {
        const cursor = calls.length
        const receipt = await cli(['space', 'focus', '--space', ids.emptyTopicSpace.spaceId], 1)
        assert.equal(receipt.navigation.state, 'applied')
        assert.equal(receipt.presentation.state, 'main-visible')
        assert.equal(receipt.input.policy, 'preserve')
        assert.equal(receipt.input.outcome, 'unavailable')
        const noInput = { provenance: 'observed', scope: 'none', ownerKind: null, tabId: null,
          regionId: null, sessionId: null, connected: null, visible: null, inert: null }
        assert.deepEqual(receipt.input.before, noInput)
        assert.deepEqual(receipt.input.after, noInput)
        assert.equal(receipt.partial, true)
        assert.equal(receipt.navigation.selection.space.tabId, null)
        assert.equal(receipt.navigation.selection.space.topicId, 'view:focus-proof-empty')
        const before = durable(await state())
        const dom = await evaluate(`window.focusProofCaptureMoteRegions(${JSON.stringify(ids.mote.to.regionId)}, ${JSON.stringify(ids.moteSecond.to.regionId)})`)
        const box = await evaluate(`(() => { const input = window.focusProofMoteInput(); if (!input) throw new Error('Original Mote input absent');
          const rect = input.getBoundingClientRect(); return { x: rect.left + Math.min(12, rect.width / 2), y: rect.top + Math.min(9, rect.height / 2), width: rect.width, height: rect.height } })()`)
        assert.ok(box.width > 0 && box.height > 0)
        await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 })
        await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 })
        await delay(160)
        const after = durable(await state()), actual = await state()
        const input = await evaluate('window.focusProofCheckMoteRegions()')
        assert.ok(input.leftSame && input.rightSame && input.leftValueSame && input.rightValueSame, 'Physical Mote click keeps both original input and View DOM objects')
        assert.equal(await evaluate('document.activeElement === window.focusProofMoteRegionRefs.left.input'), true, 'The physical pointer now authorizes the original left Mote input')
        assert.equal(await evaluate('window.focusProofMoteInput().contains(document.getSelection()?.anchorNode) && window.focusProofMoteInput().contains(document.getSelection()?.focusNode)'), true)
        assert.deepEqual(after.workbenchSpaceSelection, before.workbenchSpaceSelection)
        assert.equal(after.workbenchSpaceSelection.topicId, 'view:focus-proof-empty')
        assert.equal(after.activeWorkspaceId, SCRATCH_WORKSPACE_ID)
        assert.deepEqual(after.tabs, before.tabs)
        assert.deepEqual(after.agentComposerDrafts, before.agentComposerDrafts)
        assert.deepEqual(after.floating, before.floating)
        assert.equal(actual.caret.regionId, ids.mote.to.regionId)
        assert.equal(actual.caret.floating, true)
        assert.ok(actual.caret.connected && actual.caret.visible && !actual.caret.inert)
        assert.deepEqual(lifecycle(calls.slice(cursor)), [])
        await screenshot('empty-topic-mote-pointer-keeps-main')
        return { receipt, box, dom, before, after, input, actualCaret: actual.caret, calls: calls.slice(cursor) }
      })
      await recordStep('floating-pointer-selects-only-local-mote-region', async () => {
        const beforeState = await state(), before = durable(beforeState), cursor = calls.length
        assert.equal(before.workbenchSpaceSelection.topicId, 'view:focus-proof-empty')
        assert.equal(before.workbenchSpaceSelection.tabId, null)
        assert.equal(before.tabs[ids.mote.to.tabId].layout.activeRegionId, ids.mote.to.regionId)
        const dom = await evaluate(`window.focusProofCaptureMoteRegions(${JSON.stringify(ids.mote.to.regionId)}, ${JSON.stringify(ids.moteSecond.to.regionId)})`)
        assert.ok(dom.box.width > 0 && dom.box.height > 0)
        await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: dom.box.x, y: dom.box.y, button: 'left', clickCount: 1 })
        await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dom.box.x, y: dom.box.y, button: 'left', clickCount: 1 })
        await delay(160)
        const actual = await state(), after = durable(actual), nodes = await evaluate('window.focusProofCheckMoteRegions()')
        const physicalInput = { leftSame: nodes.leftSame, rightSame: nodes.rightSame, leftActive: nodes.leftActive, rightActive: nodes.rightActive,
          rightCaret: nodes.rightCaret, rightSelection: nodes.rightSelection, rightValueSame: nodes.rightValueSame, leftValueSame: nodes.leftValueSame }
        assert.deepEqual(physicalInput, { leftSame: true, rightSame: true, leftActive: false, rightActive: true,
          rightCaret: true, rightSelection: true, rightValueSame: true, leftValueSame: true })
        // The floating occurrence owns this selection. The underlying Space must not move.
        assert.deepEqual(after.tabs, before.tabs)
        assert.deepEqual(after.workbenchSpaceSelection, before.workbenchSpaceSelection)
        assert.deepEqual(after.layouts, before.layouts)
        assert.equal(after.activeWorkspaceId, before.activeWorkspaceId)
        assert.equal(after.mainSurface, before.mainSurface)
        assert.deepEqual(after.agentComposerDrafts, before.agentComposerDrafts)
        assert.deepEqual(after.viewModes, before.viewModes)
        assert.deepEqual(after.floating, { ...before.floating,
          reference: { ...before.floating.reference, regionId: ids.moteSecond.to.regionId } })
        assert.equal(after.selectedDemandId, before.selectedDemandId)
        assert.deepEqual(actual.navigationInputPolicy, beforeState.navigationInputPolicy)
        assert.deepEqual(actual.retainedSpatialFocus, beforeState.retainedSpatialFocus)
        assert.equal(actual.caret.regionId, ids.moteSecond.to.regionId)
        assert.equal(actual.caret.floating, true)
        assert.ok(actual.caret.connected && actual.caret.visible && !actual.caret.inert)
        const observed = parseDesktopClientObservation((await cli(['app', 'inspect'])).observation)
        assert.deepEqual(observed.workbench.desktop.selection.space, before.workbenchSpaceSelection)
        assert.equal(observed.workbench.desktop.floating.regionId, ids.moteSecond.to.regionId)
        assert.equal(observed.workbench.desktop.input.regionId, ids.moteSecond.to.regionId)
        assert.equal(observed.workbench.desktop.input.sessionId, ids.mote.agent.agentSessionId)
        assert.equal(observed.workbench.desktop.input.scope, 'floating')
        assert.equal(observed.workbench.desktop.focus.pmoSessionId, ids.mote.agent.agentSessionId)
        assert.deepEqual(lifecycle(calls.slice(cursor)), [])
        await screenshot('floating-right-region-ring-keeps-empty-topic')
        return { sameSessionId: ids.mote.agent.agentSessionId, distinctRegionIds: [ids.mote.to.regionId, ids.moteSecond.to.regionId], dom, nodes,
          before, after, actualCaret: actual.caret, observed, calls: calls.slice(cursor) }
      })
      await recordStep('settings-covered-preserve', async () => {
        await evaluate("document.querySelector('[aria-label=Settings]').click(); true")
        await until("document.querySelector('[aria-label=\"Search settings\"]')")
        await evaluate("document.querySelector('[aria-label=\"Search settings\"]').focus(); true")
        await win.webContents.debugger.sendCommand('Input.insertText', { text: 'Private settings query' })
        const before = await evaluate('window.focusProofCaptureInput()'), cursor = calls.length
        const receipt = await cli(['goal', 'focus', '--goal', 'private-goal-exact'], 1)
        assert.equal(receipt.presentation.state, 'covered'); assert.equal(receipt.partial, true)
        assert.deepEqual(receipt.presentation.blockers, ['settings'])
        const input = await evaluate('window.focusProofPreservedInput()')
        assert.ok(input.sameElement && input.sameValue)
        const observed = parseDesktopClientObservation((await cli(['app', 'inspect'])).observation)
        assert.equal(observed.workbench.desktop.overlays.settings, true)
        assert.equal(observed.workbench.desktop.input.scope, 'overlay')
        assert.deepEqual(lifecycle(calls.slice(cursor)), [])
        await screenshot('settings-covered')
        await evaluate("document.querySelector('[aria-label=\"Close settings\"]').click(); true")
        await until("document.querySelector('[data-settings-page][hidden][inert] [aria-label=\"Search settings\"]')")
        return { before, receipt, input, observed }
      })
      await recordStep('quick-switch-covered-preserve', async () => {
        assert.equal(await evaluate('window.focusProofOpenQuickSwitcher()'), true, 'The original document consumed the quick switch chord')
        await until("document.querySelector('[aria-label=\"Search sessions and tabs\"]')")
        await win.webContents.debugger.sendCommand('Input.insertText', { text: 'Private quick query' })
        const before = await evaluate('window.focusProofCaptureInput()'), cursor = calls.length
        const receipt = await cli(['space', 'focus', '--zone', ids.empty.zoneId], 1)
        assert.equal(receipt.presentation.state, 'covered'); assert.deepEqual(receipt.presentation.blockers, ['quick-switcher'])
        const input = await evaluate('window.focusProofPreservedInput()')
        assert.ok(input.sameElement && input.sameValue)
        assert.deepEqual(lifecycle(calls.slice(cursor)), [])
        await screenshot('quick-switch-covered')
        await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
        await until("!document.querySelector('[aria-label=\"Search sessions and tabs\"]')")
        return { before, receipt, input }
      })
      await recordStep('shortcuts-covered-preserve', async () => {
        await evaluate('window.focusProofOpenShortcuts(); true')
        await until("document.querySelector('[data-settings-page=\"keyboard-shortcuts\"]:not([hidden]):not([inert])')")
        const cursor = calls.length
        const receipt = await cli(['goal', 'focus', '--goal', 'private-goal-exact'], 1)
        assert.equal(receipt.presentation.state, 'covered'); assert.deepEqual(receipt.presentation.blockers, ['settings'])
        assert.deepEqual(lifecycle(calls.slice(cursor)), [])
        await screenshot('shortcuts-covered')
        await evaluate("document.querySelector('[aria-label=\"Close settings\"]').click(); true")
        await until("document.querySelector('[data-settings-page][hidden][inert] [aria-label=\"Search settings\"]')")
        return { receipt }
      })
      await recordStep('original-ui-tab-close-keeps-session-and-parent', async () => {
        const cursor = calls.length
        const beforeRuns = (await client().listRuns()).filter((one: any) => one.state === 'running').map((one: any) => ({ runId: one.runId, pid: one.pid }))
        const opened = await cli(['agent', 'open', '--session', ids.target.agent.agentSessionId,
          '--zone', ids.target.to.zoneId, '--new-tab', '--operation-id', 'private:focus:extra-presentation'])
        assert.equal(opened.outcome, 'opened')
        assert.equal(opened.agent.agentSessionId, ids.target.agent.agentSessionId)
        assert.equal(opened.agent.runId, ids.target.agent.runId)
        assert.notEqual(opened.to.tabId, ids.target.to.tabId)
        const originalInput = parseDesktopClientObservation((await cli(['app', 'inspect'])).observation).workbench.desktop.input
        assert.equal(originalInput.provenance, 'observed')
        const noOriginalInput = originalInput.scope === 'none'
        if (noOriginalInput) assert.deepEqual(originalInput, { provenance: 'observed', scope: 'none',
          ownerKind: null, tabId: null, regionId: null, sessionId: null, connected: null, visible: null, inert: null })
        else {
          assert.equal(originalInput.connected, true)
          assert.equal(originalInput.visible, true)
          assert.equal(originalInput.inert, false)
        }
        const selected = await cli(['space', 'focus', '--tab', opened.to.tabId], noOriginalInput ? 1 : 0)
        assert.equal(selected.navigation.state, 'applied')
        assert.equal(selected.presentation.state, 'main-visible')
        assert.equal(selected.presentation.tabId, opened.to.tabId)
        assert.deepEqual(selected.presentation.blockers, [])
        assert.equal(selected.input.policy, 'preserve')
        assert.deepEqual(selected.input.before, originalInput)
        assert.deepEqual(selected.input.after, originalInput)
        assert.equal(selected.input.outcome, noOriginalInput ? 'unavailable' : 'preserved')
        assert.equal(selected.partial, noOriginalInput)
        assert.equal(selected.save.diskDurability, 'confirmed')
        assert.equal(selected.navigation.selection.space.tabId, opened.to.tabId)
        await until(`document.querySelector('[data-workbench-tab-id=' + CSS.escape(${JSON.stringify(opened.to.tabId)}) + '] .workbench-tab__close')`)
        // Activate the actual observed Tab button and its original close/confirmation owner.
        // A second original projection keeps this Session out of the last-View stop flow.
        const close = await evaluate(`(() => { const button = document.querySelector('[data-workbench-tab-id=' + CSS.escape(${JSON.stringify(opened.to.tabId)}) + '] .workbench-tab__close');
          if (!button) throw new Error('Exact original Tab close affordance absent');
          const observed = { tag: button.tagName, label: button.getAttribute('aria-label'), tabId: button.closest('[data-workbench-tab-id]').dataset.workbenchTabId };
          button.click(); return observed })()`)
        await until(`!window.focusProofState().tabs[${JSON.stringify(opened.to.tabId)}]`)
        const after = await state()
        const observed = parseDesktopClientObservation((await cli(['app', 'inspect'])).observation)
        assert.ok(after.tabs[ids.target.to.tabId]?.regions[ids.target.to.regionId], 'Original projection remains')
        assert.equal(after.workbenchSpaceSelection.spaceId, opened.to.spaceId)
        assert.equal(after.workbenchSpaceSelection.zoneId, opened.to.zoneId)
        assert.equal(after.workbenchSpaceSelection.tabId, ids.target.to.tabId)
        assert.equal(after.workbenchSpaceSelection.regionId, ids.target.to.regionId)
        assert.deepEqual(observed.workbench.desktop.selection.space, after.workbenchSpaceSelection)
        assert.ok(!observed.workbench.tabs.some(tab => tab.id === opened.to.tabId))
        assert.deepEqual((await client().listRuns()).filter((one: any) => one.state === 'running').map((one: any) => ({ runId: one.runId, pid: one.pid })), beforeRuns)
        assert.deepEqual(lifecycle(calls.slice(cursor)), [], 'Additional presentation and original UI close keep all existing Runs')
        ids.closedProjection = opened.to
        await fs.writeFile(path.join(privateRoot, 'ids.json'), JSON.stringify(ids))
        await screenshot('original-ui-closed-tab-keeps-parent')
        return { opened, selected, close, actualSelection: after.workbenchSpaceSelection, observed, runs: beforeRuns, calls: calls.slice(cursor) }
      })
      await recordStep('durable-before-exit', async () => {
        await until('window.focusProofMoteInput()')
        await evaluate('window.focusProofFocusMoteInput(); window.focusProofCaptureInput()')
        const receipt = await cli(['space', 'focus', '--zone', ids.empty.zoneId])
        assert.equal(receipt.navigation.selection.space.tabId, null)
        assert.equal(receipt.save.diskDurability, 'confirmed')
        await evaluate('window.focusProofFlush()')
        const beforeNarrow = durable(await state())
        await screenshot('before-ordinary-exit')
        win.setSize(920, 750); await delay(120)
        await screenshot('narrow-mote')
        const narrowCursor = calls.length, narrowInputBefore = await evaluate('window.focusProofCaptureInput()')
        assert.equal(beforeNarrow.tabs[ids.mote.to.tabId]?.regions[narrowInputBefore.caret.regionId]?.sessionId, ids.mote.agent.agentSessionId)
        assert.ok(narrowInputBefore.caret.floating && narrowInputBefore.caret.connected && narrowInputBefore.caret.visible && !narrowInputBefore.caret.inert)
        // The primary now lives in Space. Its independent Mote copy holds the right editor.
        const narrowMain = await cli(['space', 'focus', '--tab', ids.mote.to.tabId])
        assert.equal(narrowMain.navigation.selection.space.tabId, ids.mote.to.tabId)
        assert.equal(narrowMain.navigation.selection.space.regionId, ids.mote.to.regionId)
        assert.equal(narrowMain.presentation.state, 'main-visible')
        assert.equal(narrowMain.presentation.regionId, ids.mote.to.regionId)
        assert.equal(narrowMain.partial, false)
        assert.equal(narrowMain.input.outcome, 'preserved')
        assert.equal(narrowMain.input.after.scope, 'floating')
        assert.equal(narrowMain.input.after.regionId, ids.moteSecond.to.regionId)
        assert.equal(narrowMain.floating.regionId, ids.moteSecond.to.regionId)
        assert.equal(narrowMain.floating.presentation, 'visible')
        const narrowInput = await evaluate('window.focusProofPreservedInput()')
        assert.ok(narrowInput.sameElement && narrowInput.sameView && narrowInput.sameAnchor && narrowInput.sameFocus && narrowInput.sameOffsets && narrowInput.sameValue)
        assert.deepEqual(narrowInput.events.filter((one: any) => ['focusin', 'focusout', 'compositionend'].includes(one.type)), [])
        await screenshot('narrow-primary-with-floating-input')
        const narrowReturned = await cli(['space', 'focus', '--zone', ids.empty.zoneId])
        assert.equal(narrowReturned.navigation.selection.space.tabId, null)
        assert.equal(narrowReturned.navigation.selection.space.zoneId, ids.empty.zoneId)
        assert.deepEqual(lifecycle(calls.slice(narrowCursor)), [])
        await evaluate('window.focusProofFlush()')
        const expected = durable(await state())
        assert.deepEqual(expected.tabs, beforeNarrow.tabs)
        assert.deepEqual(expected.agentFocus, beforeNarrow.agentFocus)
        assert.deepEqual(expected.floating, beforeNarrow.floating)
        assert.equal(expected.floating.conversationIntent, 'member')
        assert.deepEqual(expected.agentComposerDrafts, beforeNarrow.agentComposerDrafts)
        assert.deepEqual(expected.viewModes, beforeNarrow.viewModes)
        const modes = await evaluate('window.focusProofPersistedModes()')
        assert.equal(modes.present, true, 'Final production writer must include durable viewModes')
        assert.deepEqual(modes.modes, expected.viewModes, 'Compare the whole mode map consumed by the actual writer')
        assert.equal(expected.viewModes[ids.mote.agent.agentSessionId], 'activity')
        const saved = await evaluate('window.focusProofDurableWorkbench()')
        const independentSpatial = await spatialState.read()
        assert.ok(independentSpatial, 'The original Core owner has a nonempty durable spatial document')
        assert.deepEqual(saved.spatialState, independentSpatial, 'Renderer and Main read the same exact Core revision and graph')
        assert.deepEqual(saved.workbench, { tabs: expected.tabs, layouts: expected.layouts }, 'Core retains the complete original Tab/Region/layout graph; UI preferences use their original writer')
        await fs.writeFile(path.join(privateRoot, 'spatial-expected.json'), JSON.stringify(independentSpatial))
        await fs.writeFile(path.join(privateRoot, 'expected.json'), JSON.stringify(expected))
        return { expected, receipt, actualWriterModes: modes, coreSpatialState: independentSpatial, narrowInputBefore, narrowMain, narrowInput, narrowReturned }
      })
    } else {
      ids = JSON.parse(await fs.readFile(path.join(privateRoot, 'ids.json'), 'utf8'))
      await recordStep('ordinary-process-durable-restore', async () => {
        const expected = JSON.parse(await fs.readFile(path.join(privateRoot, phase === 'empty-restore' ? 'restore-expected.json' : 'expected.json'), 'utf8'))
        const restored = await state()
        assert.equal(restored.floating.conversationEntry, undefined, 'A restart cannot issue a fresh navigation command')
        assert.equal(restored.floating.conversationIntent, 'member')
        const actual = durable(restored)
        const expectedSpatial = JSON.parse(await fs.readFile(path.join(privateRoot, phase === 'empty-restore' ? 'restore-spatial-expected.json' : 'spatial-expected.json'), 'utf8'))
        const saved = await evaluate('window.focusProofDurableWorkbench()')
        const independentSpatial = await spatialState.read()
        assert.ok(independentSpatial, 'An independent ordinary process reads the original Core spatial document')
        assert.deepEqual(saved.spatialState, independentSpatial)
        assert.ok(independentSpatial.revision >= expectedSpatial.revision)
        assert.deepEqual(independentSpatial.graph, expectedSpatial.graph, 'The complete original Core spatial graph survives the ordinary process restart')
        assert.deepEqual(saved.workbench, { tabs: actual.tabs, layouts: actual.layouts })
        assert.ok(Object.keys(actual.tabs).length >= 4, 'Durable workface is nonempty')
        assert.deepEqual(actual, expected, 'Independent ordinary Electron reads exact original durable workface')
        const modes = await evaluate('window.focusProofPersistedModes()')
        assert.equal(modes.present, true)
        assert.deepEqual(modes.modes, expected.viewModes)
        assert.ok(ids.closedProjection, 'The original UI close case ran before restart')
        assert.equal(actual.tabs[ids.closedProjection.tabId], undefined, 'A confirmed closed Tab cannot return after restart')
        assert.ok(actual.tabs[ids.target.to.tabId]?.regions[ids.target.to.regionId], 'The other original projection survives')
        assert.ok(!Object.values(actual.tabs).some((tab: any) => Boolean(tab.regions[ids.closedProjection.regionId])))
        if (phase === 'empty-restore') assert.equal(result.emptySnapshotInjected, true)
        await screenshot('durable-restored')
        return { expected, actual, actualWriterModes: modes, expectedSpatial, coreSpatialState: independentSpatial }
      })
      if (phase === 'empty-restore') {
        const firstMount = await recordStep('canonical-first-mount-exact-input', async () => {
          const deadline = Date.now() + 10000
          while (!result.canonicalSnapshotHeld && Date.now() < deadline) await delay(35)
          assert.ok(result.canonicalSnapshotHeld?.agentSessionIds.includes(ids.target.agent.agentSessionId), 'The held response contains actual healthy Core facts')
          assert.ok(result.canonicalSnapshotHeld.runIds.includes(ids.target.agent.runId), 'The held response references the same original healthy Run')
          await delay(160)
          // A restored popover can own non-editable focus. Never manufacture a body focus.
          const passive = await evaluate(`(() => {
            const element = document.activeElement
            if (element === document.body) return 'body'
            const panel = document.querySelector('[data-pmo-teams-topic-floating][data-mote-presentation="pinned"]')
            return element === panel && panel?.matches(':popover-open') && !panel.isContentEditable &&
              panel.dataset.moteTargetTab === ${JSON.stringify(ids.mote.to.tabId)} ? 'original-panel' : null
          })()`)
          assert.ok(passive, 'Only the body or the exact original non-editable Mote panel may own focus')
          await evaluate('window.focusProofCaptureInput()')
          const before = await state(), cursor = calls.length
          const absent = await evaluate(`!document.querySelector('[data-workbench-region-id=' + CSS.escape(${JSON.stringify(ids.target.to.regionId)}) + '] .xterm-helper-textarea')`)
          assert.equal(absent, true, 'The saved target View precedes its actual Terminal first mount')
          const savedRegion = before.tabs[ids.target.to.tabId]?.regions[ids.target.to.regionId]
          assert.equal(savedRegion?.kind, 'agent')
          assert.equal(savedRegion.sessionId, ids.target.agent.agentSessionId)
          assert.ok(!before.sessions.some((one: any) => one.id === ids.target.agent.agentSessionId))
          const originalInput = parseDesktopClientObservation((await cli(['app', 'inspect'])).observation).workbench.desktop.input
          assert.deepEqual(originalInput, { provenance: 'observed', scope: 'none', ownerKind: null,
            tabId: null, regionId: null, sessionId: null, connected: null, visible: null, inert: null })
          const preservedReceipt = await cli(['space', 'focus', '--region', ids.target.to.regionId], 1)
          assert.deepEqual(preservedReceipt.input.before, originalInput)
          assert.deepEqual(preservedReceipt.input.after, originalInput)
          assert.equal(preservedReceipt.input.outcome, 'unavailable')
          assert.equal(preservedReceipt.partial, true)
          assert.equal(preservedReceipt.navigation.state, 'applied')
          assert.equal(preservedReceipt.input.policy, 'preserve')
          assert.notEqual(preservedReceipt.input.outcome, 'transferred')
          assert.equal(preservedReceipt.input.before.scope, 'none')
          assert.equal((await state()).regionCaretFocus, null)
          const preserved = await evaluate('window.focusProofPreservedInput()')
          assert.equal(preserved.sameElement, true, 'Default navigation before first mount keeps the original non-editable focus')
          assert.deepEqual(preserved.events.filter((one: any) => ['focusin', 'focusout'].includes(one.type)), [])
          coldDiagnosticActive = true
          coldPoint('main-first-mount-input-begin')
          await evaluate(`window.focusProofBeginColdDiagnostics(${JSON.stringify(ids.target.to.regionId)}); true`)
          try {
            const pending = cli(['space', 'focus', '--region', ids.target.to.regionId, '--input', 'target'])
            void pending.catch(() => {}) // Still awaited below; preserve the phase receipt if a pre-release assertion fails.
            await until(`window.focusProofState().regionCaretFocus?.regionId === ${JSON.stringify(ids.target.to.regionId)}`)
            coldPoint('main-first-mount-nonce-observed')
            const held = await state(), beforeNode = await evaluate('window.focusProofColdTarget()')
            assert.ok(beforeNode.regionPresent && beforeNode.regionConnected && beforeNode.sameRegion)
            assert.equal(beforeNode.inputPresent, false, 'The explicit public target intent predates the actual first input node')
            assert.deepEqual(held.tabs[ids.target.to.tabId].regions[ids.target.to.regionId], savedRegion)
            assert.equal(held.regionCaretFocus.regionId, ids.target.to.regionId)
            assert.ok(Number.isSafeInteger(held.regionCaretFocus.nonce))
            assert.ok(!held.sessions.some((one: any) => one.id === ids.target.agent.agentSessionId))
            const heldInput = await evaluate('window.focusProofPreservedInput()')
            assert.equal(heldInput.sameElement, true)
            assert.deepEqual(heldInput.events.filter((one: any) => ['focusin', 'focusout'].includes(one.type)), [])
            assert.deepEqual(lifecycle(calls.slice(cursor)), [], 'Navigation cannot recover or write while the original snapshot is held')
            coldPoint('main-canonical-response-release')
            canonicalReleased = true
            releaseCanonical!(); releaseCanonical = undefined
            const receipt = await pending
            assert.equal(receipt.input.outcome, 'transferred')
            assert.equal(receipt.input.after.regionId, ids.target.to.regionId)
            assert.equal(receipt.input.after.sessionId, ids.target.agent.agentSessionId)
            await until(`window.focusProofReadyTerminal(${JSON.stringify(ids.target.to.regionId)}, ${JSON.stringify(ids.target.agent.agentSessionId)}, ${JSON.stringify(ids.target.agent.runId)})`)
            const after = await state(), mountedNode = await evaluate('window.focusProofColdTarget()')
            assert.ok(mountedNode.sameRegion && mountedNode.inputPresent && mountedNode.inputConnected && mountedNode.inputActive)
            assert.equal(mountedNode.actualInputRegion, ids.target.to.regionId)
            assert.deepEqual(after.tabs[ids.target.to.tabId].regions[ids.target.to.regionId], savedRegion)
            assert.deepEqual(after.agentComposerDrafts, before.agentComposerDrafts)
            assert.equal(after.workbenchSpaceSelection.regionId, ids.target.to.regionId)
            assert.equal(after.regionCaretFocus, null)
            // Startup reattaches the same two original Runs when the held snapshot arrives.
            // Both generations independently verify every recovery request and its Core reply below.
            assert.deepEqual(lifecycle(calls.slice(cursor)).filter(call => call.operation !== 'recover'), [],
              'First mount cannot launch, stop, submit, prepare or write')
            await screenshot('canonical-first-mount-exact-target-input')
            return { boundaryFault: 'One initial empty snapshot, then a finitely held unchanged real Core snapshot response.',
              actualHeldFacts: result.canonicalSnapshotHeld, passive, before, preservedReceipt, preserved, held, beforeNode,
              receipt, after, mountedNode, calls: calls.slice(cursor) }
          } finally {
            const renderer = await evaluate('window.focusProofEndColdDiagnostics()').catch(error => ({ failure: String(error) }))
            coldPoint('main-first-mount-input-end')
            result.coldDiagnostics = { scope: 'One cold canonical first-mount input target step only; metadata, no draft/output content.', main: coldMain, renderer }
            coldDiagnosticActive = false
          }
        })
        await freshTerminalInput('newly-mounted-target-native-input', ids.target, 't', firstMount.receipt)
      }
      await until('window.focusProofMoteInput()')
      await recordStep('restored-original-mote-input-setup', async () => {
        const cursor = calls.length, before = await state()
        const box = await evaluate(`(() => { const input = window.focusProofMoteInput(); if (!input) throw new Error('Original restored Mote input absent');
          const rect = input.getBoundingClientRect(); return { x: rect.left + Math.min(12, rect.width / 2), y: rect.top + Math.min(9, rect.height / 2), width: rect.width, height: rect.height } })()`)
        assert.ok(box.width > 0 && box.height > 0)
        await evaluate('window.focusProofBeginMoteInputDiagnostics(); true')
        try {
          // Real pointer and keyboard input let the maintained editor own selection.
          // Do not inject a container Range before its focus handler normalizes the DOM.
          await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 })
          await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 })
          await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35 })
          await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'End', code: 'End', windowsVirtualKeyCode: 35 })
          await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 })
          await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 })
          const afterKeys = await evaluate('({ owner: window.focusProofMoteSelectionOwner(), input: window.focusProofCaptureInput() })')
          result.restoredInputSetup = { box, afterKeys, keysReturnedAt: Date.now() }
          assert.ok(afterKeys.owner.inputPresent && afterKeys.owner.inputActive && afterKeys.owner.editorAttached &&
            afterKeys.owner.anchorInside && afterKeys.owner.focusInside, 'The real post-key Range exists within the original maintained input')
          await evaluate("window.focusProofMoteInputDiagnosticPoint('native-keys-returned'); true")
          // Observe the original input owner's completion at this exact Range. A
          // normalization to another Node/offset cannot satisfy the pinned condition.
          await until('window.focusProofMoteInputReady()')
          const beforePublic = await evaluate('window.focusProofPreservedInput()')
          assert.ok(beforePublic.sameElement && beforePublic.sameView && beforePublic.sameAnchor &&
            beforePublic.sameFocus && beforePublic.sameOffsets && beforePublic.sameValue)
          await evaluate("window.focusProofMoteInputDiagnosticPoint('original-owner-complete'); true")
          const captured = await evaluate('({ owner: window.focusProofMoteSelectionOwner(), input: window.focusProofCaptureInput() })')
          result.restoredInputSetup = { ...result.restoredInputSetup, beforePublic, captured, ownerCompleteAt: Date.now() }
          assert.ok(captured.owner.inputPresent && captured.owner.inputActive && captured.owner.editorAttached &&
            captured.owner.anchorInside && captured.owner.focusInside, 'The actual original maintained Mote input owns both Range endpoints')
          assert.equal(captured.owner.domModelAnchor, captured.owner.modelAnchor)
          assert.equal(captured.owner.domModelFocus, captured.owner.modelHead)
          assert.ok(Number.isSafeInteger(captured.owner.modelAnchor) && Number.isSafeInteger(captured.owner.modelHead))
          assert.ok(captured.input.selection.rangeCount > 0)
          assert.ok(captured.input.selection.anchor.withinInput && captured.input.selection.focus.withinInput)
          assert.ok(Number.isSafeInteger(captured.input.selection.anchor.textOffset) && Number.isSafeInteger(captured.input.selection.focus.textOffset))
          assert.ok(typeof captured.input.value === 'string' && captured.input.value.length > 0)
          assert.ok(captured.input.selection.anchor.textOffset > 0 && captured.input.selection.anchor.textOffset < captured.input.value.length &&
            captured.input.selection.focus.textOffset > 0 && captured.input.selection.focus.textOffset < captured.input.value.length,
            'The real original editor owns a nonterminal caret, not a synthetic container end')
          assert.equal(captured.input.value, before.agentComposerDrafts[ids.mote.agent.agentSessionId])
          assert.equal(captured.input.caret.floating, true)
          assert.ok(captured.input.caret.connected && captured.input.caret.visible && !captured.input.caret.inert)
          assert.deepEqual((await state()).agentComposerDrafts, before.agentComposerDrafts)
          assert.deepEqual(lifecycle(calls.slice(cursor)), [])
          return { ...result.restoredInputSetup, calls: calls.slice(cursor) }
        } finally {
          result.restoredInputDiagnostics = await evaluate('window.focusProofEndMoteInputDiagnostics()')
        }
      })
      const cursor = calls.length
      await preservation('restored-goal-preserve', ['goal', 'focus', '--goal', 'private-goal-exact'])
      await screenshot('restored-goal-with-mote')
      await freshTerminalInput('restored-target-native-input', ids.target, phase === 'restore' ? 'r' : 's')
      assert.deepEqual(lifecycle(calls.slice(cursor)).filter(one => one.operation !== 'write'), [], 'Restored navigation keeps exact healthy Runs')
      await evaluate(`window.focusProofHumanViewMode(${JSON.stringify(ids.mote.agent.agentSessionId)}, 'activity'); true`)
      await until('window.focusProofMoteInput()')
      await evaluate('window.focusProofFocusMoteInput(); window.focusProofCaptureInput()')
      await recordStep('restored-durable-before-exit', async () => {
        const returned = await cli(['space', 'focus', '--zone', ids.empty.zoneId])
        assert.equal(returned.navigation.selection.space.zoneId, ids.empty.zoneId)
        assert.equal(returned.navigation.selection.space.tabId, null)
        assert.equal(returned.save.diskDurability, 'confirmed')
        await evaluate('window.focusProofFlush()')
        const expected = durable(await state())
        const saved = await evaluate('window.focusProofDurableWorkbench()')
        const independentSpatial = await spatialState.read()
        assert.ok(independentSpatial, 'The successful prior generation retains its original durable Core document')
        assert.deepEqual(saved.spatialState, independentSpatial)
        assert.deepEqual(saved.workbench, { tabs: expected.tabs, layouts: expected.layouts })
        const modes = await evaluate('window.focusProofPersistedModes()')
        assert.equal(modes.present, true)
        assert.deepEqual(modes.modes, expected.viewModes)
        if (phase === 'restore') {
          await fs.writeFile(path.join(privateRoot, 'restore-expected.json'), JSON.stringify(expected))
          await fs.writeFile(path.join(privateRoot, 'restore-spatial-expected.json'), JSON.stringify(independentSpatial))
        }
        return { expected, returned, actualWriterModes: modes, coreSpatialState: independentSpatial }
      })
    }
    if (phase !== 'seed') {
      const requests = calls.filter(call => call.operation === 'recover')
      assert.equal(requests.length, 2, 'Both ordinary and delayed startup check only the two original workspace Agents')
      assert.equal(result.recoveries?.length, requests.length)
      for (const { agent } of [ids.source, ids.target]) {
        const control = { kind: 'agent', hostId: 'local', agentSessionId: agent.agentSessionId, run: { runId: agent.runId } }
        const request = requests.find(call => (call.args[0] as typeof control).agentSessionId === agent.agentSessionId)
        assert.ok(request, 'The original workspace Agent was observed at startup')
        const operationId = request.args[2]
        assert.ok(typeof operationId === 'string' && operationId.length > 0)
        assert.deepEqual(request.args, [control, agent.cwd, operationId, { trigger: 'startup' }])
        assert.deepEqual(result.recoveries.find((one: any) => one.operationId === operationId),
          { operationId, kind: 'reattachable', control }, 'Core must confirm the original Run without resuming a new process')
      }
    }
    await finish(true)
  } catch (error: any) {
    result.failure = { name: error.name, message: error.message, stack: error.stack, cause: error.cause?.message }
    if (win && !win.isDestroyed()) await screenshot('failure').catch(() => {})
    process.stderr.write(`focus-proof-failed ${phase}: ${error.message}\n`)
    await finish(false)
  }
})
