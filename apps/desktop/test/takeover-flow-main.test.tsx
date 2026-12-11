// @vitest-environment happy-dom
import { bridge, owningBridge } from './helpers/first-execution-ipc-bridge'
import { act } from 'react'
import { webcrypto } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdir, readFile, readdir, rename, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import { mintObjectId } from '@agentmux/core/object-id'
import { ScratchTopics } from '@agentmux/host/mote-resources'
import { homeZoneId, SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { topicContentSpaceId } from '../../../apps/host/src/topic-categories'
import { spatialAgentOpenRecord } from '../../../packages/core/src/spatial-state'
import { createTakeoverOwnerFixture } from '../../../packages/core/test/helpers/takeover-owner'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client'
import { AgentMuxHostedRuntimeService } from '../../../packages/core/src/hosted-runtime-service'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { WorkbenchUserStateStore } from '../src/main/workbench-user-state'
import { WorkbenchUserDatabase } from '../src/main/workbench-user-database'
import { SessionTakeoverSurface } from '../src/renderer/src/components/SessionTakeoverSurface'
import { CalendarScheduleControl } from '../src/renderer/src/components/CalendarScheduleControl'
import { api } from '../src/renderer/src/lib/api'
import { checkpointAgentOperations, useAppStore } from '../src/renderer/src/store'
import { continueTakeoverOperation, type TakeoverSource } from '../src/renderer/src/lib/session-takeover'
import { cancelTakeoverOperation } from '../src/renderer/src/lib/session-takeover-cancellation'
import { beginAgentOperation, inspectAgentOperation } from '../src/renderer/src/lib/agent-operation-feedback'
import { takeoverCancellationRecord } from '../../../packages/core/src/agent-takeover-cancellation-record'
import { agentOperationKey, restoredAgentOperations, type AgentOperationFeedback, type AgentOperationReferences } from '../src/renderer/src/lib/agent-operation'
import { ContinuousProgressLoopManager } from '../../host/src/continuous-progress-loop-manager'
import { ContinuousProgressLoopStore } from '../../host/src/continuous-progress-loop-store'
import { createMoteScheduleThreads } from '../../host/src/mote-schedule-threads'
import { createAutomationAgentOwner } from '../../host/src/automation-owner'
import { createGoalRuntime } from '../../host/src/goal-runtime'

const cleanup: Array<() => unknown | Promise<unknown>> = []
let f: Awaited<ReturnType<typeof createTakeoverOwnerFixture>>, source: TakeoverSource, contents: ScratchTopics
let main: Awaited<ReturnType<typeof owningBridge>>
let automation: ContinuousProgressLoopManager
let automationStore: ContinuousProgressLoopStore
let automationPath: string
beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  f = await createTakeoverOwnerFixture(cleanup, { recipientIdentity: true, motePorts({ root, client }) {
    automationPath = join(root, 'automation.sqlite')
    automationStore = new ContinuousProgressLoopStore(automationPath)
    const execution = createGoalRuntime({ clients: () => [{ hostId: 'local', client }], checkIn: async () => {
      throw Error('No quiet Check-in is due')
    } })
    automation = new ContinuousProgressLoopManager(automationStore, async () => {
      throw Error('No Automation has reached its due time')
    }, undefined, execution.observeContinuousProgress, { saveFutureIntent: async () => { throw Error('The test schedule has a confirmed Thread') } })
    automation.setMoteScheduleThreads(createMoteScheduleThreads({ path: join(root, 'threads.sqlite'), client: () => client,
      resource: async work => ({ path: (work.kind === 'workspace' ? work.space : work.mote).expectedResource.workspacePath, executors: () => [] }),
      launch: async () => { throw Error('No scheduled Thread launch was authorized during handoff') } }))
    automation.setAutomationAgentOwner(createAutomationAgentOwner(() => client))
    cleanup.push(() => automation.stop())
    return { schedules: automation, progress: { call: automation.callProgress.bind(automation) } }
  } })
  automation.setOriginalScheduleSpaceReader(async target => ({ spaceId: f.a.spaceId, zoneId: f.a.zoneId, expectedResource: {
    hostId: target.hostId, workspaceId: 'project-a', workspacePath: target.workspacePath
  } }))
  const spatial = (await f.spatial.read())!, graph = spatial.graph
  graph.resources['region:original-region'] = { ...graph.resources['region:original-region'] as object,
    agentPresentation: { sessionId: f.source.agentSessionId, agentSessionId: f.source.agentSessionId, hostId: 'local' } }
  await f.spatial.commit({ expectedRevision: spatial.revision, graph })
  // Only the Main frame adapter is proxied. The semantic Host still owns its original client.
  const forwardRpc: NonNullable<AgentMuxHostedClient['forwardRpc']> = (method, params, context = {}, fence) => f.rpc.call(method, params,
    { ...(context.signal ? { signal: context.signal } : {}), ...(fence ? { runtimeFence: fence } : {}) })
  const client = new Proxy(f.client, { get(target, key) {
    if (key === 'forwardRpc') return forwardRpc
    const value = Reflect.get(target, key, target)
    return typeof value === 'function' ? value.bind(target) : value
  }, has(target, key) { return key === 'forwardRpc' || Reflect.has(target, key) } })
  const config = { ...composerConfig, executors: { codex: { ...composerConfig.executors.codex!,
    command: process.execPath, injectAgentMuxGuide: false } }, workspaces: [
    { id: 'project-a', hostId: 'local', path: f.source.workspacePath, name: 'Original Project', kind: 'folder' as const },
    { id: 'project-b', hostId: 'local', path: f.directory, name: 'Destination Project', kind: 'folder' as const }
  ] }
  // Native image decoding is outside this content-only fixture; files use the real Host owner.
  contents = new ScratchTopics()
  main = await owningBridge({ client, store: f.store, config,
    scratchTopics: contents as unknown as Required<NonNullable<Parameters<typeof owningBridge>[0]>>['scratchTopics'],
    publicCoreEndpointPath: f.endpointPath, spatialStatePath: f.spatial.path })
  cleanup.push(() => main.dispose())
  // Each case opens a fresh Main database while this worker retains its Renderer storage adapter.
  // Establish both draft sections before the adapter can send its next incremental draft write.
  const baseline = { state: { agentComposerDrafts: {}, agentComposerNotes: {} }, version: 1 }
  await main.workbenchUserState.write(JSON.stringify(baseline))
})
const dom = composerDOM()
beforeEach(async () => {
  useAppStore.setState({ loading: true, sessions: [], tabs: {}, layouts: {}, agentNames: {},
    agentOperations: {}, spatialRequests: {}, agentComposerDrafts: {}, scratchTopicSnapshots: {} })
  cleanup.push(await useAppStore.getState().initialize())
  await vi.waitFor(async () => expect(await f.client.readAgentSession(f.source.agentSessionId)).toMatchObject({
    agentSessionId: f.source.agentSessionId, run: f.source.run
  }))
  f.source = (await f.client.readAgentSession(f.source.agentSessionId))!
  await vi.waitFor(() => expect(useAppStore.getState().tabs['original-tab']?.regions['original-region']).toMatchObject({ kind: 'agent', sessionId: f.source.agentSessionId }))
  const session = useAppStore.getState().sessions.find(item => item.kind === 'agent' && item.control.agentSessionId === f.source.agentSessionId)!
  expect(session?.kind).toBe('agent')
  useAppStore.getState().setAgentComposerDraft(session.id, 'Keep the unsent original Main-chain draft.')
  await checkpointAgentOperations()
  source = { kind: 'session', agentSessionId: f.source.agentSessionId, presentationSessionId: session.id,
    expectedRun: { ...f.source.run }, hostId: 'local', cwd: f.source.workspacePath, executorId: 'codex',
    label: 'Original work', diagnostic: '', origin: {
      workspaceId: 'project-a', tabGroupId: 'original-group', tabId: 'original-tab', regionId: 'original-region'
    } }
})
afterEach(async () => {
  await useAppStore.getState().retryWorkbenchSave()
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.unstubAllEnvs()
})
afterAll(() => vi.unstubAllGlobals())

