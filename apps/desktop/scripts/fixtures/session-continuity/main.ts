import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { app, BrowserWindow, ipcMain } from 'electron'
import { AgentMuxFileAgentSessionStore, AgentMuxSpatialStateStore, AgentMuxHostExecutorOwner, AgentProviderRegistry,
  startHeadlessAgentMux, type AgentMuxHeadlessRuntime } from '@agentmux/core'
import { connectDesktopAgentMuxHost } from '../../../src/main/desktop-host'
import { RuntimeController } from '../../../src/main/runtime-controller'
import { verifyManagedSessionRecovery } from '../managed-session-recovery/scenario'
import { verifyFrontendStartupRecovery } from '../managed-session-recovery/frontend-startup'
import { verifyCapabilityRecovery } from './capability-recovery'
import { verifySupervisionSurface } from './supervision-surface'
import { verifyInitialWaitSurface } from './initial-wait-surface'
import { verifySupervisionDurability } from './supervision-durability'
import { sessionObservationResult } from '../../../src/shared/session-observation-result'
const [html, privateRoot, phase, preload, evidence, nodeExecutable] = process.argv.slice(2)
app.setPath('userData', path.join(privateRoot, 'user-data'))
app.setPath('sessionData', path.join(privateRoot, 'session-data'))
process.env.AGENTMUX_RUNTIME_DIRECTORY = path.join(privateRoot, 'runtime')
process.env.AGENTMUX_STATE_DIRECTORY = path.join(privateRoot, 'runtime', 'state')
process.env.AGENTMUX_MESSAGE_QUEUE_PATH = path.join(privateRoot, 'messages.ndjson')
const managed = process.env.AGENTMUX_MANAGED_SESSION_RECOVERY_PROOF === '1'
const frontendStartup = process.env.AGENTMUX_FRONTEND_STARTUP_RECOVERY_PROOF === '1'
const capability = process.env.AGENTMUX_RECOVERY_CAPABILITY_PROOF === '1'
const initialWaitSurface = process.env.AGENTMUX_CONTINUITY_INITIAL_WAIT_SURFACE === '1'
const supervisionSurface = process.env.AGENTMUX_CONTINUITY_SUPERVISION_SURFACE === '1'
const supervision = process.env.AGENTMUX_CONTINUITY_SUPERVISION_PROOF === '1' || supervisionSurface
const verifyContinuation = !managed && !capability && !supervision
const executor = (mode: string) => ({ label: 'Private native continuity fixture', providerId: 'codex', command: path.join(privateRoot, 'fake-codex'), args: [],
  env: { AGENTMUX_FAKE_READY_MODE: mode, ...(managed ? { AGENTMUX_FIXTURE_ROOT: privateRoot } : {}), ...(frontendStartup ? { AGENTMUX_FIXTURE_FRONTEND_FAILURE: '1' } : {}), AGENTMUX_FAKE_NATIVE_RECORD: '1',
    AGENTMUX_FAKE_NATIVE_PRESERVE: '1', AGENTMUX_FAKE_NATIVE_LAUNCH_INPUT: '1', AGENTMUX_FAKE_NATIVE_CONTEXT: 'Original continuity task: retain decision sentinel continuity-body-7f41 and the independent unsent draft.',
    ...(verifyContinuation ? { AGENTMUX_RECOVERY_INPUT_WITNESS: path.join(privateRoot, 'native-input.ndjson') } : {}),
    CODEX_HOME: path.join(privateRoot, 'codex'), AGENTMUX_FAKE_NATIVE_RECORD_DIRECTORY: path.join(privateRoot, 'codex', 'sessions') }, injectAgentMuxGuide: false })
