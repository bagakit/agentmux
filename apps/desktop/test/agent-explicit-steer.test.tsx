import { bridge, owningBridge } from './helpers/first-execution-ipc-bridge'
import { isolateCoreFixtureEnvironment } from './helpers/isolate-core-environment'
const { fixtureEpoch: _reshape_fixtureEpoch } = await vi.hoisted(async () => await import("../../../test/fixture-values.mjs"))
const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { join } from 'node:path'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { act } from 'react'
import { parseAgentMuxMessageFrame, renderHumanMessage } from '../../../packages/core/src/agent-message-render'
import { RESUBMIT_WINDOW_MS } from '../src/renderer/src/lib/composer-resubmit-guard'
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as CoreModule from '@agentmux/core'
import { FileUploadOwner } from '../../host/src/file-upload-owner'
import { fileUploadRevision } from '@agentmux/core/files'
import { encodeSelectedImageReference, expandComposerInput } from '@agentmux/client-ui/composer-semantic-reference'
import { AgentMuxClient, AgentMuxError, AgentMuxMemoryAgentSessionStore, agentPromptCondition, issueAgentCapability, hashAgentCapability,
  type AgentMuxStoredAgentSession } from '@agentmux/core'
import { projectDesktopRuntimeEvent } from '../src/main/session-continuity-display'
import type { AppConfig, ProviderCatalogObservation } from '../src/shared/contracts'

vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', false))
import { DEFAULT_CONFIG } from '../src/main/config-store'
import { useAppStore } from '../src/renderer/src/store'
import { desktopUserDocument } from '../src/renderer/src/lib/desktop-user-state'
import { WORKBENCH_USER_STATE_KEY } from '../src/renderer/src/lib/workbench-user-storage'
import { api } from '../src/renderer/src/lib/api'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { composerSession } from './helpers/composer-dom-fixture'

const ID = 'explicit-steer-agent', RUN = `run-${ID}`
const initial = useAppStore.getState()
let root: Root, container: HTMLDivElement, client: AgentMuxClient
let runtime: Awaited<ReturnType<typeof owningBridge>>['runtime']
let disposeIpc: (() => Promise<void>) | undefined
let disposeStore: (() => void) | undefined
let releaseEvents: (() => void) | undefined
let gates: { resolve(): void }[] = []
let nativeRunId: string
let writes: string[], holdInput: ((data: string) => Promise<void>) | undefined
let loseSubmitAck: boolean
let privateQueueDirectory: string, capability: string
let immediateCapability: boolean
let selectedImages: FileUploadOwner

function emptyProviders(options: { observation: true }): Promise<ProviderCatalogObservation>
function emptyProviders(): Promise<ProviderCatalogObservation['catalog']>
async function emptyProviders(options?: { observation: true }): Promise<ProviderCatalogObservation | ProviderCatalogObservation['catalog']> {
  return options ? { catalog: [], catalogsByHost: { local: [] }, warnings: [] } : []
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  const gate = { promise, resolve }; gates.push(gate); return gate
}
function activeQueue() { return (useAppStore.getState().agentSteerQueues[ID] ?? []).filter(entry => !entry.archived) }
function submissions() { return bridge.invoke.mock.calls.filter(call => call[0] === 'sessions:submitPrompt') }
function terminalBody(data: string) {
  const start = '\x1b[200~', end = '\x1b[201~'
  if (!data.startsWith(start)) return data
  expect(data.endsWith(end)).toBe(true)
  const wire = data.slice(start.length, -end.length)
  const frame = parseAgentMuxMessageFrame(wire)
  if (!frame) return wire
  if (frame.kind !== 'content' || !frame.declaredHumanMessageId) throw new Error('Expected one human message frame')
  expect(wire).toBe(renderHumanMessage(frame.declaredHumanMessageId, frame.body))
  return frame.body
}
const bodies = () => writes.map(terminalBody)
async function waitForReceipt(id: string, status: 'unknown' | 'terminal-confirmed' = 'terminal-confirmed', runId = RUN) {
  const key = { kind: 'prompt' as const, agentSessionId: ID, expectedRun: { runId }, submissionId: id }
  await act(async () => {
    await vi.waitFor(async () => {
      expect(await client.inspectAgentInput({ key })).toMatchObject({ key, status })
      const entry = useAppStore.getState().agentSteerQueues[ID]?.find(row => row.operationId === id)
      if (entry) expect(entry.inputReceipt).toMatchObject({ key, status })
    }, { timeout: 3000 })
  })
}

async function openUserOutbox() {
  const mailbox = document.querySelector('.composer-mailbox')
  expect(mailbox).not.toBeNull()
  const toggle = new Event('toggle'); Object.defineProperty(toggle, 'newState', { value: 'open' })
  await act(async () => mailbox!.dispatchEvent(toggle))
  const outbox = mailbox!.querySelector<HTMLElement>('[role="tab"][id$="-user-tab"]')
  expect(outbox).not.toBeNull()
  await act(async () => outbox!.click())
  return mailbox!
}

async function requestPermission() {
  const pending = { request: {
    kind: 'permission', id: 'late-product-permission', agentSessionId: ID, title: 'Later permission',
    options: [{ id: 'deny', label: 'Deny', kind: 'reject-once' }],
    evidence: { source: 'native-hook', observedAt: _reshape_fixtureEpoch(0, 0, 200), run: { runId: RUN }, hookReceiptId: 'late-product-permission' }
  } }
  await (client as any).registry.update(ID, { runId: RUN }, (current: AgentMuxStoredAgentSession) => ({
    ...current, pendingInteraction: pending, updatedAt: Math.max(current.updatedAt, 200)
  }))
  return pending
}