function retained(): Extract<AgentOperationFeedback, { kind: 'takeover' }> {
  const operations = Object.values(useAppStore.getState().agentOperations)
    .filter((item): item is Extract<AgentOperationFeedback, { kind: 'takeover' }> => item.kind === 'takeover')
  expect(operations).toHaveLength(1)
  return operations[0]!
}
// Wait for the first Main response, then check its actual phase and receipts without retrying a wrong result.
async function firstTakeoverResult() {
  await act(async () => {
    await vi.waitFor(() => expect(retained().phase).not.toBe('pending'), { timeout: 10_000 })
  })
  return retained()
}
async function chooseTargetAndAgent(closeSource = false, transfer = false, sameWorkspace = transfer) {
  await dom.render(<SessionTakeoverSurface source={source} active onClose={() => {}} />)
  const checkbox = document.querySelector<HTMLInputElement>('[data-handoff-choice="close-original"] input')!
  expect(checkbox.checked).toBe(false)
  if (closeSource) await act(async () => checkbox.click())
  const transferChoice = [...document.querySelectorAll<HTMLLabelElement>('.session-takeover__handoff-options label')]
    .find(label => label.textContent?.trim() === 'Transfer Automation')?.querySelector('input')
  expect(transferChoice?.checked).toBe(false)
  if (transfer) await act(async () => transferChoice!.click())
  const trigger = document.querySelector<HTMLButtonElement>('[aria-label="Takeover destination"]')!
  expect(trigger).not.toBeNull()
  await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"][data-value]')].find(item => {
    if (!item.dataset.value) return false
    const target = JSON.parse(item.dataset.value)
    const place = sameWorkspace ? f.a : f.b
    return target.spaceId === place.spaceId && target.zoneId === place.zoneId && target.displayWorkspaceId === 'project-a' && target.groupId === 'original-group'
  })
  expect(option).toBeDefined()
  await act(async () => option!.click())
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('button.agent-pick[data-executor-id="codex"]')).not.toBeNull())
  await act(async () => document.querySelector<HTMLButtonElement>('button.agent-pick[data-executor-id="codex"]')!.click())
}

it('reads saved choices when opening Derive and freezes the choices confirmed this time', async () => {
  const config = useAppStore.getState().config!
  useAppStore.setState({ config: { ...config, agentDerivedActions: { handoffDefaults: { 'take-over': ['close-original'] } } } })
  await dom.render(<SessionTakeoverSurface source={source} active onClose={() => {}} />)
  const close = document.querySelector<HTMLInputElement>('[data-handoff-choice="close-original"] input')!
  const transfer = document.querySelector<HTMLInputElement>('[data-handoff-choice="transfer-automation"] input')!
  expect(close.checked).toBe(true)
  expect(transfer.checked).toBe(false)
  expect(bridge.invoke.mock.calls.some(call => call[0] === 'spatial:openAgent')).toBe(false)
  await act(async () => close.click())
  await act(async () => useAppStore.setState({ config: { ...config, agentDerivedActions: { handoffDefaults: { 'take-over': ['transfer-automation'] } } } }))
  expect(close.checked).toBe(false)
  expect(transfer.checked).toBe(false)
  await vi.waitFor(() => expect(document.querySelector('button.agent-pick[data-executor-id="codex"]')).not.toBeNull())
  await act(async () => document.querySelector<HTMLButtonElement>('button.agent-pick[data-executor-id="codex"]')!.click())
  const operation = await firstTakeoverResult()
  expect(operation.phase).toBe('succeeded')
  expect(operation.takeoverSource.coreRequest?.content).toMatchObject({ kind: 'takeover-agent', source: { agentSessionId: source.agentSessionId } })
  const request = operation.takeoverSource.coreRequest!.content
  expect(request.kind === 'takeover-agent' && request.source.closeOperationId).toBeUndefined()
  expect(request.kind === 'takeover-agent' && request.source.automationOperationId).toBeUndefined()
  await originalPreserved()
})

it('confirms an empty Automation transfer across directories before closing only the selected source', async () => {
  const starts = f.started.length
  await chooseTargetAndAgent(true, true, false)
  const operation = await firstTakeoverResult(), report = operation.report!
  expect(report.agent?.cwd).not.toBe(f.source.workspacePath)
  expect(report.agent?.takeoverRecipient?.handoff).toBe('confirmed')
  expect(operation.phase, JSON.stringify(report.issues)).toBe('succeeded')
  const transfer = report.automationTransfer
  expect(transfer).toMatchObject({ sourceSessionId: f.source.agentSessionId, recipientSessionId: report.agent!.agentSessionId,
    operationId: report.agent!.takeover!.source.automationOperationId, arrangementIds: [] })
  expect(report.sourceStop).toMatchObject({ agentSessionId: f.source.agentSessionId, expectedRun: f.source.run })
  const inspection = await f.rpc.call('space.inspect', { target: { operationId: operation.operationId } })
  expect(inspection.request?.report?.automationTransfer).toEqual(transfer)
  expect((await f.rpc.call('agent.open', operation.takeoverSource.coreRequest!)).automationTransfer).toEqual(transfer)
  expect(f.started).toHaveLength(starts + 1)
})