const idleExecutor = executor('before')
const workingExecutor = executor('working-until-resume')
if (verifyContinuation) Object.assign(workingExecutor.env, { AGENTMUX_RECOVERY_END_STATE: 'interrupted' })
if (verifyContinuation) Object.assign(idleExecutor.env, {
  AGENTMUX_FAKE_NATIVE_ACTIVITY_AGE_MS: String(25 * 60 * 60 * 1000)
})
const supervisedExecutor = (mode: string, failure: string) => { const value = executor(mode); return { ...value, env: { ...value.env,
  AGENTMUX_FAKE_NATIVE_RESUME_FAILURE: failure, AGENTMUX_FAKE_NATIVE_RESUME_FAILURE_DIRECTORY: path.join(privateRoot, 'resume-failures') } } }
const config = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Private continuity proof' }],
  executors: { healthy: executor('before'), working: capability ? { ...executor('before'), env: { ...executor('before').env, AGENTMUX_FAKE_OMIT_HANDLE: '1' } }
    : supervision ? supervisedExecutor('working-until-resume', 'once') : workingExecutor, idle: supervision ? supervisedExecutor('before', 'always') : idleExecutor },
  ...(managed ? { continuity: { activeRecovery: 'manual', ...(frontendStartup ? { retryMaxAttempts: 0 } : {}) } } : capability ? { continuity: { activeRecovery: 'manual' } } : supervision ? { continuity: { ...(initialWaitSurface ? { activeRecoveryDelayMs: 300000 } : {}), retryMaxAttempts: 0, retryInitialDelayMs: 30000, retryMaxDelayMs: 30000 } } : {}),
  workspaces: [{ id: 'continuity-workspace', hostId: 'local', name: 'Private continuity proof', path: path.join(privateRoot, 'workspace'), kind: 'folder' }],
  appearance: { terminalTheme: 'graphite' }, browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } }
const store = new AgentMuxFileAgentSessionStore(path.join(privateRoot, 'agent-sessions.json'))
const spatial = new AgentMuxSpatialStateStore(path.join(privateRoot, 'spatial.json'))
const executorOwner = supervision ? new AgentMuxHostExecutorOwner({ path: path.join(privateRoot, 'executors.json'),
  runtimeId: 'continuity-proof-owner', catalog: () => new AgentProviderRegistry().catalog() }) : undefined