async function draft(text: string) {
  await act(async () => useAppStore.getState().setAgentComposerDraft(ID, text))
  expect(container.querySelector('[contenteditable="true"]')?.textContent).toBe(text)
}
async function enter(modifier?: 'metaKey' | 'ctrlKey') {
  const input = container.querySelector<HTMLElement>('[contenteditable="true"]')
  expect(input).not.toBeNull()
  await act(async () => input!.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Enter', bubbles: true, cancelable: true, ...(modifier ? { [modifier]: true } : {})
  })))
}
async function settled() {
  await act(async () => { await useAppStore.getState().flushAgentSteerQueue(ID) })
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  writes = []; holdInput = undefined; loseSubmitAck = false; nativeRunId = RUN; gates = []
  immediateCapability = false
  privateQueueDirectory = await mkdtemp(join(tmpdir(), 'amx-explicit-steer-'))
  isolateCoreFixtureEnvironment(privateQueueDirectory)
  capability = issueAgentCapability()
  const store = new AgentMuxMemoryAgentSessionStore()
  const durable: AgentMuxStoredAgentSession = {
    kind: 'agent', agentSessionId: ID, providerId: 'codex', executorId: 'codex', hostId: 'local',
    workspacePath: _hygiene_fixturePath("private/explicit-steer"), run: { runId: RUN }, retiredRuns: [],
    hookBindingId: 'synthetic-binding', hookToken: 'synthetic-token', capabilityHash: hashAgentCapability(capability),
    createdAt: _reshape_fixtureEpoch(0, 0, 1), updatedAt: _reshape_fixtureEpoch(0, 0, 1), semanticStatus: { state: 'working', source: 'native-hook', observedAt: _reshape_fixtureEpoch(0, 0, 1) }
  }
  await store.compareAndSwap(null, durable)
  selectedImages = new FileUploadOwner(join(privateQueueDirectory, 'selected-images'))
  client = new AgentMuxClient({ store, inputResources: selectedImages })
  // A connected private in-memory fixture replaces ctxmux's native facts/receipt boundary. It does
  // not connect a daemon, install hooks, start a provider, or call a model. Core's guard stays real.
  const inner = client as any
  await inner.registry.load('local')
  inner.connected = true
  let cursor = 0
  const nativeRun = () => ({ runId: nativeRunId, lifecycleOperationId: null, program: 'codex', args: [],
    workspacePath: durable.workspacePath, pid: 123, state: { type: 'running' }, cols: 80, rows: 24,
    latestOutputBytes: 100, firstAvailableByte: 0, acceptedInputBytes: cursor })
  inner.kernel.isConnected = () => true
  inner.kernel.connect = vi.fn(async () => {})
  inner.kernel.identity = () => ({ daemonInstanceId: 'synthetic-daemon' })
  inner.kernel.status = async () => nativeRun()
  const accepted = new Map<string, unknown>()
  inner.kernel.input = async (_runId: string, op: { operationId: string; expectedByte: number; data: string }) => {
    if (accepted.has(op.operationId)) return accepted.get(op.operationId)
    writes.push(op.data)
    await holdInput?.(op.data)
    cursor = op.expectedByte + Buffer.byteLength(op.data)
    const receipt = { run: nativeRun(), appliedByteRange: { startByte: op.expectedByte, endByte: cursor } }
    accepted.set(op.operationId, receipt)
    if (loseSubmitAck && op.data === '\r') { loseSubmitAck = false; throw new Error('Input ACK lost after acceptance') }
    return receipt
  }
  inner.kernel.openInput = vi.fn(async (runId: string) => ({
    run: await inner.kernel.status(runId), waitWritable: async () => {},
    input: async (data: string) => inner.kernel.input(runId, {
      operationId: `manual-input-${cursor}`, expectedByte: (await inner.kernel.status(runId)).acceptedInputBytes, data
    })
  }))
  vi.spyOn(inner.screenEvidence, 'wait').mockResolvedValue(120)
  const config: AppConfig = { ...structuredClone(DEFAULT_CONFIG), executors: {
    codex: { providerId: 'codex', label: 'Private', command: _hygiene_fixturePath("private/codex"), args: [], env: {}, injectAgentMuxGuide: false }
  }, workspaces: [{ id: 'private', name: 'Fixture', hostId: 'local', path: durable.workspacePath, kind: 'folder' }] }
  const owning = await owningBridge({ client, store, config })
  runtime = owning.runtime
  disposeIpc = owning.dispose
  // Each case has a fresh private database. Reset the renderer's delta base
  // through that same private writer before hydrating this case's queue.
  await desktopUserDocument.hydrate()
  await desktopUserDocument.persistent.storage.removeItem(WORKBENCH_USER_STATE_KEY)
  const invoke = bridge.invoke.getMockImplementation()!
  bridge.invoke.mockImplementation(async (channel: string, ...values: unknown[]) => {
    if (channel !== 'sessions:submitPrompt') return invoke(channel, ...values)
    try {
      // Electron structured-clones return values but discards custom fields on a rejection.
      return structuredClone(await invoke(channel, ...values))
    } catch (error) {
      throw new Error(`Error invoking remote method '${channel}': ${error instanceof Error ? error.message : String(error)}`)
    }
  })
  const session = { ...composerSession(ID), workspacePath: durable.workspacePath,
    status: { state: 'working' as const, source: 'native-hook' as const, observedAt: _reshape_fixtureEpoch(0, 0, 1) } }
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions: [session], recoveryCandidates: [] })
  // Existing transport/fence cases use an ordinary Provider capability. Native immediate
  // preparation has its separate complete-frame and actual CLI acceptance fixtures.
  const refresh = api.sessions.refresh
  vi.spyOn(api.sessions, 'refresh').mockImplementation(async control => {
    const current = await refresh(control)
    if (current.kind !== 'agent') return current
    const { promptExecution: _native, ...ordinary } = current.capabilities
    return { ...current, capabilities: { ...ordinary, ...(immediateCapability ? { promptExecution: { immediate: 'interrupt-before-input' as const } } : {}) } }
  })
  vi.spyOn(api.providers, 'list').mockImplementation(emptyProviders)
  vi.spyOn(api.demands, 'list').mockResolvedValue([])
  disposeStore = await useAppStore.getState().initialize()
  useAppStore.setState({ config, sessions: [session], timelines: {}, agentComposerDrafts: {},
    agentSteerQueues: {}, agentSteerInFlight: {}, noticeReadReceipts: {}, error: null })
  releaseEvents = client.onEvent(event => {
    if (event.type === 'agent-input' || event.type === 'agent-session') {
      useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: projectDesktopRuntimeEvent(event) })
    }
  }, { observeMessages: false })
  container = document.createElement('div'); document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(<AgentSessionComposer sessionId={ID} />))
})
afterEach(async () => {
  // Bounded fixtures settle every input gate within its test; no native children or live Run exist.
  for (const gate of gates) gate.resolve()
  await settled()
  releaseEvents?.(); releaseEvents = undefined
  await act(async () => root?.unmount())
  container?.remove()
  // A terminal receipt need not wait for the workbench save. Drain the
  // owning writer before tearing down its IPC endpoint and private files.
  try {
    try { await desktopUserDocument.persistent.flush() }
    finally {
      disposeStore?.(); disposeStore = undefined
      await disposeIpc?.()
    }
  } finally {
    disposeIpc = undefined
    useAppStore.setState(initial, true)
    bridge.invoke.mockReset(); vi.restoreAllMocks()
    vi.unstubAllEnvs()
    await rm(privateQueueDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

it('real Cmd/Ctrl+Enter steers the exact new intent through Main/Core despite an older queue-only head', async () => {
  await draft('ordinary queued message'); await enter(); await settled()
  const ordinary = activeQueue()[0]!
  expect(activeQueue()).toEqual([expect.objectContaining({ text: 'ordinary queued message', status: 'queued',
    promptCondition: null, operationId: ordinary.operationId })])
  expect(writes).toEqual([])
  const explicit = ['same explicit steer', 'same explicit steer']
  for (const modifier of ['metaKey', 'ctrlKey'] as const) {
    // This is an intentional second submission, outside accidental double-tap suppression.
    if (modifier === 'ctrlKey') await new Promise(resolve => setTimeout(resolve, RESUBMIT_WINDOW_MS))
    await draft(explicit[0]!); await enter(modifier); await settled()
    const operationId = String(submissions().at(-1)![3])
    await waitForReceipt(operationId)
    await vi.waitFor(() => expect(document.querySelector<HTMLElement>('.composer-feedback[role="status"]')?.dataset.operationId).toBe(operationId))
    const notice = document.querySelector<HTMLElement>('.composer-feedback[role="status"]')
    expect(notice?.textContent).toContain('已写入终端，Agent 接收未确认')
    expect(notice?.dataset.operationId).toBe(operationId)
    expect(notice?.textContent).toContain('查看原消息')
    expect(notice!.querySelector('[aria-label="关闭投递提示"] svg')?.getAttribute('data-semantic-icon')).toBe('action.close')
    await act(async () => notice!.querySelector<HTMLButtonElement>('[aria-label="关闭投递提示"]')!.click())
    expect(document.querySelector('.composer-feedback[role="status"]')).toBeNull()
  }
  const submits = submissions()
  const mids = new Set<string>()
  const packet = (index: number, body: string) => {
    const wire = writes[index * 2]!.slice('\x1b[200~'.length, -'\x1b[201~'.length)
    const frame = parseAgentMuxMessageFrame(wire)
    expect(frame).toMatchObject({ body, declaredHumanMessageId: expect.any(String) })
    const mid = frame!.declaredHumanMessageId!
    expect(mids.has(mid)).toBe(false)
    mids.add(mid)
    return [`\x1b[200~${renderHumanMessage(mid, body)}\x1b[201~`, '\r']
  }
  const written = explicit.flatMap((body, index) => packet(index, body))
  expect(submits.map(call => call[2])).toEqual(explicit)
  expect(new Set(submits.map(call => call[3])).size).toBe(2)
  for (const call of submits) {
    expect(call[4]).toEqual({ expectedRun: { runId: RUN }, admissionIntent: { kind: 'manual-actor' } })
    expect(call[5]).toEqual({ execution: 'immediate' })
  }
  expect(writes).toEqual(written)
  expect(activeQueue().find(entry => entry.operationId === ordinary.operationId)).toEqual(ordinary)
  expect(ordinary.execution).toBeUndefined()
  expect(client.agentSession(ID)).toMatchObject({ run: { runId: RUN }, semanticStatus: { state: 'working' } })
  expect(client.agentSession(ID).terminalPromptDelivery?.reason).toBe('turn-end-unconfirmed')
  await settled()
  expect(writes).toEqual(written)
  // The fixture owns the hook boundary. Publish the committed completion
  // through the same Core subscription as the original input receipts.
  await act(async () => {
    const owner = client as any
    const completed = await owner.registry.update(ID, { runId: RUN }, (current: AgentMuxStoredAgentSession) => ({
      ...current, semanticStatus: { state: 'done', source: 'native-hook', observedAt: Date.now() }, updatedAt: Date.now()
    }))
    owner.publishSession(completed)
  })
  await settled()
  await vi.waitFor(() => expect(writes).toHaveLength(6))
  expect(writes).toEqual([...written, ...packet(2, ordinary.text)])
  await vi.waitFor(() => expect(activeQueue()).toEqual([]))
  const ordinaryCalls = submissions().filter(call => call[2] === ordinary.text)
  expect(ordinaryCalls.map(call => [call[3], call[5]])).toEqual([[ordinary.operationId, {}]])
})

it('routes a fresh manual input through the current terminal even with a catalog preparation capability', async () => {
  immediateCapability = true
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(item => item.kind === 'agent' && item.id === ID
    ? { ...item, capabilities: { ...item.capabilities, promptExecution: { immediate: 'interrupt-before-input' } } } : item) })))
  const text = 'one authorized terminal message'
  await draft(text); await enter('metaKey'); await settled()
  expect(submissions()).toHaveLength(1)
  const [, , prompt, id, binding, options] = submissions()[0]!
  expect(prompt).toBe(text)
  expect(binding).toEqual({ expectedRun: { runId: RUN }, admissionIntent: { kind: 'manual-actor' } })
  expect(options).toEqual({ execution: 'immediate' })
  await waitForReceipt(String(id))
  expect(bodies()).toEqual([text, '\r'])
  expect(activeQueue()).toEqual([])
})