it('retains a paused arrangement and the source when Automation would cross execution directories', async () => {
  const target = { hostId: 'local', agentSessionId: f.source.agentSessionId, providerId: f.source.providerId, workspacePath: f.source.workspacePath }
  const { schedule } = await f.rpc.call('schedule.create', { operationId: 'owned-rule', target, everyMs: 10_800_000, prompt: 'Retained instruction' })
  const { schedule: paused } = await f.rpc.call('schedule.pause', { operationId: 'pause-rule', scheduleId: schedule.loopId, expectedRevision: 1 })
  await chooseTargetAndAgent(true, true, false)
  const operation = await firstTakeoverResult(), report = operation.report!
  expect(report.agent?.takeoverRecipient?.handoff).toBe('confirmed')
  expect(report.issues).toContainEqual(expect.objectContaining({ step: 'automation-transfer', message: expect.stringContaining('execution directory') }))
  expect(report.automationTransfer).toBeUndefined()
  expect(report.sourceStop).toBeUndefined()
  expect(await f.client.readAgentSession(f.source.agentSessionId)).toMatchObject({ run: f.source.run })
  expect((await f.rpc.call('schedule.inspect', { scheduleId: schedule.loopId })).schedule).toEqual(paused)
  expect(await automationStore.readAutomationTransfer(report.agent!.takeover!.source.automationOperationId!)).toBeNull()
})

it('keeps the confirmed handoff visible on inspection and continues only the selected source actions', async () => {
  const starts = f.started.length
  const transfer = automation.takeoverAutomation.bind(automation)
  const attempt = vi.spyOn(automation, 'takeoverAutomation').mockImplementationOnce(async (input, advance) => {
    if (!advance) return transfer(input)
    throw Error('Transfer owner unavailable')
  })
  await chooseTargetAndAgent(true, true, false)
  const { report, ...held } = await firstTakeoverResult()
  expect(report?.agent?.takeoverRecipient?.handoff).toBe('confirmed')
  expect(report?.automationTransfer).toBeUndefined()
  expect(report?.sourceStop).toBeUndefined()
  const reviewCard = () => document.querySelector('.session-takeover__promotion-path')!
  expect(reviewCard().querySelector('h3')?.textContent).toBe('Handoff confirmed')
  expect(reviewCard().textContent).toContain('Closing the original session requires a confirmed transfer.')
  expect(reviewCard().textContent).not.toContain('Agent acceptance is unconfirmed')
  expect(document.body.textContent).not.toContain('Unfinished Takeovers')
  const writes = () => attempt.mock.calls.filter(([, advance]) => advance).map(([input]) => input)
  const originalWrite = writes()[0]!
  expect(writes()).toHaveLength(1)
  await act(async () => {
    useAppStore.setState({ agentOperations: restoredAgentOperations({
      [agentOperationKey(held)]: { ...held, phase: 'unconfirmed' }
    }) })
  })
  await dom.render(<SessionTakeoverSurface key="review-source-actions" source={source} active onClose={() => {}} />)
  const review = [...document.querySelectorAll('button')].find(button => button.textContent?.includes('Review original Takeover'))!
  await act(async () => { review.closest('details')!.open = true; review.click() })
  await vi.waitFor(() => expect(reviewCard()?.querySelector('h3')?.textContent).toBe('Handoff confirmed'))
  expect(reviewCard().textContent).toContain('Open created Agent')
  expect(writes()).toHaveLength(1)
  expect(await f.client.readAgentSession(f.source.agentSessionId)).toMatchObject({ run: f.source.run })
  const resume = [...reviewCard().querySelectorAll('button')].find(button => button.textContent === 'Continue transfer and close original')!
  await act(async () => resume.click())
  await act(async () => {
    await vi.waitFor(() => expect(retained().phase).toBe('succeeded'), { timeout: 10_000 })
  })
  expect(retained().operationId).toBe(held.operationId)
  expect(writes()).toEqual([originalWrite, originalWrite])
  expect(retained().report?.sourceStop?.expectedRun).toEqual(f.source.run)
  expect(reviewCard().textContent).toContain('No Automation to transfer.')
  expect(reviewCard().textContent).toContain('Original session closed.')
  expect(f.started).toHaveLength(starts + 1)
})

it('transfers the original automation through Derive and confirms the separate Stop only after the transfer', async () => {
  const target = { hostId: 'local', agentSessionId: f.source.agentSessionId, providerId: f.source.providerId, workspacePath: f.source.workspacePath }
  const { schedule } = await f.rpc.call('schedule.create', { operationId: 'retained-automation', target, everyMs: 10_800_000, prompt: 'Original scheduled instruction' })
  const { schedule: paused } = await f.rpc.call('schedule.pause', { operationId: 'original-pause', scheduleId: schedule.loopId, expectedRevision: 1 })
  const progress = await automation.create({ ...target, intervalMs: 10_800_000, prompt: 'Original progress instruction', operationId: 'retained-progress' })
  expect(progress.targetAgentId).toBe(schedule.targetAgentId)
  const save = automationStore.save.bind(automationStore)
  const lostAcknowledgement = vi.fn()
  vi.spyOn(automationStore, 'save').mockImplementation(async (records, edits, transfer) => {
    await save(records, edits, transfer)
    if (transfer) {
      lostAcknowledgement()
      throw Error('Lost acknowledgement after the original transfer was committed')
    }
  })
  await chooseTargetAndAgent(true, true)
  const operation = await firstTakeoverResult(), report = operation.report!
  expect(report?.agent?.takeoverRecipient?.handoff).toBe('confirmed')
  const recipientSessionId = report.agent!.agentSessionId
  expect(report.automationTransfer).toMatchObject({ sourceSessionId: target.agentSessionId, recipientSessionId,
    sourceAgentId: schedule.targetAgentId, arrangementIds: expect.arrayContaining([schedule.loopId, progress.loopId]) })
  expect(operation.phase).toBe('succeeded')
  expect(report.automationTransfer!.arrangementIds).toHaveLength(2)
  expect(report.sourceStop?.agentSessionId).toBe(target.agentSessionId)
  const { schedule: moved } = await f.rpc.call('schedule.inspect', { scheduleId: schedule.loopId })
  expect(moved).toMatchObject({ loopId: schedule.loopId, agentSessionId: recipientSessionId, targetAgentId: report.automationTransfer!.recipientAgentId,
    prompt: schedule.prompt, nextCheckAt: schedule.nextCheckAt, status: 'paused', revision: paused.revision! + 1 })
  const { loops } = await f.rpc.call('agent.progress.list', { target: { ...target, agentSessionId: recipientSessionId } })
  expect(loops).toMatchObject([{ loopId: progress.loopId, targetAgentId: report.automationTransfer!.recipientAgentId,
    agentSessionId: recipientSessionId, nextCheckAt: progress.nextCheckAt, status: 'active' }])
  const inspect = await f.rpc.call('space.inspect', { target: { operationId: operation.operationId } })
  expect(inspect.request?.report?.automationTransfer).toEqual(report.automationTransfer)
  const replay = await f.rpc.call('agent.open', operation.takeoverSource.coreRequest!)
  expect(replay.automationTransfer).toEqual(report.automationTransfer)
  expect((await f.rpc.call('schedule.inspect', { scheduleId: schedule.loopId })).schedule).toEqual(moved)
  expect(lostAcknowledgement).toHaveBeenCalledOnce()
})