const runtime = new RuntimeController(store, connectDesktopAgentMuxHost)
let owner: AgentMuxHeadlessRuntime | undefined
const beganAt = Date.now()
const result: Record<string, any> = { passed: false, phase, pid: process.pid, calls: [], progress: [] }
const step = (label: string) => { const value = { label, elapsedMs: Date.now() - beganAt }; result.progress.push(value); process.stderr.write(JSON.stringify({ phase, ...value }) + '\n') }
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
let win: BrowserWindow, releaseSpatial: (() => void) | undefined
let ids: Record<string, any>, sessions: any[] = []
const client = () => owner!.client
const wait = async (label: string, read: () => any, budget = 20000) => {
  const end = Date.now() + budget
  do { const value = await read(); if (value) return value; await delay(40) } while (Date.now() < end)
  throw new Error('Private continuity condition did not settle: ' + label)
}
ipcMain.handle('native-proof:request', async (_event, operation, ...args) => {
  const call: any = { operation, args }; result.calls.push(call)
  try {
    switch (operation) {
      case 'setup': return { config, phase, ids, sessions, managed }
      case 'snapshot': return runtime.snapshot(config as any)
      case 'providers': return runtime.providerCatalog(args[0])
      case 'history-sources': return runtime.sessionHistorySources(args[0])
      case 'spatial-read': return spatial.readForLayout()
      case 'spatial-commit': return spatial.commit(args[0])
      case 'spatial-retain-labels': return spatial.retainDisplayLabels(args[0])
      case 'attach': return runtime.attachSession(win.webContents.id, args[0], args[1], config as any)
      case 'replay': return runtime.readSessionReplay(win.webContents.id, args[0], args[1])
      case 'detach': return runtime.detachSession(win.webContents.id, args[0])
      case 'resize': return runtime.resizeSessionAttachment(win.webContents.id, args[0], args[1], args[2])
      case 'write': return runtime.write(args[0], args[1], args[2])
      case 'paste': return runtime.paste(args[0], args[1], args[2])
      case 'submit-prompt': return runtime.submitPrompt(args[0], args[1], args[2], args[3], undefined, args[4], args[5], args[6], args[7])
      case 'input-mailbox': return runtime.inputMailbox(args[0], args[1])
      case 'inspect-input': return runtime.inspectInput(args[0], args[1])
      case 'rejoin-input': return runtime.rejoinInputWaiting(args[0], args[1])
      case 'recover': {
        const value = await runtime.recoverSession(args[0], config as any, args[1], args[2], args[3])
        call.result = structuredClone(value); return value
      }
      case 'restart': { const value = await runtime.restartSession(args[0], config as any, args[1], args[2]); call.result = structuredClone(value); return value }
      case 'resolve': return runtime.resolveSession(args[0], config as any)
      case 'refresh': return await runtime.refresh(args[0], config as any)
      case 'control-continuity': return await sessionObservationResult(async () => {
        const value = await runtime.controlContinuity(args[0], args[1]); call.result = structuredClone(value); return value
      })
      case 'stop': return await runtime.stopSession(args[0])
      case 'flush': await win.webContents.session.flushStorageData(); return
      default: throw new Error('Unsupported private boundary: ' + operation)
    }
  } catch (error: any) { call.error = { code: error.code, message: error.message }; throw error }
  finally { call.finished = true }
})
app.whenReady().then(async () => {
  const state = () => win.webContents.executeJavaScript('window.continuityState()')
  try {
    if (executorOwner && phase === 'seed') for (const [executorId, value] of Object.entries(config.executors))
      await executorOwner.configure({ executorId, config: value })
    owner = await startHeadlessAgentMux({ store, stateDirectory: path.join(privateRoot, 'semantic'),
      ...(executorOwner ? { hostExecutorOwner: executorOwner } : {}) })
    runtime.commit(await runtime.prepare(config as any)); step('runtime-prepared')
    if (managed && phase === 'seed') {
      // Confirm the private Runtime before issuing any launch. Only the
      // read-only observation can be retried. Never replay a launch.
      await wait('managed Runtime public Hello', async () => {
        try {
          await client().connect()
          await client().listRuns()
          return true
        } catch (error) {
          if ((error as { code?: string })?.code !== 'CTXMUX_STARTUP_PENDING') throw error
          step('runtime-observation-pending')
          return false
        }
      })
      step('runtime-confirmed')
    }
    if (phase === 'seed') {
      ids = {}
      for (const name of ['healthy', 'working', 'idle']) {
        const launched = await runtime.launchAgent({ hostId: 'local', executorId: name, workspacePath: config.workspaces[0].path }, config as any)
        // Fixture setup includes the private CLI's cold SessionStart and Stop
        // deliveries. The measured recovery below starts with confirmed identities.
        const session = await wait(name + ' native identity', async () => {
          const value = (await store.load()).find(one => one.agentSessionId === launched.session.id)
          return capability && name === 'working' ? value : value?.nativeHandle?.kind === 'provider' && value.semanticStatus?.state === (name === 'working' ? 'working' : 'done') ? value : null
        }, managed ? 90_000 : undefined)
        step('native-ready-' + name)
        ids[name] = { sessionId: session.agentSessionId, run: session.run, nativeHandle: session.nativeHandle }
      }
      if (supervision) for (const name of ['working', 'idle']) {
        await client().stopTerminal(ids[name].run)
        await wait('original private Run ended before hydration: ' + name, async () => (await client().listRuns()).find((run: any) => run.runId === ids[name].run.runId)?.state !== 'running')
      }
      sessions = (await runtime.snapshot(config as any)).sessions
      await fs.writeFile(path.join(privateRoot, 'ids.json'), JSON.stringify(ids))
    } else ids = JSON.parse(await fs.readFile(path.join(privateRoot, 'ids.json'), 'utf8'))
    result.beforeObservedAt = Date.now()
    result.before = (await store.load()).map(one => ({ agentSessionId: one.agentSessionId, run: one.run, nativeHandle: one.nativeHandle, semanticStatus: one.semanticStatus,
      ...(supervision ? { continuity: one.continuity, continuityOperations: one.continuityOperations } : {}) }))
    result.spatialBefore = await spatial.readForLayout()
    if (phase !== 'seed') {
      const expectedFile = managed ? 'managed-expected.json' : capability ? 'capability-expected.json' : supervision ? 'supervision-expected.json' : phase === 'restore' ? 'expected.json' : 'expected-restored.json'
      const expected = JSON.parse(await fs.readFile(path.join(privateRoot, expectedFile), 'utf8'))
      assert.deepEqual(result.spatialBefore, expected.spatial, 'Original spatial document must exist before Renderer hydration')
    }
    win = new BrowserWindow({ width: 1320, height: 880, show: false,
      webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false, preload } })
    win.webContents.on('console-message', (_event, level, message) => { if (level >= 2) process.stderr.write(`Renderer: ${message}\n`) })
    runtime.attach(win.webContents)
    releaseSpatial = spatial.subscribe(value => { if (!win.isDestroyed()) win.webContents.send('agentmux:session-event', { kind: 'native-proof-spatial-state', state: value }) })
    await win.loadFile(html); step('renderer-loaded')
    await wait('actual App and nonempty workface', async () => await win.webContents.executeJavaScript(`window.continuityReady && !window.continuityState().loading && Object.keys(window.continuityState().tabs).length ${capability ? '>= 1' : '=== 2'}`))
    if (managed) {
      const verify = frontendStartup ? verifyFrontendStartupRecovery : verifyManagedSessionRecovery
      await verify({ runtime, store, spatial, win, client, ids, phase, privateRoot, evidence, result, state, wait, delay, config }); result.passed = true; return
    }
    if (capability) {
      await verifyCapabilityRecovery({ runtime, store, spatial, win, client, ids, phase, privateRoot, evidence, result, state, wait, delay, config })
      result.passed = true
      return
    }
    if (initialWaitSurface) {
      await verifyInitialWaitSurface({ runtime, store, spatial, win, client, ids, phase, privateRoot, evidence, result, state, wait, delay, config, nodeExecutable })
      result.passed = true
      return
    }
    if (supervisionSurface) {
      await verifySupervisionSurface({ runtime, store, spatial, win, client, ids, phase, privateRoot, evidence, result, state, wait, delay, config, nodeExecutable })
      result.passed = true
      return
    }
    if (supervision) {
      await verifySupervisionDurability({ runtime, store, spatial, win, client, ids, phase, privateRoot, evidence, result, state, wait, delay, config, nodeExecutable })
      result.passed = true
      return
    }
    if (phase === 'restore') await wait('working same-session native recovery', async () => {
      const value = await state(), session = value.sessions.find((one: any) => one.id === ids.working.sessionId)
      const startup = result.calls.find((call: any) => call.operation === 'recover' &&
        call.args[0].agentSessionId === ids.working.sessionId && call.args[3]?.trigger === 'startup')
      const resumed = startup && session?.continuityOperations?.[startup.args[2]]
      return session?.processState === 'running' && session.control.run.runId !== ids.working.run.runId &&
        resumed?.kind === 'resumed' && resumed.previousRun.runId === ids.working.run.runId &&
        resumed.newRun.runId === session.control.run.runId
    }, 30000)
    result.initial = await wait('original Session projections after the workface is visible', async () => {
      const current = await state()
      return Object.values(ids).every(id => current.sessions.some((session: any) => session.id === id.sessionId)) ? current : null
    })
    step('workface-ready')
    result.runs = await client().listRuns()
    for (const name of ['healthy', 'working', 'idle']) {
      const current = result.initial.sessions.find((one: any) => one.id === ids[name].sessionId)
      assert.ok(current, 'Original Session remains projected: ' + name)
      assert.equal(result.initial.drafts[ids[name].sessionId], `Unsent ${name} draft remains intact`)
      if (phase === 'restore') assert.equal(current.control.run.runId === ids[name].run.runId, name !== 'working', 'Only interrupted working must replace its Run')
    }
    if (phase !== 'seed') {
      const expected = JSON.parse(await fs.readFile(path.join(privateRoot, phase === 'restore' ? 'expected.json' : 'expected-restored.json'), 'utf8'))
      for (const key of ['tabs', 'layouts', 'drafts', 'focus', 'activeWorkspaceId']) assert.deepEqual(result.initial[key], expected[key], key + ' must survive process restart')
      if (phase === 'reconnect') for (const previous of expected.sessions) {
        assert.deepEqual(result.initial.sessions.find((one: any) => one.id === previous.id)?.control.run, previous.control.run, 'Reconnecting must keep every recovered Run')
      }
      result.recoveryInput = await wait('post-launch continuation has an accepted input receipt', async () => {
        const working = (await store.load()).find(one => one.agentSessionId === ids.working.sessionId)
        return Object.values(working?.continuityOperations ?? {}).find((one: any) => one.recoveryDelivery?.phase === 'accepted')
      }, 30000)
      const delivery = result.recoveryInput.recoveryDelivery
      assert.equal(result.recoveryInput.interruption.state, 'interrupted')
      assert.equal(result.recoveryInput.interruption.source, 'native-protocol')
      assert.deepEqual(result.recoveryInput.previousRun, ids.working.run)
      assert.deepEqual(delivery.key.expectedRun, result.recoveryInput.newRun)
      assert.equal(result.recoveryInput.launchInput, undefined)
      assert.equal(delivery.reminder.selected, false)
      assert.equal(delivery.systemContext, undefined)
      assert.equal(delivery.continuation.selected, true)
      assert.equal(delivery.continuation.text, '<amux:continue />')
      assert.equal(delivery.continuation.status, 'accepted')
      assert.deepEqual(delivery.continuation.receiptRef, delivery.key)
      assert.deepEqual(delivery.receipt.key, delivery.key)
      assert.equal(delivery.receipt.status, 'terminal-confirmed')
      const submitted = await client().inspectAgentPromptSubmission(delivery.key)
      assert.equal(submitted?.admission?.acknowledged, true)
      assert.equal(submitted?.terminalPromptSubmission?.submit.acknowledged, true)
      assert.deepEqual(submitted?.terminalPromptSubmission?.run, delivery.key.expectedRun)
      assert.deepEqual(submitted?.admission?.inputKey, delivery.key)
      assert.equal(submitted?.admission?.intent?.prompt, delivery.continuation.text)
      assert.equal(submitted?.admission?.intent?.message?.userContent, delivery.continuation.text)
      assert.equal(submitted?.admission?.intent?.message?.systemContext, undefined)
      result.rendererRecoveryInput = await wait('actual Renderer consumes the settled original input receipt', async () => {
        const value = await state(), session = value.sessions.find((one: any) => one.id === ids.working.sessionId)
        const projected = session?.continuityOperations?.[result.recoveryInput.operationId]?.recoveryDelivery
        return projected?.phase === 'accepted' ? projected : false
      })
      assert.deepEqual(result.rendererRecoveryInput.key, delivery.key)
      if (phase === 'reconnect') assert.deepEqual(delivery, expected.recoveryInput.recoveryDelivery, 'Client restart preserves the original delivery and does not recompose or replay it')
    }
    if (phase === 'restore') {
      const auto = result.calls.filter((call: any) => call.operation === 'recover' && call.args[0].agentSessionId === ids.working.sessionId)
      assert.ok(auto.length > 0 && auto.some((call: any) => call.args[3]?.trigger === 'startup'), 'Actual initialize must submit Core startup intent')
      const workingProjection = result.initial.sessions.find((one: any) => one.id === ids.working.sessionId)
      assert.ok(auto.some((call: any) => workingProjection.continuityOperations?.[call.args[2]]?.kind === 'resumed'),
        'Actual Renderer consumes the retained result of the same startup operation')
      assert.equal(await win.webContents.executeJavaScript('window.continuitySendIdle()'), true, 'Actual Store accepts fresh explicit input for the retained idle Session')
      result.manualExecution = await wait('fresh input restores and submits', async () => {
        const value = await state(), session = value.sessions.find((one: any) => one.id === ids.idle.sessionId)
        if (session?.processState !== 'running' || session.control.run.runId === ids.idle.run.runId) return false
        const replay = await client().readRunReplay(session.control.run)
        const output = Buffer.concat(replay.replay.map((chunk: any) => Buffer.from(chunk.dataBytes))).toString('utf8')
        const witness = JSON.parse(output.match(/codex-launch-input:([^\r\n]+)/u)?.[1] ?? 'null')
        const original = (await store.load()).find(one => one.agentSessionId === ids.idle.sessionId)
        const packet = Object.values(original?.continuityOperations ?? {}).find(one => one.trigger === 'input')?.launchInput
        return witness && packet?.state === 'launch-carried' && witness.prompt === packet.prompt ? { session, output, witness, packet } : false
      }, 30000)
      assert.equal(result.manualExecution.output.split('codex-launch-input:').length - 1, 1, 'The native process consumes the original fresh launch prompt exactly once')
      assert.equal(result.manualExecution.output.includes('codex-submit:'), false, 'Launch-carried input must never be sent again through PTY')
      assert.equal(result.manualExecution.output.includes('codex-dropped-pre-ready-payload'), false)
      assert.equal(result.calls.filter((call: any) => call.operation === 'submit-prompt' && call.args[0].agentSessionId === ids.idle.sessionId).length, 0)
      result.manualInputReceipt = result.manualExecution.packet
      assert.equal(result.manualInputReceipt.input.prompt, 'Fresh explicit input resumes the retained idle conversation')
      assert.equal(result.manualInputReceipt.message.userContent, result.manualInputReceipt.input.prompt)
      assert.equal(result.manualInputReceipt.prompt, result.manualExecution.witness.prompt)
      assert.deepEqual(result.manualInputReceipt.key.expectedRun, result.manualExecution.session.control.run)
      const projected = (await state()).queues[ids.idle.sessionId]?.find((one: any) => one.operationId === result.manualInputReceipt.input.submissionId)
      assert.equal(projected?.resumeInputReceipt?.state, 'launch-carried', 'The actual queue consumes the truthful carrier receipt')
      assert.equal(projected.archived, true)
      assert.equal(projected.inputReceipt, undefined, 'No synthetic terminal input journal ACK is used')
      result.afterManualInput = await state()
      assert.equal(result.afterManualInput.drafts[ids.idle.sessionId], result.initial.drafts[ids.idle.sessionId], 'Explicit new input cannot overwrite the independently retained draft')
      const manual = result.calls.filter((call: any) => call.operation === 'recover' && call.args[0].agentSessionId === ids.idle.sessionId)
      assert.ok(manual.some((call: any) => call.args[3]?.trigger === 'input'), 'Fresh Store input must submit a typed input recovery intent')
    }
    step('before-workface-flush')
    await win.webContents.executeJavaScript('window.continuityFlush()'); step('workface-flushed')
    result.finalSpatial = await spatial.readForLayout()
    const stored = await store.load()
    result.persisted = stored.map((one: any) => ({ agentSessionId: one.agentSessionId, run: one.run, nativeHandle: one.nativeHandle,
      semanticStatus: one.semanticStatus, continuityOperations: one.continuityOperations }))
    const healthy = result.persisted.find((one: any) => one.agentSessionId === ids.healthy.sessionId)
    assert.equal(Object.values(healthy.continuityOperations ?? {}).some((one: any) => Boolean(one.recoveryDelivery)), false, 'Healthy reattachment never schedules a recovery turn')
    if (phase === 'restore') {
      const idle = result.persisted.find((one: any) => one.agentSessionId === ids.idle.sessionId)
      const inputRecovery: any = Object.values(idle.continuityOperations ?? {}).find((one: any) => one.trigger === 'input')
      assert.ok(inputRecovery)
      assert.deepEqual(inputRecovery.recoveryInputs, { reminder: '', continuation: '' }, 'Fresh explicit input does not schedule an extra recovery turn')
      assert.equal(inputRecovery.recoveryDelivery, undefined)
    }
    result.healthyTerminal = await wait('original healthy terminal is readable', async () => {
      const value = await win.webContents.executeJavaScript('window.continuityTerminalState("healthy")')
      return value?.observation?.liveReady && value.observation.visible && value.text.includes('codex-ready:') ? value : false
    })
    await win.webContents.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
    await fs.writeFile(path.join(evidence, phase + '-workface.png'), (await win.capturePage()).toPNG())
    if (phase === 'restore') {
      const originalStore = await store.load()
      result.launchReceiptPresentation = await win.webContents.executeJavaScript('window.continuityShowLaunchReceipt()')
      await fs.writeFile(path.join(evidence, 'launch-input-receipt.png'), (await win.capturePage()).toPNG())
      await win.webContents.executeJavaScript('window.continuityHideLaunchReceipt()')
      await win.webContents.executeJavaScript('window.continuityFlush()')
      result.finalSpatial = await spatial.readForLayout()
      result.noticePresentation = await win.webContents.executeJavaScript('window.continuityShowNotice()')
      assert.equal(result.noticePresentation.draft, result.initial.drafts[ids.working.sessionId])
      await fs.writeFile(path.join(evidence, 'recovery-input-notice.png'), (await win.capturePage()).toPNG())
      await win.webContents.executeJavaScript('window.continuityHideNotice()')
      const afterPresentation = (await store.load()).find(one => one.agentSessionId === ids.working.sessionId)
      const beforePresentation = originalStore.find(one => one.agentSessionId === ids.working.sessionId)
      assert.deepEqual(afterPresentation?.continuityOperations?.[result.noticePresentation.operationId]?.recoveryDelivery,
        beforePresentation?.continuityOperations?.[result.noticePresentation.operationId]?.recoveryDelivery, 'Presentation-only notice fixture cannot alter the real Core receipt')
    }
    if (phase === 'seed') await fs.writeFile(path.join(privateRoot, 'expected.json'), JSON.stringify({ ...result.initial, spatial: result.finalSpatial }))
    if (phase === 'restore') await fs.writeFile(path.join(privateRoot, 'expected-restored.json'), JSON.stringify({ ...result.afterManualInput, spatial: result.finalSpatial, recoveryInput: result.recoveryInput }))
    result.passed = true
  } catch (error: any) {
    result.failure = { name: error.name, message: error.message, stack: error.stack }
    if (managed) result.nativeFixtureEvents = await fs.readFile(path.join(privateRoot, 'managed-native.jsonl'), 'utf8').catch(() => '')
    if (win && !win.isDestroyed()) result.observationAtFailure = await state().catch(() => null)
    result.runFailureEvidence = await Promise.all((await owner?.client.listRuns().catch(() => []) ?? []).map(async run => {
      const replay = await client().readRunReplay({ runId: run.runId }).catch(() => null)
      return { runId: run.runId, pid: run.pid, state: run.state, output: replay ? Buffer.concat(replay.replay.map((chunk: any) => Buffer.from(chunk.dataBytes))).toString('utf8').slice(-12000) : null }
    }))
  } finally {
    releaseSpatial?.()
    step('before-runtime-dispose')
    const cleanupFailures = []
    try { await runtime.dispose() } catch (error) { cleanupFailures.push(String(error)) }
    try { await owner?.stop() } catch (error) { cleanupFailures.push(String(error)) }
    if (cleanupFailures.length) { result.cleanupFailure = cleanupFailures; result.passed = false }
    step('runtime-disposed')
    await fs.writeFile(path.join(evidence, phase + '.json'), JSON.stringify(result, null, 2))
    step('before-window-destroy')
    if (win && !win.isDestroyed()) win.destroy()
    step('before-app-exit')
    app.exit(result.passed ? 0 : 1)
  }
})