it('ordinary Enter and an old unknown default input do not gain native immediate authorization', async () => {
  immediateCapability = true
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(item => item.kind === 'agent' && item.id === ID
    ? { ...item, capabilities: { ...item.capabilities, promptExecution: { immediate: 'interrupt-before-input' } } } : item) })))
  const prepare = vi.spyOn((client as any).promptSubmission, 'submitInputPlan').mockImplementation(async (...args: any[]) => args[11])
  await draft('ordinary native queue input'); await enter(); await settled()
  expect(prepare).not.toHaveBeenCalled()
  expect(activeQueue()[0]).toMatchObject({ promptCondition: null })
  expect(activeQueue()[0]!.execution).toBeUndefined()
  await act(async () => {
    useAppStore.setState({agentSteerQueues:{[ID]:[{operationId:'old-unknown-default',text:'original default text',runId:RUN,status:'deferred',promptCondition:{expectedRun:{runId:RUN},afterSubmissionId:null}}]}})
    await useAppStore.getState().sendQueuedAgentSteer(ID,'old-unknown-default')
  })
  expect(prepare).toHaveBeenCalledOnce()
  expect(prepare.mock.calls[0]![4]).not.toHaveProperty('prepare')
  expect(prepare.mock.calls[0]![12]).toBeUndefined()
  expect(writes).toEqual([])
})