it.each([false, true])('releases Automation after a proven rollback and continues the same Derive request (first observation lost: %s)', async loseObservation => {
  const target = { hostId: 'local', agentSessionId: f.source.agentSessionId, providerId: f.source.providerId, workspacePath: f.source.workspacePath }
  const { schedule } = await f.rpc.call('schedule.create', { operationId: 'source-schedule-before-rollback', target, everyMs: 10_800_000, prompt: 'Original schedule' })
  const save = automationStore.save.bind(automationStore)
  const reads = vi.spyOn(automationStore, 'readAutomationTransfer')
  vi.spyOn(automationStore, 'save').mockImplementation(async (records, edits, transfer) => {
    if (transfer) {
      if (loseObservation) reads.mockRejectedValueOnce(Error('The original receipt read is unavailable'))
      throw Error('The original transfer did not commit')
    }
    await save(records, edits)
  })
  await chooseTargetAndAgent(true, true)
  const original = await firstTakeoverResult()
  expect(original.phase).toBe('partial')
  expect(original.report?.issues).toEqual(expect.arrayContaining([expect.objectContaining({ step: 'automation-transfer' })]))
  expect(original.report?.sourceStop).toBeUndefined()
  const inspection = await f.rpc.call('space.inspect', { target: { operationId: original.operationId } })
  expect(inspection.request?.report?.automationTransfer).toBeUndefined()
  await originalPreserved()
  const { schedule: paused } = await f.rpc.call('schedule.pause',
    { scheduleId: schedule.loopId, expectedRevision: schedule.revision!, operationId: 'pause-after-confirmed-rollback' })
  expect(paused).toMatchObject({ loopId: schedule.loopId, status: 'paused', agentSessionId: target.agentSessionId })
  vi.mocked(automationStore.save).mockRestore()
  const continued = await f.rpc.call('agent.open', original.takeoverSource.coreRequest!)
  expect(continued.automationTransfer?.arrangementIds).toEqual([schedule.loopId])
  expect(continued.sourceStop?.agentSessionId).toBe(target.agentSessionId)
  expect((await f.rpc.call('schedule.inspect', { scheduleId: schedule.loopId })).schedule)
    .toMatchObject({ loopId: schedule.loopId, status: 'paused', nextCheckAt: schedule.nextCheckAt, agentSessionId: continued.agent!.agentSessionId })
})

it.each([0, 64])('settles the original Automation transfer on inspection with %i unrelated arrangements', async unrelated => {
  const target = { hostId: 'local', agentSessionId: f.source.agentSessionId, providerId: f.source.providerId, workspacePath: f.source.workspacePath }
  const createProgress = { target, intervalMs: 10_800_000, prompt: 'Original progress', operationId: 'progress-before-uncertain-ack' }
  const { schedule } = await f.rpc.call('schedule.create', { operationId: 'schedule-before-uncertain-ack', target, everyMs: 10_800_000, prompt: 'Original schedule' })
  const created = await f.rpc.call('agent.progress.create', createProgress)
  if (!('loop' in created)) throw Error('The source must own the initial progress loop')
  const progress = created.loop
  const unrelatedRecords = Array.from({ length: unrelated }, (_, index) => ({
    ...progress, loopId: 'unrelated-progress-' + index, creationOperationId: 'unrelated-create-' + index,
    agentSessionId: 'unrelated-session-' + index, targetAgentId: 'unrelated-agent-' + index,
    prompt: 'Unrelated progress prompt '.repeat(200)
  }))
  await automationStore.save(unrelatedRecords)

  const reads = vi.spyOn(automationStore, 'readAutomationTransfer')
  const save = automationStore.save.bind(automationStore)
  const writes = vi.spyOn(automationStore, 'save').mockImplementation(async (records, edits, transfer) => {
    await save(records, edits, transfer)
    if (!transfer) return
    reads.mockRejectedValueOnce(Error('The first transfer receipt read is unavailable'))
    throw Error('Transfer acknowledgement was lost after the original commit')
  })
  await chooseTargetAndAgent(true, true)
  const operation = await firstTakeoverResult()
  expect(operation.phase).toBe('partial')
  const recipient = { ...target, agentSessionId: operation.report!.agent!.agentSessionId }
  expect(operation.report?.automationTransfer).toBeUndefined()
  expect(operation.report?.sourceStop).toBeUndefined()
  expect(await f.client.readAgentSession(target.agentSessionId)).not.toBeNull()
  expect(writes.mock.calls.filter(([, , transfer]) => transfer).map(([rows]) => rows.map(row => row.loopId).sort()))
    .toEqual([[progress.loopId, schedule.loopId].sort()])

  const spatialBefore = (await f.spatial.read())!.revision
  const before = await stat(automationPath)
  reads.mockClear()
  writes.mockClear()
  if (unrelated === 0) {
    await expect(f.rpc.call('agent.progress.create', { ...createProgress, target: recipient,
      operationId: 'competing-recipient-progress' })).rejects.toMatchObject({ code: 'SCHEDULE_TRANSFER_INPUT_UNCONFIRMED' })
  }
  // The original caller can confirm creation. Only the recipient can read its live loop.
  expect(await f.rpc.call('agent.progress.create', createProgress)).toEqual({
    creationReceipt: { target, operationId: createProgress.operationId, requestDigest: progress.creationRequestDigest },
    diskDurability: 'confirmed'
  })
  const sql = [] as string[]
  const prepare = DatabaseSync.prototype.prepare
  const queries = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, query: string) {
    if (/\b(automation_transfers|arrangements)\b/u.test(query)) sql.push(query)
    return prepare.call(this, query)
  })
  const inspection = await f.rpc.call('space.inspect', { target: { operationId: operation.operationId } }).finally(() => queries.mockRestore())
  const receipt = inspection.request?.report?.automationTransfer
  expect(receipt?.arrangementIds.slice().sort()).toEqual([progress.loopId, schedule.loopId].sort())
  expect(inspection.request?.report?.sourceStop).toBeUndefined()
  expect(reads.mock.calls).toEqual([[receipt!.operationId]])
  expect(sql.filter(query => !query.includes('sqlite_schema'))).toEqual([expect.stringMatching(/\bFROM automation_transfers WHERE id\s*=\s*\?$/iu)])
  expect(writes).not.toHaveBeenCalled()
  expect((await f.spatial.read())!.revision).toBe(spatialBefore)
  const after = await stat(automationPath)
  expect([after.size, after.mtimeMs]).toEqual([before.size, before.mtimeMs])
  expect((await f.rpc.call('schedule.list', { target: recipient })).schedules).toMatchObject([{ loopId: schedule.loopId, agentSessionId: recipient.agentSessionId }])
  expect((await f.rpc.call('agent.progress.list', { target: recipient })).loops).toMatchObject([{ loopId: progress.loopId, agentSessionId: recipient.agentSessionId }])

  const reopened = new ContinuousProgressLoopStore(automationPath)
  expect(await reopened.readAutomationTransfer(receipt!.operationId)).toEqual(receipt)
  expect(await reopened.load([schedule.loopId, progress.loopId])).toMatchObject([
    { loopId: schedule.loopId, agentSessionId: recipient.agentSessionId },
    { loopId: progress.loopId, agentSessionId: recipient.agentSessionId }
  ])
  expect(await reopened.load(unrelatedRecords.map(loop => loop.loopId))).toEqual(unrelatedRecords)
  const { schedule: paused } = await f.rpc.call('schedule.pause',
    { scheduleId: schedule.loopId, expectedRevision: schedule.revision! + 1, operationId: 'pause-after-inspection' })
  expect(paused).toMatchObject({ status: 'paused', agentSessionId: recipient.agentSessionId })
  await originalPreserved()
})

it('manages the original calendar arrangement from the successor Agent workface', async () => {
  const target = { hostId: 'local', agentSessionId: f.source.agentSessionId, providerId: f.source.providerId, workspacePath: f.source.workspacePath }
  const { schedule } = await f.rpc.call('schedule.create', { operationId: 'calendar-agent-scope', target, everyMs: 10_800_000, prompt: 'Original Agent schedule' })
  await chooseTargetAndAgent(false, false, true)
  const operation = await firstTakeoverResult()
  expect(operation.phase).toBe('succeeded')
  const created = operation.report!.agent!
  await f.client.adoptAgentIdentitySession({ agentId: schedule.targetAgentId!, previousSessionId: target.agentSessionId,
    successorSessionId: created.agentSessionId, creationOperationId: created.createOperationId! })
  await dom.render(<CalendarScheduleControl target={{ ...target, agentSessionId: created.agentSessionId }} unified />)
  const row = () => document.querySelector<HTMLElement>(`[data-schedule-id="${schedule.loopId}"]`)
  await vi.waitFor(() => expect(row()?.textContent).toContain('Original Agent schedule'))
  const pause = Array.from(row()!.querySelectorAll<HTMLButtonElement>('button')).find(item => item.textContent?.trim() === 'Pause')!
  await act(async () => pause.click())
  await vi.waitFor(() => expect(row()?.querySelector('[data-state="paused"]')).not.toBeNull())
  expect((await f.rpc.call('schedule.inspect', { scheduleId: schedule.loopId })).schedule?.status).toBe('paused')
})
async function press(text: string) {
  const target = [...document.querySelectorAll<HTMLButtonElement>('.session-takeover button')].find(item => item.textContent?.trim() === text)
  expect(target, text).toBeDefined()
  await act(async () => target!.click())
  await vi.waitFor(() => expect(document.querySelector('.session-takeover')?.getAttribute('aria-busy')).not.toBe('true'))
}
async function originalPreserved() {
  expect(await f.client.readAgentSession(f.source.agentSessionId)).toEqual(f.source)
  const graph = (await f.spatial.read())!.graph
  expect(graph.regions.find(region => region.regionId === 'original-region')).toMatchObject({
    tabId: 'original-tab', agentSessionId: f.source.agentSessionId, runId: f.source.run.runId,
    execution: { hostId: 'local', runtimeId: f.owner.runtimeId, cwd: f.source.workspacePath }
  })
  expect(graph.tabs.find(tab => tab.tabId === 'original-tab')).toMatchObject({ zoneId: f.a.zoneId, regionIds: ['original-region'] })
  expect(graph.layouts['project-a']?.groups.find(group => group.id === 'original-group')?.tabOrder).toContain('original-tab')
  expect(useAppStore.getState().agentComposerDrafts[f.source.agentSessionId]).toBe('Keep the unsent original Main-chain draft.')
}

it('the actual shared Stage creates one new Agent through api, complete preload/Main registration and original Unix Core/Host owners', async () => {
  const starts = f.started.length
  await chooseTargetAndAgent()
  const operation = await firstTakeoverResult()
  expect(operation.phase, JSON.stringify(operation.report?.issues)).toBe('succeeded')
  const report = operation.report!, child = report.agent!
  expect(child.agentSessionId).not.toBe(f.source.agentSessionId)
  expect(child.runId).not.toBe(f.source.run.runId)
  expect(child.cwd).toBe(f.directory)
  expect(f.started).toHaveLength(starts + 1)
  expect(f.started.at(-1)?.cwd).toBe(f.directory)
  expect(await f.client.readAgentSession(child.agentSessionId)).toMatchObject({
    agentSessionId: child.agentSessionId, run: { runId: child.runId }, workspacePath: f.directory,
    creation: { createOperationId: retained().operationId, takeover: { nature: 'transfer' } }
  })
  const sent = bridge.invoke.mock.calls.filter(call => call[0] === 'spatial:openAgent')
  expect(sent).toHaveLength(1)
  expect(sent[0]![1]).toEqual(retained().takeoverSource.coreRequest)
  expect(sent[0]![2]).toBe(f.owner.runtimeId)
  expect(sent[0]![1]).toMatchObject({ content: { kind: 'takeover-agent', source: {
    agentSessionId: f.source.agentSessionId, expectedRun: f.source.run, expectedRuntimeId: f.owner.runtimeId
  } } })
  await originalPreserved()
})

it('reads the original Run for ordinary Takeover without scanning unrelated Sessions on Store notifications', async () => {
  await dom.render(<SessionTakeoverSurface source={source} active onClose={() => {}} />)
  expect(document.querySelector('.session-takeover__close-source input')).not.toBeNull()
  const sessions = useAppStore.getState().sessions
  const fullListFind = vi.spyOn(sessions, 'find')
  try {
    await act(async () => {
      useAppStore.setState(state => ({ agentNames: { ...state.agentNames, 'unrelated-agent': 'Unrelated Agent renamed' } }))
    })
    expect(fullListFind).not.toHaveBeenCalled()
    expect(document.querySelector('.session-takeover__close-source input')).not.toBeNull()
  } finally {
    fullListFind.mockRestore()
  }
})

it('checked ordinary Takeover closes the exact original through Main and Core only after confirmed handoff', async () => {
  await chooseTargetAndAgent(true)
  const result = await firstTakeoverResult()
  expect(result.phase).toBe('succeeded')
  const report = result.report!
  expect(report, JSON.stringify(report)).toMatchObject({ agent: { initialPrompt: 'confirmed', takeoverRecipient: { handoff: 'confirmed' } },
    sourceStop: { agentSessionId: f.source.agentSessionId, expectedRun: f.source.run } })
  const original = report.agent!.takeover!.source
  expect(original.closeOperationId).toBe(report.sourceStop!.operationId)
  expect(await f.client.inspectAgentStop({ agentSessionId: f.source.agentSessionId, expectedRun: f.source.run, operationId: original.closeOperationId! }))
    .toMatchObject({ phase: 'retired', operationIdMatched: true })
  expect(await f.client.readAgentSession(report.agent!.agentSessionId)).toMatchObject({ creation: { initialPrompt: 'confirmed' } })
  expect(useAppStore.getState().agentComposerDrafts[f.source.agentSessionId]).toBe('Keep the unsent original Main-chain draft.')
  const { report: _lostReport, ...operation } = retained()
  await f.client.stopAgent(report.agent!.agentSessionId, { runId: report.agent!.runId! }, { operationId: 'close-recipient-after-handoff' })
  await act(async () => {
    // A returning Desktop with a lost last reply still has the exact frozen request.
    useAppStore.setState({ agentOperations: restoredAgentOperations({
      [agentOperationKey(operation)]: { ...operation, phase: 'unconfirmed' }
    }) })
  })
  await dom.render(<SessionTakeoverSurface key="review-after-retirement" source={source} active onClose={() => {}} />)
  const review = [...document.querySelectorAll('button')].find(button => button.textContent?.includes('Review original Takeover'))!
  await act(async () => {
    review.closest('details')!.open = true
    review.click()
  })
  await vi.waitFor(() => expect(document.querySelector('.session-takeover__issue')?.textContent)
    .toContain('The original Run was closed after handoff.'))
})