it('retains multiple exact explicit intents arriving while an earlier real Core receipt is pending', async () => {
  const gate = deferred()
  holdInput = async data => { if (terminalBody(data) === 'one pending steer') await gate.promise }
  await draft('one pending steer'); await enter('ctrlKey')
  await vi.waitFor(() => expect(bodies()).toEqual(['one pending steer']))
  await draft('two pending steer'); await enter('metaKey')
  await draft('three pending steer'); await enter('ctrlKey')
  const pending = activeQueue()
  expect(pending.map(entry => entry.text)).toEqual(['one pending steer', 'two pending steer', 'three pending steer'])
  expect(new Set(pending.map(entry => entry.operationId)).size).toBe(3)
  gate.resolve(); await settled()
  await waitForReceipt(pending[2]!.operationId)
  expect(bodies()).toEqual(['one pending steer', '\r', 'two pending steer', '\r', 'three pending steer', '\r'])
  expect(activeQueue()).toEqual([])
  const submits = submissions()
  expect(submits.map(call => call[3])).toEqual(pending.map(entry => entry.operationId))
  expect(submits.map(call => call[5])).toEqual(Array(3).fill({ execution: 'immediate' }))
})

it('the sole queued Send retries its exact paused operation without an additional Continue action', async () => {
  const first = { operationId: 'paused-exact-op', runId: RUN, text: 'restored explicit retry', status: 'deferred' as const, promptCondition: null,
    awaitingExplicitSend: true as const, error: 'Waiting for explicit execution.' }
  const second = { operationId: 'untouched-op', runId: RUN, text: 'other paused message', status: 'deferred' as const, promptCondition: null,
    awaitingExplicitSend: true as const, error: 'Waiting for explicit execution.' }
  await act(async () => useAppStore.setState({ agentSteerQueues: { [ID]: [first, second] } }))
  const mailbox = await openUserOutbox()
  const firstRow = mailbox.querySelector<HTMLButtonElement>('[data-record-key="queue:paused-exact-op"]')
  expect(firstRow).not.toBeNull()
  await act(async () => firstRow!.click())
  const buttons = [...mailbox.querySelectorAll<HTMLButtonElement>('.composer-outbox button')]
  const send = buttons.filter(button => button.getAttribute('aria-label') === 'Send queued message')
  expect(send).toHaveLength(1)
  expect(buttons.map(button => button.textContent)).not.toContain('Send now — turn may still be running')
  await act(async () => send[0]!.click()); await settled()
  expect(bodies()).toEqual(['restored explicit retry', '\r'])
  expect(activeQueue()).toEqual([second])
  const submits = submissions()
  expect(submits.map(call => [call[3], call[5]])).toEqual([['paused-exact-op', { allowUncertainTurn: true }]])
})