it('lost Main transport receipts keep Check read-only and Continue on the same complete Core request', async () => {
  const invoke = bridge.invoke.getMockImplementation()!, starts = f.started.length
  let lostOpen = false, lostReads = 0, checkpointBeforeCore = false
  bridge.invoke.mockImplementation(async (channel: string, ...values: unknown[]) => {
    if (channel === 'spatial:openAgent') {
      // Read the original database, without joining a Main or Renderer write queue.
      // The original request must already be durable before Core can accept it.
      const { value } = await new WorkbenchUserDatabase(main.workbenchUserState.path).read()
      const disk = JSON.parse(value) as { state: { agentOperations: AgentOperationReferences } }
      const frozen = Object.values(disk.state.agentOperations ?? {}).find(operation => operation.kind === 'takeover' &&
        operation.operationId === (values[0] as { operationId: string }).operationId)
      expect(frozen?.kind).toBe('takeover')
      expect(frozen?.kind === 'takeover' && frozen.takeoverSource.coreRequest).toEqual(values[0])
      expect(frozen?.kind === 'takeover' && frozen.takeoverSource.coreRuntimeId).toBe(f.owner.runtimeId)
      checkpointBeforeCore = true
    }
    const result = await invoke(channel, ...values)
    if (channel === 'spatial:openAgent' && !lostOpen) {
      lostOpen = true
      throw Error('The real Main creation ACK was lost after Core admission.')
    }
    if (channel === 'spatial:inspectOperation' && lostOpen && lostReads < 2) {
      ++lostReads
      throw Error('The real read-only inspection ACK is unconfirmed.')
    }
    return result
  })
  await chooseTargetAndAgent()
  await vi.waitFor(() => expect(retained().phase).toBe('unconfirmed'), { timeout: 10000 })
  const frozen = structuredClone(retained().takeoverSource.coreRequest)!
  expect(checkpointBeforeCore).toBe(true)
  expect(f.started).toHaveLength(starts + 1)
  expect(document.querySelector('.session-takeover__issue')?.textContent).toContain('creation ACK was lost')

  // A fresh native document reader and fresh Unix SDK connection recover facts
  // from their original owners. No successful record is synthesized from UI state.
  const saved = await new WorkbenchUserStateStore(main.workbenchUserState.path).read()
  const references = restoredAgentOperations((JSON.parse(saved!) as { state: { agentOperations: AgentOperationReferences } }).state.agentOperations)
  const operation = Object.values(references).find(item => item.kind === 'takeover' && item.operationId === frozen.operationId)!
  expect(operation.kind === 'takeover' && operation.takeoverSource.coreRequest).toEqual(frozen)
  const fresh = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.endpointPath } })
  try { expect((await fresh.call('space.inspect', { target: { operationId: frozen.operationId } })).request?.report).toMatchObject({ operationId: frozen.operationId, outcome: 'opened' }) }
  finally { await fresh.dispose() }
  await dom.render(null)
  useAppStore.setState({ agentOperations: references })
  await dom.render(<SessionTakeoverSurface source={source} active onClose={() => {}} />)
  const review = [...document.querySelectorAll<HTMLButtonElement>('.session-takeover button')]
    .find(button => button.textContent?.startsWith('Review original Takeover'))
  expect(review).toBeDefined()
  await act(async () => review!.click())
  await vi.waitFor(() => expect(document.querySelector('.session-takeover')?.getAttribute('aria-busy')).not.toBe('true'))
  await press('Check again')
  expect(lostReads).toBe(2)
  expect(document.querySelector('.session-takeover__issue')?.textContent).toContain('inspection ACK is unconfirmed')
  expect(bridge.invoke.mock.calls.filter(call => call[0] === 'spatial:openAgent')).toHaveLength(1)
  expect(f.started).toHaveLength(starts + 1)
  const inspections = bridge.invoke.mock.calls.filter(call => call[0] === 'spatial:inspectOperation')
  expect(inspections.at(-1)?.slice(1)).toEqual([{ target: { operationId: frozen.operationId } }, f.owner.runtimeId])
  await press('Continue original Takeover')
  await vi.waitFor(() => expect(retained().phase).toBe('succeeded'), { timeout: 10000 })
  const creations = bridge.invoke.mock.calls.filter(call => call[0] === 'spatial:openAgent')
  expect(creations.map(call => call.slice(1))).toEqual([[frozen, f.owner.runtimeId], [frozen, f.owner.runtimeId]])
  expect(f.started).toHaveLength(starts + 1)
  expect(retained().report?.requestId).toBe(frozen.operationId)
  await originalPreserved()
})

it('a legacy Takeover requires its original admission before cancel or continue, including after an endpoint switch', async () => {
  const other = await createTakeoverOwnerFixture(cleanup, { runtimeId: 'another-admission-runtime' })
  const request = { operationId: 'legacy-original-takeover', focus: false,
    destination: { zoneId: f.b.zoneId, spaceId: f.b.spaceId, newTab: true as const, displayWorkspaceId: 'project-a', groupId: 'original-group' },
    content: { kind: 'takeover-agent' as const, executorId: 'codex', source: { agentSessionId: f.source.agentSessionId,
      hostId: 'local', expectedRun: f.source.run, organization: { runtimeId: f.owner.runtimeId, spaceId: f.a.spaceId } } } }
  const legacy = { kind: 'takeover' as const, operationId: request.operationId, phase: 'unconfirmed' as const, startedAt: 1,
    subject: { hostId: 'local', agentSessionId: f.source.agentSessionId, regionId: 'original-region' },
    takeoverSource: { ...source, coreRequest: request } }
  beginAgentOperation(legacy)
  async function writesUnconfirmed() {
    const first = bridge.invoke.mock.calls.length
    await expect(cancelTakeoverOperation(legacy)).rejects.toThrow(/original Takeover admission owner/u)
    await expect(continueTakeoverOperation(legacy)).rejects.toThrow(/original Takeover admission owner/u)
    expect(bridge.invoke.mock.calls.slice(first).map(call => call[0])).not.toContain('sessions:takeoverCancel')
    expect(bridge.invoke.mock.calls.slice(first).map(call => call[0])).not.toContain('spatial:openAgent')
  }
  await writesUnconfirmed()
  expect(takeoverCancellationRecord((await f.spatial.read())!.graph, request.operationId)).toBeNull()
  expect(f.started).toHaveLength(0)

  // The original Core durably accepted the request before Native could create the Agent.
  const interrupted = vi.spyOn(f.client, 'createSpatialHostAgentWithDelivery').mockRejectedValueOnce(Error('Original launch interrupted'))
  try { expect((await f.rpc.call('agent.open', request)).outcome).toBe('unknown') } finally { interrupted.mockRestore() }
  expect(spatialAgentOpenRecord((await f.spatial.read())!.graph, request.operationId)).not.toBeNull()
  await rename(f.endpointPath, f.endpointPath + '.held')
  try {
    await symlink(other.endpointPath, f.endpointPath)
    try { await writesUnconfirmed() } finally { await unlink(f.endpointPath) }
  } finally { await rename(f.endpointPath + '.held', f.endpointPath) }
  const foreign = (await other.spatial.read())!.graph
  expect(takeoverCancellationRecord(foreign, request.operationId)).toBeNull()
  expect(spatialAgentOpenRecord(foreign, request.operationId)).toBeNull()
  expect(other.started).toHaveLength(0)
  expect((await continueTakeoverOperation(legacy)).outcome).toBe('opened')
  expect(retained().takeoverSource.coreRuntimeId).toBe(f.owner.runtimeId)
  expect(f.started).toHaveLength(1)

  // Reopen the old client document without its last known report. The exact creation receipt locates its owner.
  useAppStore.setState({ agentOperations: {} })
  beginAgentOperation(legacy)
  const cancellationRead = vi.spyOn(api.sessions, 'takeoverCancelInspect').mockRejectedValue(Error('Cancellation inspector unavailable'))
  try {
    await inspectAgentOperation(legacy)
    expect(retained().report?.agent?.takeover?.destination.owner.runtimeId).toBe(f.owner.runtimeId)
    expect(cancellationRead).toHaveBeenCalledTimes(1)
    await cancelTakeoverOperation(retained())
    expect(cancellationRead).toHaveBeenCalledTimes(1)
  } finally { cancellationRead.mockRestore() }
  expect(retained().cancellation?.result).toMatchObject({ owner: { runtimeId: f.owner.runtimeId },
    outcome: 'created', agent: { agentSessionId: spatialAgentOpenRecord((await f.spatial.read())!.graph, request.operationId)!.agentSessionId } })
  expect(f.started).toHaveLength(1)
  await originalPreserved()
})

it('pins the original admission Runtime and fences open and inspection across a Host restart', async () => {
  const runtimeId = f.owner.runtimeId
  const request = { operationId: 'takeover-main-owner-fence', focus: false,
    destination: { zoneId: f.b.zoneId, spaceId: f.b.spaceId, newTab: true as const, displayWorkspaceId: 'project-a', groupId: 'original-group' },
    content: { kind: 'takeover-agent' as const, executorId: 'codex', source: { agentSessionId: f.source.agentSessionId,
      hostId: 'local', expectedRun: f.source.run, organization: { runtimeId, spaceId: f.a.spaceId } } } }
  const inspection = { target: { operationId: request.operationId } }
  const starts = f.started.length
  await expect(api.spatial.owner('another-admission-runtime')).rejects.toThrow()
  await expect(api.spatial.openAgent(request, 'another-admission-runtime')).rejects.toMatchObject({ code: 'RUNTIME_OWNER_MISMATCH' })
  await expect(api.spatial.inspectOperation(inspection, 'another-admission-runtime')).rejects.toThrow()

  // Change the Host incarnation after it answers the qualification read, before the Unix business RPC arrives.
  let restart = true
  const original = AgentMuxHostedRuntimeService.prototype.call
  const server = vi.spyOn(AgentMuxHostedRuntimeService.prototype, 'call').mockImplementation(async function (this: AgentMuxHostedRuntimeService, method, params, context) {
    const result = await original.call(this, method, params, context)
    if (restart && method === 'runtime.owner.identity' && params && typeof params === 'object' &&
      'expectedRuntimeId' in params && params.expectedRuntimeId === runtimeId) {
      const observed = structuredClone(result)
      restart = false
      f.owner.ownerInstanceId = mintObjectId()
      return observed
    }
    return result
  })
  try {
    await expect(api.spatial.openAgent(request, runtimeId)).rejects.toMatchObject({ code: 'RUNTIME_OWNER_CHANGED' })
    expect(restart).toBe(false)
    expect(spatialAgentOpenRecord((await f.spatial.read())!.graph, request.operationId)).toBeNull()
    expect(f.started).toHaveLength(starts)
    const admitted = await api.spatial.openAgent(request, runtimeId)
    expect(admitted).toMatchObject({ operationId: request.operationId, outcome: 'opened' })
    restart = true
    await expect(api.spatial.inspectOperation(inspection, runtimeId)).rejects.toThrow()
    expect(restart).toBe(false)
    expect((await api.spatial.inspectOperation(inspection, runtimeId)).request?.report).toMatchObject({
      operationId: request.operationId, outcome: 'opened', agent: { agentSessionId: admitted.agent?.agentSessionId }
    })
    expect(f.started).toHaveLength(starts + 1)
  } finally { server.mockRestore() }
  await originalPreserved()
})

it('the original archive refusal reaches the Renderer through preload and Main with its typed code', async () => {
  const before = await api.config.get(), path = join(f.root, 'scratch')
  await mkdir(path)
  const workspace = { id: SCRATCH_WORKSPACE_ID, hostId: 'local', path, name: 'Motes', kind: 'folder' as const }
  await api.config.save({ ...before, workspaces: [...before.workspaces, workspace] }, before)
  await writeFile(f.configurationPath, JSON.stringify(await api.config.get()))
  const topic = await api.scratch.ensureMote(workspace.id, mintObjectId())
  if (topic.moteArchive?.state !== 'active') throw Error('Expected the new Mote to be active')
  const spaceId = topicContentSpaceId(workspace, topic), zoneId = homeZoneId(spaceId)
  const spatial = (await f.spatial.read())!, graph = spatial.graph
  graph.spaces.push({ spaceId, kind: 'mote', name: 'Archive test Mote', topicId: topic.id, hostId: workspace.hostId,
    directoryPath: topic.physicalDirectoryPath!, projectId: null, issue: 'The current Mote projection is unconfirmed.' })
  graph.zones.push({ zoneId, workspaceId: workspace.id, hostId: workspace.hostId, kind: 'home',
    directoryPath: topic.physicalDirectoryPath!, branch: null })
  graph.bindings.push({ spaceId, zoneId })
  graph.resources['zone:' + zoneId] = { spaceId, workspaceId: workspace.id, topicId: topic.id, contentKind: 'mote' }
  await f.spatial.commit({ expectedRevision: spatial.revision, graph })
  expect(await api.scratch.setMoteArchived(workspace.id, topic.id, true, spaceId, topic.moteArchive.version)).toMatchObject({ state: 'archived' })
  const archivedGraph = (await f.spatial.read())!.graph
  expect(archivedGraph.spaces.find(space => space.spaceId === spaceId)).toMatchObject({ kind: 'mote', topicId: topic.id })
  expect(archivedGraph.bindings).toContainEqual({ spaceId, zoneId })
  const operationId = 'archive-refusal-through-main', starts = f.started.length
  await expect(api.spatial.openAgent({ operationId, focus: false,
    destination: { zoneId, displayWorkspaceId: 'project-a', groupId: 'original-group', newTab: true },
    content: { kind: 'takeover-agent', executorId: 'codex', source: { hostId: 'local', expectedRuntimeId: f.owner.runtimeId,
      agentSessionId: f.source.agentSessionId, expectedRun: f.source.run, organization: { runtimeId: f.owner.runtimeId, spaceId: f.a.spaceId } } }
  })).rejects.toMatchObject({ code: 'MOTE_ARCHIVED' })
  expect(spatialAgentOpenRecord((await f.spatial.read())!.graph, operationId)).toBeNull()
  expect(f.started).toHaveLength(starts)
  await originalPreserved()
})