it.each(['transport qualification timed out', 'provider has no preparation transport'])('keeps %s through the actual submit IPC and original queued message', async detail => {
  const failure = new AgentMuxError('This send could not finish preparation.', 'AGENT_PROMPT_PREPARATION_FAILED', detail,
    { disposition: 'not_applied', confirmedInputBytes: 0 })
  const submit = vi.spyOn(runtime, 'submitPrompt').mockRejectedValue(failure)
  const condition = agentPromptCondition(client.agentSession(ID))
  const session = useAppStore.getState().sessions[0]!
  if (session.kind !== 'agent') throw new Error('Private Agent fixture missing')
  const control = session.control
  await expect(api.sessions.submitPrompt(control, 'private direct request', 'private-prepare-op', condition)).rejects.toMatchObject({
    code: failure.code, detail, controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 }
  })
  expect(submit).toHaveBeenCalledOnce()
  submit.mockClear()
  const body = `Original preparation message: ${detail}`
  await draft(body); await enter('metaKey'); await settled()
  const original = activeQueue()[0]!
  expect(original).toMatchObject({ text: body, runId: RUN,
    promptCondition: null, directInputBinding: { expectedRun: control.run, admissionIntent: { kind: 'manual-actor' } }, errorCode: failure.code, status: 'deferred' })
  expect(original.error).toContain(detail)
  expect(document.body.textContent).toContain('本次准备未完成')
  expect(document.body.textContent).not.toContain('尚未发送，暂无对话位置')
  const card = document.querySelector(`.composer-pending__card[data-operation-id="${original.operationId}"]`)!
  await act(async () => card.querySelector<HTMLButtonElement>('[aria-label="查看原消息"]')!.click())
  const details = card.querySelector('.composer-pending__details')!
  expect(details.querySelector('.queued-message-body__text')?.textContent).toBe(body)
  expect(details.querySelector<HTMLButtonElement>('[aria-label="编辑这条待发消息"]')?.disabled).toBe(true)
  expect(() => useAppStore.getState().editQueuedAgentSteer(ID, original.operationId, body, 'late edit'))
    .toThrow(expect.objectContaining({ code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' }))
  expect(bodies()).toEqual([])
  await settled(); expect(submit).toHaveBeenCalledOnce()
  // A per-call preparation refusal grants no replay, but keeps the actual ordinary input path.
  await act(async () => { await api.sessions.write(control, 'ordinary terminal input', 'user') })
  expect(bodies()).toEqual(['ordinary terminal input'])
  expect(activeQueue()).toEqual([original])
})

it('restart pauses authorization while keeping the original unknown operation and its cause', async () => {
  const original = { operationId: 'original-unknown-after-restart', runId: RUN, text: 'keep original unknown body',
    status: 'deferred' as const, promptCondition: agentPromptCondition(client.agentSession(ID)), execution: 'default' as const,
    errorCode: 'CTXMUX_io', error: 'The original submit ACK was lost.' }
  disposeStore?.(); disposeStore = undefined
  useAppStore.setState({ loading: true, agentSteerQueues: { [ID]: [original] } })
  disposeStore = await useAppStore.getState().initialize()
  await settled()
  expect(activeQueue()).toEqual([{ ...original, awaitingExplicitSend: true }])
  expect(bodies()).toEqual([])
  expect(submissions()).toEqual([])
  const mailbox = await openUserOutbox()
  await act(async () => mailbox.querySelector<HTMLButtonElement>('[data-record-key="queue:original-unknown-after-restart"]')!.click())
  expect(mailbox.textContent).toContain('发送结果待核实')
  expect(useAppStore.getState().agentSteerQueues[ID]![0]!.error).toBe(original.error)
})

it('does not lend explicit authorization to a queue-only message admitted during its receipt', async () => {
  const gate = deferred()
  holdInput = async data => { if (terminalBody(data) === 'explicit only') await gate.promise }
  await draft('explicit only'); await enter('metaKey')
  await vi.waitFor(() => expect(bodies()).toEqual(['explicit only']))
  await draft('bare Enter stays queued'); await enter()
  const pending = activeQueue()
  expect(pending.map(entry => entry.text)).toEqual(['explicit only', 'bare Enter stays queued'])
  gate.resolve(); await settled()
  await waitForReceipt(pending[0]!.operationId)
  expect(bodies()).toEqual(['explicit only', '\r'])
  expect(activeQueue()).toEqual([expect.objectContaining({ text: 'bare Enter stays queued', operationId: pending[1]!.operationId })])
  await settled()
  expect(bodies()).toEqual(['explicit only', '\r'])
  expect(activeQueue()).toEqual([expect.objectContaining({ text: 'bare Enter stays queued', promptCondition: null, status: 'queued' })])
  const submits = submissions()
  expect(submits.filter(call => call[2] === 'bare Enter stays queued')).toEqual([])
})

it('retains exact Run and permission boundaries even for explicit input', async () => {
  const session = useAppStore.getState().sessions[0]!
  const pending = await requestPermission()
  await act(async () => useAppStore.setState({ sessions: [{ ...session,
    pendingInteraction: { requestId: pending.request.id, kind: 'permission', summary: pending.request.title,
      options: pending.request.options, observedAt: pending.request.evidence.observedAt } } as never] }))
  await draft('cannot bypass permission'); await enter('ctrlKey'); await settled()
  expect(activeQueue().map(entry => entry.text)).toEqual(['cannot bypass permission'])
  expect(useAppStore.getState().agentComposerDrafts[ID]).toBeFalsy()
  await act(async () => { expect(useAppStore.getState().send(ID, 'retained direct intent', undefined, 'manual')).toBe(true) })
  await settled()
  expect(activeQueue().map(entry => entry.text)).toEqual(['cannot bypass permission', 'retained direct intent'])
  expect(bodies()).toEqual([])
  expect(submissions()).toEqual([])
  const old = activeQueue()[0]!, later = activeQueue()[1]!
  await act(async () => useAppStore.setState({ sessions: [{ ...session,
    control: { ...session.control, run: { runId: 'replacement-run' } } } as never] }))
  await act(async () => {
    await expect(useAppStore.getState().sendQueuedAgentSteer(ID, old.operationId)).rejects.toThrow('original Session binding changed')
  })
  // This explicit Send selected the current Run for an unbound draft. Core's
  // refresh disagrees with that selection. Neither message may be dispatched.
  expect(activeQueue()).toEqual([
    expect.objectContaining({ operationId: old.operationId, text: old.text, runId: 'replacement-run',
      promptCondition: null, status: 'deferred', awaitingExplicitSend: true }),
    later
  ])
  expect(submissions()).toEqual([])
  expect(bodies()).toEqual([])
})


it('keeps a newly explicit healthy replacement Run intent when the old pending receipt refuses', async () => {
  const gate = deferred()
  holdInput = async data => { if (terminalBody(data) === 'old Run awaiting') { await gate.promise; throw new Error('old Run refused') } }
  await draft('old Run awaiting'); await enter('ctrlKey')
  await vi.waitFor(() => expect(bodies()).toEqual(['old Run awaiting']))
  const oldEntry = activeQueue()[0]!
  nativeRunId = 'fresh-replacement-run'
  const inner = client as any
  await inner.registry.update(ID, { runId: RUN }, (current: AgentMuxStoredAgentSession) => {
    const { terminalPromptSubmission: _submission, terminalPromptDelivery: _delivery,
      terminalPromptReadiness: _readiness, promptCompletionAdmission: _admission, ...rest } = current
    return { ...rest, run: { runId: nativeRunId }, retiredRuns: [...current.retiredRuns, { runId: RUN }], updatedAt: _reshape_fixtureEpoch(0, 0, 2) }
  })
  const session = useAppStore.getState().sessions[0]!
  await act(async () => useAppStore.setState({ sessions: [{ ...session,
    control: { ...session.control, run: { runId: nativeRunId } } } as never] }))
  await draft('new Run explicit'); await enter('metaKey')
  const newEntry = activeQueue()[1]!
  expect(activeQueue().map(entry => [entry.operationId, entry.runId])).toEqual([
    [oldEntry.operationId, RUN], [newEntry.operationId, nativeRunId]
  ])
  gate.resolve(); await settled()
  await waitForReceipt(newEntry.operationId, 'terminal-confirmed', nativeRunId)
  expect(bodies()).toEqual(['old Run awaiting', 'new Run explicit', '\r'])
  expect(activeQueue()).toEqual([expect.objectContaining({ operationId: oldEntry.operationId, runId: RUN, status: 'deferred' })])
  const submits = submissions()
  expect(submits.map(call => [call[1].run.runId, call[3], call[5]])).toEqual([
    [RUN, oldEntry.operationId, { execution: 'immediate' }],
    [nativeRunId, newEntry.operationId, { execution: 'immediate' }]
  ])
})


it('a synchronous subscriber Send at final in-flight clear starts a live owner rather than losing authorization', async () => {
  let observedInFlight = false, admitted = false
  const release = useAppStore.subscribe(state => {
    if (state.agentSteerInFlight[ID]) observedInFlight = true
    else if (observedInFlight && !admitted) {
      admitted = true
      expect(state.send(ID, 'subscriber explicit steer', undefined, 'manual')).toBe(true)
    }
  })
  try {
    await draft('first finalizing steer'); await enter('metaKey'); await settled()
    await vi.waitFor(() => expect(bodies()).toEqual(['first finalizing steer', '\r', 'subscriber explicit steer', '\r']))
    expect(admitted).toBe(true)
    const submits = submissions()
    for (const call of submits) {
      expect(call[4]).toEqual({ expectedRun: { runId: RUN }, admissionIntent: { kind: 'manual-actor' } })
      await waitForReceipt(String(call[3]))
    }
    expect(activeQueue()).toEqual([])
    expect(submits.map(call => [call[2], call[5]])).toEqual([
      ['first finalizing steer', { execution: 'immediate' }],
      ['subscriber explicit steer', { execution: 'immediate' }]
    ])
  } finally { release() }
})

it('coalesces an in-flight selection and requires a fresh Send after a default Core refusal', async () => {
  // A stale running projection permits the first ordinary call; Core still owns its refusal.
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(item =>
    item.id === ID ? { ...item, status: { ...item.status, state: 'running' } } : item) })))
  const refresh = vi.mocked(api.sessions.refresh).getMockImplementation()!
  vi.mocked(api.sessions.refresh).mockImplementation(async control => {
    const fresh = await refresh(control)
    return { ...fresh, status: { ...fresh.status, state: 'running' } }
  })
  const gate = deferred()
  const original = client.submitAgentPrompt.bind(client)
  let first = true
  vi.spyOn(client, 'submitAgentPrompt').mockImplementation(async (...args) => {
    if (first) { first = false; await gate.promise }
    return original(...args)
  })
  await act(async () => expect(useAppStore.getState().enqueueAgentSteer(ID, 'default awaiting explicit choice')).toBe(true))
  let defaultAttempt!: Promise<void>
  await act(async () => { defaultAttempt = useAppStore.getState().flushAgentSteerQueue(ID) })
  await vi.waitFor(() => expect(client.submitAgentPrompt).toHaveBeenCalledTimes(1))
  const entry = activeQueue()[0]!
  await act(async () => {
    await expect(useAppStore.getState().sendQueuedAgentSteer(ID, entry.operationId)).resolves.toBe('unconfirmed')
    gate.resolve()
    await defaultAttempt
  })
  expect(activeQueue()).toMatchObject([{ operationId: entry.operationId, errorCode: 'AGENT_TURN_END_UNCONFIRMED', awaitingExplicitSend: true }])
  expect(bodies()).toEqual([])
  await act(async () => { await useAppStore.getState().sendQueuedAgentSteer(ID, entry.operationId) })
  expect(client.submitAgentPrompt).toHaveBeenCalledTimes(2)
  expect(bodies()).toEqual(['default awaiting explicit choice', '\r'])
  expect(activeQueue()).toEqual([])
  const submits = submissions()
  expect(submits.map(call => [call[3], call[5]])).toEqual([
    [entry.operationId, {}], [entry.operationId, { allowUncertainTurn: true }]
  ])
})

it.each([false, true])('real Core receipt preserves a later Composer draft (lost ACK: %s)', async lostAck => {
  const gate = deferred()
  const text = `original exact intent ${lostAck}`
  holdInput = async data => { if (terminalBody(data) === text) await gate.promise }
  loseSubmitAck = lostAck
  await draft(text); await enter('metaKey')
  await vi.waitFor(() => expect(bodies()).toEqual([text]))
  const entry = activeQueue()[0]!
  await draft('later unsent draft')
  gate.resolve(); await settled()
  await waitForReceipt(entry.operationId, lostAck ? 'unknown' : 'terminal-confirmed')
  expect(bodies()).toEqual([text, '\r'])
  expect(useAppStore.getState().agentComposerDrafts[ID]).toBe('later unsent draft')
  expect(container.querySelector('[contenteditable="true"]')?.textContent).toBe('later unsent draft')
  if (lostAck) {
    expect(activeQueue()).toMatchObject([{ operationId: entry.operationId, text, status: 'deferred', inputReceipt: { status: 'unknown', observation: 'closed' } }])
    await act(async () => {
      await expect(useAppStore.getState().sendQueuedAgentSteer(ID, entry.operationId)).resolves.toBe('unconfirmed')
    })
    expect(bodies()).toEqual([text, '\r'])
    const calls = submissions()
    expect(calls.map(call => call[3])).toEqual([entry.operationId])
    expect(activeQueue()).toMatchObject([{ operationId: entry.operationId, inputReceipt: { status: 'unknown' } }])
  } else expect(activeQueue()).toEqual([])
  expect(useAppStore.getState().agentComposerDrafts[ID]).toBe('later unsent draft')
  expect(client.agentSession(ID)).toMatchObject({ run: { runId: RUN }, semanticStatus: { state: 'working' } })
})