it('the real scratch Main guards reject a rebound Host or root before the content owner and resume the exact original resource', async () => {
  const before = await api.config.get(), scratchPath = join(f.root, 'scratch'); await mkdir(scratchPath)
  // Register the private original resource through the existing configuration owner.
  // This content-only case does not include Desktop startup directory maintenance.
  await api.config.save({ ...before, workspaces: [...before.workspaces, {
    id: SCRATCH_WORKSPACE_ID, hostId: 'local', path: scratchPath, name: 'Clubs', kind: 'folder'
  }] }, before)
  const config = await api.config.get(), record = config.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID)!
  const original = structuredClone(record), expectedResource = { hostId: original.hostId, workspaceId: original.id, workspacePath: original.path }
  const topicId = mintObjectId(), topic = await api.scratch.ensureMote(original.id, topicId, expectedResource)
  await writeFile(join(topic.physicalDirectoryPath!, 'SOUL.md'), 'Keep the original authored Club personality.')
  const ensure = vi.spyOn(contents, 'ensureMote'), read = vi.spyOn(contents, 'read')
  const replacement = join(f.root, 'replacement', 'scratch'); await mkdir(replacement, { recursive: true })
  const starts = f.started.length
  // ConfigOwner rejects such an ordinary save already. Inject an externally rebound
  // private owner record to exercise the final Main guard, rather than mocking it.
  try {
    for (const patch of [{ hostId: 'another-host' }, { path: replacement }]) {
      Object.assign(record, original, patch)
      ensure.mockClear(); read.mockClear()
      await expect(api.scratch.readTopic(original.id, topicId, expectedResource)).rejects.toThrow('original Club resource changed')
      await expect(api.scratch.ensureMote(original.id, topicId, expectedResource)).rejects.toThrow('original Club resource changed')
      expect(read).not.toHaveBeenCalled(); expect(ensure).not.toHaveBeenCalled()
      expect(await readdir(join(f.root, 'replacement'))).toEqual(['scratch'])
    }
  } finally { Object.assign(record, original) }
  const resumed = await api.scratch.ensureMote(original.id, topicId, expectedResource)
  expect(resumed.id).toBe(topicId)
  expect(resumed.physicalDirectoryPath).toBe(topic.physicalDirectoryPath)
  expect(resumed.soul?.content).toBe('Keep the original authored Club personality.')
  expect(await readFile(join(topic.physicalDirectoryPath!, 'SOUL.md'), 'utf8')).toBe('Keep the original authored Club personality.')
  expect(await api.scratch.readTopic(original.id, topicId, expectedResource)).toMatchObject({ id: topicId })
  expect(f.started).toHaveLength(starts)
  await originalPreserved()
})

it('finishes a retained transfer through the workbench and refreshes the open review without another click', async () => {
  const { observeTakeoverActions } = await import('../src/renderer/src/lib/takeover-actions')
  const transferred = automation.takeoverAutomation.bind(automation)
  const calls = vi.spyOn(automation, 'takeoverAutomation').mockImplementationOnce(async (input, advance) => {
    if (!advance) return transferred(input)
    throw Error('Transfer owner unavailable')
  })
  const starts = f.started.length
  await chooseTargetAndAgent(true, true, false)
  const first = await firstTakeoverResult()
  expect(first.phase).toBe('partial')
  const card = () => document.querySelector('.session-takeover__promotion-path')?.textContent
  expect(card()).toContain('Closing the original session requires a confirmed transfer.')
  expect(card()).toContain('recheck these steps automatically')
  const status = f.client.statusAgent.bind(f.client)
  const unavailable = vi.spyOn(f.client, 'statusAgent').mockImplementation((id, options) =>
    id === first.report!.agent!.agentSessionId && options?.inspectTakeover === first.operationId
      ? Promise.reject(Error('Recipient status unavailable')) : status(id, options))
  const stop = vi.spyOn(f.client, 'stopAgent')
  cleanup.push(observeTakeoverActions())
  await act(async () => {
    await vi.waitFor(() => expect(retained().report?.issues.some(issue => issue.step === 'takeover-recipient-observation'))
      .toBe(true), { timeout: 10_000 })
  })
  expect(retained().report?.agent?.takeoverRecipient).toBeUndefined()
  expect(card()).toContain('Handoff confirmed')
  expect(card()).toContain('Recipient status unavailable')
  expect(card()).toContain('Current readiness is unconfirmed')
  expect(card()).not.toContain('Its handoff is unconfirmed')
  expect(calls.mock.calls.filter(([, advance]) => advance)).toHaveLength(1)
  expect(stop).not.toHaveBeenCalled()
  unavailable.mockRestore()
  await act(async () => {
    await vi.waitFor(() => expect(retained().phase, retained().message).toBe('succeeded'), { timeout: 10_000 })
  })
  const receipt = retained().report!
  expect(receipt.requestId).toBe(first.operationId)
  expect(receipt.sourceStop?.expectedRun).toEqual(f.source.run)
  expect(receipt.automationTransfer?.arrangementIds).toEqual([])
  expect(calls.mock.calls.filter(([, advance]) => advance).map(([input]) => input.operationId))
    .toEqual([receipt.automationTransfer!.operationId, receipt.automationTransfer!.operationId])
  expect(f.started).toHaveLength(starts + 1)
  expect(stop).toHaveBeenCalledTimes(1)
  expect(card()).toContain('Original session closed.')
  expect(card()).toContain('No Automation to transfer.')
  expect(card()).not.toContain('Continue transfer and close original')
  expect(card()).not.toContain('recheck these steps automatically')
})