it('concurrent Renderer calls join the same original operation after its first input has begun', async () => {
  const started = deferred(), gate = deferred()
  const body = 'one original operation from two Renderer callers'
  holdInput = async () => { started.resolve(); await gate.promise }
  await draft(body); await enter('metaKey')
  await started.promise
  expect(bodies()).toEqual([body])
  const original = structuredClone(activeQueue()[0]!)
  const first = submissions()[0]!
  expect(first[3]).toBe(original.operationId)
  const second = api.sessions.submitPrompt(...first.slice(1) as Parameters<typeof api.sessions.submitPrompt>)
  await vi.waitFor(() => expect(submissions()).toHaveLength(2))
  expect(bodies()).toEqual([body])
  expect(activeQueue()).toEqual([original])
  expect(client.agentSession(ID).promptCompletionAdmission?.submissionId).toBe(original.operationId)
  await act(async () => {
    gate.resolve()
    expect(await second).toMatchObject({ ref: original.inputReceipt!.ref })
  })
  await waitForReceipt(original.operationId)
  expect(bodies()).toEqual([body, '\r'])
  const calls = submissions()
  expect(calls).toEqual([first, first])
  expect(activeQueue()).toEqual([])
  expect(client.agentSession(ID).promptCompletionAdmission?.submissionId).toBe(original.operationId)
})

it('two Renderer consumers preserve their original conditions instead of rebinding the waiting message', async () => {
  const gate = deferred()
  holdInput = async data => { if (terminalBody(data) === 'IPC client one') await gate.promise }
  const session = useAppStore.getState().sessions[0]!
  if (session.kind !== 'agent') throw new Error('Missing Agent')
  const condition = agentPromptCondition(client.agentSession(ID))
  const send = (text: string, operationId: string) => api.sessions.submitPrompt(
    session.control, text, operationId, condition, { allowUncertainTurn: true })
  const first = send('IPC client one', 'ipc-one')
  await vi.waitFor(() => expect(bodies()).toEqual(['IPC client one']))
  const second = send('IPC client two', 'ipc-two').then(() => null, error => error)
  await vi.waitFor(() => expect(submissions()).toHaveLength(2))
  expect(bodies()).toEqual(['IPC client one'])
  gate.resolve(); await first
  expect(await second).toMatchObject({ code: 'AGENT_PROMPT_CONDITION_CHANGED', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 } })
  expect(bodies()).toEqual(['IPC client one', '\r'])
  expect(client.agentSession(ID).promptCompletionAdmission?.submissionId).toBe('ipc-one')
  await api.sessions.submitPrompt(session.control, 'new explicit client two intent', 'ipc-two-new',
    agentPromptCondition(client.agentSession(ID)), { allowUncertainTurn: true })
  expect(bodies()).toEqual(['IPC client one', '\r', 'new explicit client two intent', '\r'])
  expect(client.agentSession(ID).run).toEqual({ runId: RUN })
  expect(container.querySelector('[contenteditable="true"]')).not.toBeNull()
})


it('Core refuses the final Enter when a new permission arrived during render, retaining the exact outbox and later draft', async () => {
  const gate = deferred(), started = deferred()
  let payload = ''
  holdInput = async data => {
    if (terminalBody(data) === 'prompt before permission') { payload = data; started.resolve(); await gate.promise }
  }
  await draft('prompt before permission'); await enter('metaKey'); await started.promise
  const entry = activeQueue()[0]!
  await draft('next draft stays editable')
  const pending = await requestPermission()
  gate.resolve(); await settled()
  const key = { kind: 'prompt' as const, agentSessionId: ID, expectedRun: { runId: RUN }, submissionId: entry.operationId }
  await vi.waitFor(async () => expect(await client.inspectAgentInput({ key })).toMatchObject({ key, status: 'unknown' }))
  expect(await client.inspectAgentPromptSubmission(key)).toMatchObject({
    admission: { inputKey: key, acknowledged: false },
    terminalPromptSubmission: { payload: { inputByteRange: { startByte: 0, endByte: Buffer.byteLength(payload) } }, submit: { acknowledged: false } }
  })
  expect(writes).toEqual([payload])
  expect(activeQueue()).toMatchObject([{ operationId: entry.operationId, runId: RUN, text: entry.text, status: 'deferred' }])
  expect(useAppStore.getState().agentComposerDrafts[ID]).toBe('next draft stays editable')
  expect(container.querySelector('[contenteditable="true"]')?.textContent).toBe('next draft stays editable')
  expect(client.agentSession(ID).pendingInteraction).toEqual(pending)
  // The outbox refusal is scoped to Prompt. Original Run and explicit native input remain usable.
  const ack = await client.writeAgent({ agentSessionId: ID, expectedRun: { runId: RUN }, data: 'n\r', source: 'user' })
  expect((client as any).kernel.openInput).toHaveBeenCalledWith(RUN)
  expect(ack.runId).toBe(RUN)
  expect(writes).toEqual([payload, 'n\r'])
  expect(client.agentSession(ID).pendingInteraction?.request).toEqual(pending.request)
})


it.each([{ oversized: false, edit: false }, { oversized: true, edit: false }, { oversized: false, edit: true }])('shares selected paste bytes through the actual draft, queue, preload and Main input consumer ($oversized / queue edit $edit)', async ({ oversized, edit }) => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
  const bytes = oversized ? Buffer.concat([png, Buffer.alloc(5 * 1024 * 1024 - png.length)]) : png
  const service = new CoreModule.AgentMuxRpcService({ coreClients: () => [{ hostId: 'local', client }], fileUploads: selectedImages })
  vi.spyOn(CoreModule, 'connectAgentMuxRpc').mockResolvedValue({ call: (method: string, input: unknown) => service.call(method as never, input as never, { principal: { kind: 'user', id: 'selected-person' } }), dispose: async () => {} } as never)
  await draft('Inspect this image ')
  const file = new File([bytes], 'image.png', { type: 'image/png' })
  const paste = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(paste, 'clipboardData', { value: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }], getData: () => '' } })
  await act(async () => {
    container.querySelector('[contenteditable="true"]')!.dispatchEvent(paste)
    await vi.waitFor(() => expect(bridge.invoke.mock.calls.some(call => call[0] === 'ui:retainInputImage')).toBe(true))
    await vi.waitFor(() => expect(useAppStore.getState().agentComposerDrafts[ID]).toContain(oversized ? '@' : 'agentmux-image:'))
  })
  const draftText = useAppStore.getState().agentComposerDrafts[ID]!, expanded = expandComposerInput(draftText)
  expect(expanded.inputImages).toHaveLength(oversized ? 0 : 1)
  expect(expanded.text).toContain('Inspect this image')
  expect(expanded.text).not.toContain('agentmux-image')
  if (oversized) expect(draftText).not.toContain('agentmux-image')
  let expectedPrompt = expanded.text
  if (edit) {
    await enter(); await settled()
    const entry = activeQueue()[0]!
    expectedPrompt = 'Additional user context ' + entry.text
    useAppStore.getState().editQueuedAgentSteer(ID, entry.operationId, entry.text, expectedPrompt)
    await act(async () => useAppStore.getState().sendQueuedAgentSteer(ID, entry.operationId))
  } else await enter('metaKey')
  await settled()
  const calls = submissions()
  expect(calls).toHaveLength(1)
  const [, , prompt, operationId] = calls[0]!
  expect(prompt).toBe(expectedPrompt)
  const key = { kind: 'prompt' as const, agentSessionId: ID, expectedRun: { runId: RUN }, submissionId: operationId as string }
  const resource = await client.readAgentInputResource({ key, index: 0, revision: fileUploadRevision(bytes), maxBytes: png.length })
  expect(resource).toMatchObject(oversized ? { status: 'unavailable' } : { status: 'available', dataBase64: bytes.toString('base64'), width: 1, height: 1 })
  await waitForReceipt(String(operationId))
  const [body, submit] = bodies()
  expect(submit).toBe('\r')
  if (oversized) expect(body).toBe(expectedPrompt)
  else {
    const match = /\[Image 1: ("[^"]+")\]/u.exec(body!)
    expect(match, body).not.toBeNull()
    const path = JSON.parse(match![1]!) as string
    expect(path.startsWith((await realpath(join(privateQueueDirectory, 'selected-images'))) + '/')).toBe(true)
    expect(await readFile(path)).toEqual(bytes)
    expect(body).toBe(expectedPrompt.replace(/@\S+\.png/u, match![0]))
  }
})


it('freezes the original public author profile through the real App composer and trusted Main producer', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='
  // Main can publish a replacement configuration during startup. Exercise its actual owner.
  const saveProfile = async (displayName: string) => {
    const current = await api.config.get()
    const profile = { about: '', shareWithAgents: false, displayName, avatar: 'data:image/png;base64,' + png }
    await act(async () => { await api.config.save({ ...current, profile }, current) })
    expect((await api.config.get()).profile?.displayName).toBe(displayName)
  }
  await saveProfile('Original App person')
  await draft('Public profile from the original App'); await enter('metaKey'); await settled()
  await waitForReceipt(String(submissions()[0]![3]))
  const record = (await client.sessionTimeline(ID)).items.find(item => item.content === 'Public profile from the original App')!
  expect(record.authorHuman).toBe(true); expect(record.authorProfile?.name).toBe('Original App person')
  expect(JSON.stringify(record.authorProfile)).not.toContain(png)
  expect(record.inputRef).toBeDefined()
  const request = { key: record.inputRef!, purpose: 'author-avatar' as const, index: 0, revision: record.authorProfile!.avatar!.revision, maxBytes: 1024 }
  expect(await client.readAgentInputResource(request)).toMatchObject({ status: 'available', purpose: 'author-avatar', dataBase64: png })
  await saveProfile('Changed current person')
  expect((await client.sessionTimeline(ID)).items.find(item => item.content === record.content)?.authorProfile?.name).toBe('Original App person')
  expect(writes.join('')).toContain('Public profile from the original App')
})
