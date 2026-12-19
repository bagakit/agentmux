import { fixtureEpoch as _tailFixtureEpoch } from "../../../test/fixture-values.mjs"
const { fixtureEpoch: _newTailFixtureEpoch } = await vi.hoisted(async () => await import("../../../test/fixture-values.mjs"))
const { fixtureEpoch: _reshape_fixtureEpoch } = await vi.hoisted(async () => await import("../../../test/fixture-values.mjs"))
import { fixturePath as _tail_fixturePath } from '../../../test/fixture-values.mjs'
const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
import { localRuntimeConnector } from './helpers/local-runtime-connector.js'
import { saveRuntimeConfig } from '../src/main/runtime-config-transaction.js'
import { EventEmitter } from 'node:events'
import { deserialize, serialize } from 'node:v8'
import { mkdir, mkdtemp, readFile, realpath, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentMuxClient as ActualCoreClient } from '../../../packages/core/src/client.js';
import type { AgentMuxAgentPromptInput } from "@agentmux/core";
import { AgentMuxMemoryAgentSessionStore as ActualCoreMemoryStore } from '../../../packages/core/src/agent-session-store.js'
import { AgentMuxClientEventPublisher } from '../../../packages/core/src/client-event-publisher.js'
import { AgentProviderRegistry } from '../../../packages/core/src/agent-provider.js'
import type { AgentMuxAgentSessionRegistry } from '../../../packages/core/src/agent-session-registry.js'
import type { CtxmuxAdapterRun } from '../../../packages/core/src/ctxmux-run-adapter.js'
import type { AgentScreenEvidenceStore } from '../../../packages/core/src/screen-evidence.js'
import type { AgentMuxStoredAgentSession } from '../../../packages/core/src/types.js'
import { AgentMuxError, type AgentCatalogEntry, type AgentCapabilities, type AgentMuxClientEvent, type AgentMuxRunDataEvent, type AgentMuxAgentSession, type AgentMuxAgentSessionStore, type AgentMuxRuntimeProjection, type AgentSessionHistoryDescriptor } from '@agentmux/core'
import { type AgentMuxAgentContinuityResult } from '@agentmux/core/agent-session-recovery'
// 衰减判据从 core 的 node-free 子路径取，而不是在测试里手抄阈值：阈值刻意不导出（它没有产品
// 调用方），所以「带回的时刻对不对」只能由 core 自己回答。
import {
  msUntilSemanticStatusStale,
  semanticStatusStale
} from '@agentmux/core/agent-status'
import type { WebContents } from 'electron'
import type { AppConfig, RuntimeEvent, SessionControl, SshHostConfig } from '../src/shared/contracts.js'
import { createRendererSessionEvents } from '../src/renderer/src/lib/session-events.js'
import { MOTE_COORDINATION_ROLE, PMO_TEAMS_TOPIC_ID, SCRATCH_TOPIC_WIKI_PATH, SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { ScratchTopics } from '../src/main/scratch-topics.js'
import { composeAgentLaunchPrompt } from '@agentmux/core/agent-outbound-message'
import { recordGoalCoordinationEvidence } from './helpers/goal-coordination-evidence'
import { projectRuntimeEvent, reduceTimelineSnapshot } from '../src/renderer/src/lib/session-state.js'
import { agentContextForSession } from '../src/renderer/src/lib/focus-context.js'
import { createWorkbenchTab, initialWorkbenchRegionId } from '../src/renderer/src/lib/workbench-tabs.js'
import { createWorkspaceLayout } from '@agentmux/layout'
import { sessionSnapshotPayload } from '../src/main/session-snapshot-payload.js'

const runtimeFixture = vi.hoisted(() => {
  const createdHosts: Array<{ id: string; dispose: ReturnType<typeof vi.fn> }> = []

  class FakeClient {
    static instances: FakeClient[] = []
    static failNextConnect = false
    static initializeNext: ((client: FakeClient) => void) | undefined
    connected = false
    readonly connect = vi.fn(async () => {
      if (FakeClient.failNextConnect) {
        FakeClient.failNextConnect = false
        throw new Error('Runtime discovery failed')
      }
      this.connected = true
      this.eventListener?.({ type: 'connection-state', state: 'restored', observationOrigin: { kind: 'runtime-connection', boundary: 'consumer-core' }, evidence: { source: 'agentmux', observedAt: Date.now() } })
    })
    readonly connectRuntime = vi.fn(async () => { this.connected = true })
    readonly dispose = vi.fn(async () => {})
    readonly submitAgentMessage = vi.fn(async () => {})
    eventListener: ((event: unknown) => void) | null = null
    readonly onEvent = vi.fn((listener: (event: unknown) => void) => {
      this.eventListener = listener
      return () => {
        if (this.eventListener === listener) this.eventListener = null
      }
    })
    readonly listRuns = vi.fn(async (): Promise<Array<{
      runId: string
      acceptedInputBytes: number | null
    }>> => [])
    readonly attachTerminal = vi.fn(async (runId: string) => ({
      run: {
        runId,
        kind: 'terminal' as const,
        providerId: null,
        executorId: null,
        agentSessionId: null,
        workspacePath: _hygiene_fixturePath("repo"),
        pid: 42,
        state: 'running' as const,
        cols: 80 as number | null,
        rows: 24 as number | null,
        observedAt: _reshape_fixtureEpoch(0, 0, 1),
        latestOutputBytes: 12,
        acceptedInputBytes: 4
      },
      replay: [] as AgentMuxRunDataEvent[],
      gap: null
    }))
    readonly readRunReplay = vi.fn(async (run: { runId: string }) => ({
      run: {
        runId: run.runId,
        kind: 'terminal' as const,
        providerId: null,
        executorId: null,
        agentSessionId: null,
        workspacePath: _hygiene_fixturePath("repo"),
        pid: 42,
        state: 'running' as const,
        cols: 80 as number | null,
        rows: 24 as number | null,
        observedAt: _reshape_fixtureEpoch(0, 0, 1),
        latestOutputBytes: 12,
        acceptedInputBytes: 4
      },
      replay: [] as AgentMuxRunDataEvent[],
      gap: null
    }))
    readonly refreshRunAttachment = vi.fn(async (run: { runId: string }) => this.attachTerminal(run.runId))
    readonly releaseRunAttachment = vi.fn(async () => {})
    readonly reattachAgent = vi.fn(async () => {
      throw new Error('Agent attachment fixture is not configured')
    })
    readonly writeTerminal = vi.fn(async (
      ref: { runId: string },
      operation: {
        ownerInstanceId: string
        operationId: string
        expectedByte: number
        data: string
      }
    ) => ({
      runId: ref.runId,
      appliedByteRange: {
        startByte: operation.expectedByte,
        endByte: operation.expectedByte + Buffer.byteLength(operation.data)
      },
      acceptedThroughByte: operation.expectedByte + Buffer.byteLength(operation.data)
    }))
    readonly writeTerminalBytes = vi.fn(async (run: { runId: string }, data: string) => this.writeTerminal(run, { ownerInstanceId: 'runtime-1', operationId: 'fixture-write', expectedByte: 0, data }))
    readonly writeAgent = vi.fn(async ({ data }: { data: string }) => ({
      runId: 'agent-run',
      appliedByteRange: { startByte: 0, endByte: Buffer.byteLength(data) },
      acceptedThroughByte: Buffer.byteLength(data)
    }))
    readonly createAgent = vi.fn(async (_input?: unknown): Promise<AgentMuxAgentSession> => {
      throw new Error('Agent launch fixture stopped after input capture')
    })
    readonly createAgentWithDelivery = vi.fn(async (input: unknown) => {
      const session = await this.createAgent(input)
      return { session, creation: session.creation ?? { createOperationId: 'fixture-create', initialPrompt: 'not-requested' as const } }
    })
    readonly createTerminal = vi.fn(async () => ({
      runId: 'terminal-run',
      kind: 'terminal' as const,
      providerId: null,
      executorId: null,
      agentSessionId: null,
      workspacePath: _hygiene_fixturePath("repo"),
      pid: 44,
      state: 'running' as const,
      cols: 80,
      rows: 24,
      observedAt: _reshape_fixtureEpoch(0, 0, 1),
      latestOutputBytes: 0,
      acceptedInputBytes: 0
    }))
    readonly stopAgent = vi.fn(async () => {})
    readonly stopTerminal = vi.fn(async () => {})
    readonly resizeAgent = vi.fn(async () => ({ runId: 'agent-run', cols: 80, rows: 24 }))
    readonly resizeTerminal = vi.fn(async (run: { runId: string }, cols: number, rows: number) => ({
      runId: run.runId,
      cols,
      rows
    }))
    readonly statusAgent = vi.fn()
    // 三态探测：默认 available，各用例按需 mockResolvedValueOnce 改成 missing / check-failed。
    readonly probeExecutorAvailability = vi.fn(async (_providerId: string, command: string): Promise<import('@agentmux/core').AgentMuxExecutorProbeResult> => ({ executable: command, availability: 'available' }))
    readonly agentSession = vi.fn(() => ({
      kind: 'agent' as const,
      agentSessionId: 'agent-1',
      providerId: 'codex',
      executorId: 'review',
      hostId: 'local',
      workspacePath: _hygiene_fixturePath("repo"),
      run: { runId: 'run-1' },
      retiredRuns: [],

      createdAt: _reshape_fixtureEpoch(0, 0, 1),
      updatedAt: _reshape_fixtureEpoch(0, 0, 2)
    }))
    readonly refreshAgentSession = vi.fn(async () => this.agentSession())
    readonly agentSessions = vi.fn((): AgentMuxAgentSession[] => [])
    readonly readAgentSessions = vi.fn(async () => this.agentSessions())
    readonly submitAgentPrompt = vi.fn(async (_input: AgentMuxAgentPromptInput) => {})
    readonly respondAgentInteraction = vi.fn(async () => {})
    readonly resumeAgent = vi.fn(async () => {})
    readonly ensureAgentContinuity = vi.fn(async (): Promise<AgentMuxAgentContinuityResult> => {
      throw new Error('Agent continuity fixture is not configured')
    })
    readonly sessionTimeline = vi.fn(async (agentSessionId: string): Promise<import('@agentmux/core').AgentTimelineSnapshot> => ({
      agentSessionId,
      revision: 0,
      items: []
    }))
    // 每个 Provider 给一份**互不相同**的能力声明，且必须按传进来的 id 取。
    //
    // 为什么不能像原先那样 `get: vi.fn(() => 同一个对象)`：那样的 fixture 让"按这个 Session 自己的
    // providerId 去查"与"返回一个常量"在断言下完全等价——实测把生产侧的取值口整个换成一份写死的
    // "什么都不支持"，42 条照旧全绿。能力声明是要往界面上决定"这个 Agent 有没有时间轴/能不能恢复"的，
    // 取错 Provider 的那一份就是把别家的能力安到这家头上，而这一族此前无人守。
    // 只有让不同 id 的取值真的不同，投影里那个 id 才有人质询。
    //
    // 每个值都必须是 `AgentCapabilities` 联合里的**合法成员**：desktop 的 tsconfig include 只有
    // `src/**`，test/ 不在其中，vitest 又只转译不查类型——所以这里写一个不存在的枚举值（曾经写过
    // `timeline:'incremental-events'`）没有任何东西会拦，而这份 fixture 的隐含前提正是"它长得像一份
    // 真 Provider 声明"。区分两家靠的是**选不同的合法成员**，不是编新成员。
    static readonly PROVIDER_CAPABILITIES: Record<string, AgentCapabilities> = {
      codex: {
        terminal: true,
        timeline: 'complete-events',
        permission: 'observe',
        providerResume: true,
        replyCorrelation: 'none'
      },
      claude: {
        terminal: true,
        timeline: 'streaming',
        permission: 'respond',
        providerResume: false,
        replyCorrelation: 'native-turn-id'
      }
    }
    readonly providerCatalogRead = vi.fn(async () => ({ routeHostId: 'local', runtimeId: null, observedAt: Date.now(), catalog: this.providers.catalog() }))
    readonly providers = {
      catalog: vi.fn((): AgentCatalogEntry[] => []),
      get: vi.fn((providerId: string) => {
        const capabilities = FakeClient.PROVIDER_CAPABILITIES[providerId]
        // 未知 id 响亮地抛，与真 registry 的 UNKNOWN_PROVIDER 同一个姿态：取不到能力绝不能静默
        // 退化成一份假声明，那正是被删掉的那个兜底字面量犯的错。
        if (!capabilities) throw new Error(`UNKNOWN_PROVIDER: ${providerId}`)
        return { catalog: { capabilities } }
      })
    }
    readonly sessionHistorySources = vi.fn(async (): Promise<AgentSessionHistoryDescriptor[]> => [])
    readonly runtimeProjection = vi.fn(async (): Promise<AgentMuxRuntimeProjection> => ({ hostId: 'fixture', subjects: [] }))
    readonly runtimeSubject = vi.fn(async (target: { kind: 'agent-session' | 'terminal-run'; agentSessionId?: string; runId?: string }) => {
      const projection = await this.runtimeProjection()
      const subject = projection.subjects.find((candidate) => target.kind === 'agent-session'
        ? candidate.kind === 'agent' && candidate.agentSession.agentSessionId === target.agentSessionId
        : candidate.kind === 'terminal' && candidate.run.runId === target.runId)
      if (!subject) throw new Error('Runtime subject fixture is not available')
      return subject
    })
    readonly runtimeIdentity = vi.fn(() => ({
      protocolVersion: 5,
      buildIdentity: '0.1.0',
      hostId: 'fixture',
      processId: 1,
      instanceId: 'runtime-1'
    }))

    constructor() {
      FakeClient.instances.push(this)
      const initialize = FakeClient.initializeNext
      FakeClient.initializeNext = undefined
      initialize?.(this)
    }
  }

  return {
    FakeClient,
    createdHosts,
    connectClient: vi.fn(async () => {
      const client = new FakeClient()
      await client.connect()
      return client
    })
  }
})

vi.mock('@agentmux/core', async (importOriginal) => {
  const { loadSessionHistorySources } = await import('../../../packages/core/src/agent-session-store.js')
  const { agentInteractionResponseUnavailableReason } = await import('@agentmux/core/agent-interaction-state')
  const { agentPromptPredecessor, validateAgentPromptCondition } = await import('@agentmux/core/prompt-condition')
  class AgentMuxError extends Error {
    readonly code: string
    readonly detail?: string
    constructor(message: string, code: string, detail?: string) {
      super(message)
      this.name = 'AgentMuxError'
      this.code = code
      this.detail = detail
    }
  }
  return {
    ...await importOriginal<typeof import('@agentmux/core')>(),
    AgentMuxError,
    loadSessionHistorySources,
    agentInteractionResponseUnavailableReason,
    agentPromptPredecessor,
    validateAgentPromptCondition,
    AgentMuxClient: runtimeFixture.FakeClient,
    AgentMuxMemoryAgentSessionStore: class {},
    connectSshAgentMux: async () => {
      const client = new runtimeFixture.FakeClient()
      return Object.assign(client, { runtimeOwnerIdentity: () => ({ runtimeId: 'controlled-remote-owner',
        ownerInstanceId: 'controlled-owner-instance', protocolVersion: 1, processId: 42,
        ctxmux: client.runtimeIdentity(), availability: client.connected ? 'connected' : 'unverified' }) })
    }
  }
})
vi.mock('../src/main/desktop-host.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/main/desktop-host.js')>()
  return { ...original, callOriginalDesktopHost: (client: any, method: string, ...args: any[]) =>
    method === 'agent.provider.ls' && client instanceof runtimeFixture.FakeClient
      ? client.providerCatalogRead() : (original.callOriginalDesktopHost as any)(client, method, ...args) }
})
vi.mock('../src/main/host-factory.js', () => ({
  createExecutionHost: vi.fn((host: { id: string; kind: 'local' | 'ssh' }) => {
    const created = { id: host.id, kind: host.kind, dispose: vi.fn(async () => {}) }
    runtimeFixture.createdHosts.push(created)
    return created
  })
}))
vi.mock('electron', () => ({ app: {}, nativeImage: {} }))

import type { RuntimeController as SourceRuntimeController } from '../src/main/runtime-controller.js'
const { RuntimeController } = await import(process.env.AGENTMUX_TEST_RUNTIME_ENTRY ?? '../src/main/runtime-controller.js') as { RuntimeController: typeof SourceRuntimeController }
type RuntimeController = SourceRuntimeController
import { ProcessResourceSampler, type ResourceSample } from '../src/main/process-resource-sampler.js'

const store: AgentMuxAgentSessionStore = {
  readExecutorInvocation: async () => undefined,
  readRetiredAgentSession: async () => null,
  async load() { return [] },
  async loadMetadata() { return [] },
  async loadRetiredRuns() { return [] },
  async withPromptSubmission() { throw new Error('Read-only Store fixture cannot deliver prompts') },
  async confirmDurability() { throw new Error('Read-only Store fixture cannot confirm a write') },
  async compareAndSwapMetadataWithTimeline() { throw new Error('Read-only Store fixture cannot persist Hook receipt and history') },
  async loadRetiredAgentSessions() { return [] },
  async loadReopenCorrelations() { return [] },
  async compareAndSwap() {},
  async reserveLifecycle() {},
  async recordRestartAdmission() { throw new Error('Read-only Store fixture cannot admit a restart') },
  async claimStaleLifecycles() { return [] },
  async releaseLifecycle() {},
  async retireRuns() {},
  async commitLifecycle() {},
  async hasCapturedActivity() { return false },
  async loadTimeline(agentSessionId: string) { return { agentSessionId, revision: 0, items: [] } },
  async applyTimelineMutation(mutation: { agentSessionId: string }) {
    return { agentSessionId: mutation.agentSessionId, revision: 1, changed: true, mutation }
  },
}

const localConfig: AppConfig = {
  version: 9,
  hosts: [{ id: 'local', kind: 'local', label: 'This Mac' }],
  executors: {},
  workspaces: [],
  appearance: { terminalTheme: 'graphite' },
  browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } }
}

const remoteHost: SshHostConfig = {
  id: 'remote',
  kind: 'ssh',
  label: 'Build box',
  hostname: 'build.example.test'
}

async function configuredController(connector = localRuntimeConnector): Promise<RuntimeController> {
  const controller = new RuntimeController(store, connector)
  controller.commit(await controller.prepare(localConfig))
  return controller
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise })
  return { promise, resolve }
}

function webContentsFixture(id = 17): WebContents & EventEmitter {
  return Object.assign(new EventEmitter(), {
    id,
    isDestroyed: () => false,
    send: vi.fn()
  }) as unknown as WebContents & EventEmitter
}

function agentStatusFixture() {
  const run = {
    runId: 'run-1',
    kind: 'agent' as const,
    providerId: 'codex',
    executorId: 'review',
    agentSessionId: 'agent-1',
    workspacePath: _hygiene_fixturePath("repo"),
    pid: 42,
    state: 'exited' as const,
    cols: 80,
    rows: 24,
    observedAt: _reshape_fixtureEpoch(0, 0, 2),
    latestOutputBytes: 12,
    acceptedInputBytes: 4,
    exitCode: 0
  }
  return {
    session: {
      kind: 'agent' as const,
      agentSessionId: 'agent-1',
      providerId: 'codex',
      executorId: 'review',
      hostId: 'local',
      workspacePath: _hygiene_fixturePath("repo"),
      run: { runId: run.runId },
      retiredRuns: [],

      createdAt: _reshape_fixtureEpoch(0, 0, 1),
      updatedAt: _reshape_fixtureEpoch(0, 0, 2)
    },
    run,
    capabilities: {
      terminal: true as const,
      timeline: 'complete-events' as const,
      permission: 'observe' as const,
      providerResume: true,
      replyCorrelation: 'none' as const
    }
  }
}

it('projects committed large assistant appends by each original Desktop window demand', async () => {
  const controller = await configuredController(), client = runtimeFixture.FakeClient.instances.at(-1)!
  const status = agentStatusFixture(), session = status.session
  const retained = new ActualCoreMemoryStore(), publisher = new AgentMuxClientEventPublisher()
  const releaseEvents = publisher.onEvent(event => { client.eventListener?.(event) })
  const first = webContentsFixture(71), second = webContentsFixture(72)
  const releaseFirst = controller.attach(first), releaseSecond = controller.attach(second)
  try {
    await retained.compareAndSwap(null, { ...session, hookBindingId: 'isolated-preview-binding', hookToken: 'isolated-preview-token' })
    const generation = controller.timelineBodyDemand(first, null)!, otherGeneration = controller.timelineBodyDemand(second, null)!
    const source = { hostId: 'local', agentSessionId: session.agentSessionId }
    const wrongHost = { ...source, hostId: 'another-host' }
    expect(controller.timelineBodyDemand(first, { generation, sources: [source] })).toBe(generation)
    expect(controller.timelineBodyDemand(second, { generation: otherGeneration, sources: [wrongHost] })).toBe(otherGeneration)
    client.runtimeProjection.mockResolvedValue({ hostId: 'local', subjects: [{ subjectId: 'preview-original', kind: 'agent', hostId: 'local',
      workspacePath: session.workspacePath, providerId: session.providerId, executorId: session.executorId,
      agentSession: session, run: { ...status.run, state: 'running' } }] })
    const snapshot = await controller.snapshot(localConfig)
    let projected: Parameters<typeof projectRuntimeEvent>[0] = { sessions: snapshot.sessions, timelines: {},
      pendingAgentLaunches: {}, tabs: {}, layouts: {}, viewModes: {} }
    let readerBytes = 0, previewBytes = 0
    const body = 'p'.repeat(64 * 1024)
    const publishAppend = async (index: number) => {
      const commit = await retained.applyTimelineMutation({ type: 'append', agentSessionId: session.agentSessionId, item: {
        id: `preview-${index}`, agentSessionId: session.agentSessionId, kind: 'assistant_message', status: 'complete',
        source: 'native-hook', title: 'Original assistant reply', content: body,
        ...(index === 0 ? { turnOutcome: { status: 'interrupted' as const } } : {}),
        createdAt: index + 1, updatedAt: index + 1
      } })
      publisher.publishTimeline(commit, { source: 'native-hook', observedAt: index + 1, run: session.run }, 'local')
      return commit
    }
    for (let index = 0; index < 16; index++) {
      const commit = await publishAppend(index)
      const [, raw] = first.send.mock.calls.at(-1)!, [, preview] = second.send.mock.calls.at(-1)!
      expect(raw.event.mutation.item.content).toBe(body)
      readerBytes += Buffer.byteLength(JSON.stringify(raw))
      previewBytes += Buffer.byteLength(JSON.stringify(preview))
      projected = projectRuntimeEvent(projected, preview, () => false).state
      if (index === 0) expect(projected.timelines[session.agentSessionId]?.items[0]?.turnOutcome).toEqual({ status: 'interrupted' })
      expect(preview.event.position).toEqual(commit.position)
    }
    expect(readerBytes).toBeGreaterThan(1024 * 1024)
    expect(previewBytes, 'unobserved window must not receive the 1 MiB of original assistant append bodies').toBeLessThan(32 * 1024)
    const timeline = projected.timelines[session.agentSessionId]
    expect(timeline).toMatchObject({ bodyAvailable: false, revision: 16 })
    expect(timeline?.items.every(item => item.content === undefined && Buffer.byteLength(item.displayExcerpt ?? '') <= 802)).toBe(true)
    expect(client.sessionTimeline).not.toHaveBeenCalled()

    first.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    const newGeneration = controller.timelineBodyDemand(first, null)!
    expect(newGeneration).toBe(generation + 1)
    await publishAppend(16)
    expect(first.send.mock.calls.at(-1)?.[1].event.mutation.item.content).toBe(body)
    projected = projectRuntimeEvent(projected, second.send.mock.calls.at(-1)![1], () => false).state
    expect(projected.timelines[session.agentSessionId]?.revision).toBe(17)
    expect(controller.timelineBodyDemand(first, { generation: newGeneration, sources: [] })).toBe(newGeneration)
    expect(controller.timelineBodyDemand(first, { generation, sources: [source] })).toBeNull()
    expect(controller.timelineBodyDemand(second, { generation: otherGeneration, sources: [source] })).toBe(otherGeneration)
    const append = await publishAppend(17)
    const originalPreview = first.send.mock.calls.at(-1)?.[1]
    expect(originalPreview.event.type).toBe('agent-timeline-append-preview')
    expect(second.send.mock.calls.at(-1)?.[1].event.mutation.item.content).toBe(body)
    if (append.mutation.type !== 'append') throw new Error('The private fixture did not commit an append')
    publisher.publishTimeline({ ...append, mutation: { ...append.mutation,
      item: { ...append.mutation.item, content: 'Different content under the same committed position' } } },
    { source: 'native-hook', observedAt: 18, run: session.run }, 'local')
    const mismatched = first.send.mock.calls.at(-1)![1]
    expect(mismatched.event.type, 'a preview must preserve the original content witness check').toBe('agent-timeline')
    const observed = projectRuntimeEvent(projected, mismatched, () => false)
    expect(observed.timelineGapSessionId).toBe(session.agentSessionId)
    expect(observed.state.timelines[session.agentSessionId]?.revision).toBe(17)
    expect(projectRuntimeEvent(projected, originalPreview, () => false).state.timelines[session.agentSessionId]?.revision).toBe(18)
    client.eventListener?.({ ...append, type: 'agent-timeline', sourceHostId: 'local', position: undefined,
      evidence: { source: 'native-hook', observedAt: 18, run: session.run } })
    expect(first.send.mock.calls.at(-1)?.[1].event.mutation).toEqual(append.mutation)
    const update = await retained.applyTimelineMutation({ type: 'update', agentSessionId: session.agentSessionId,
      itemId: 'preview-17', updatedAt: 19, content: 'Original complete update' })
    publisher.publishTimeline(update, { source: 'native-hook', observedAt: 19, run: session.run }, 'local')
    expect(first.send.mock.calls.at(-1)?.[1].event.mutation).toEqual(update.mutation)
    const notification = await retained.applyTimelineMutation({ type: 'append', agentSessionId: session.agentSessionId, item: {
      kind: 'system_message', source: 'agentmux', status: 'complete', title: 'Original A2A notification', content: body,
      a2aNotificationId: 'retained-a2a', id: 'notification', agentSessionId: session.agentSessionId, createdAt: 20, updatedAt: 20,
      inputRef: { kind: 'prompt', agentSessionId: session.agentSessionId, expectedRun: session.run, submissionId: 'retained-a2a' }
    } })
    publisher.publishTimeline(notification, { source: 'agentmux', observedAt: 20, run: session.run }, 'local')
    expect(first.send.mock.calls.at(-1)?.[1].event.mutation).toEqual(notification.mutation)
    const upsert = await retained.applyTimelineMutation({ type: 'upsert', agentSessionId: session.agentSessionId, item: {
      id: 'preview-17', agentSessionId: session.agentSessionId, kind: 'assistant_message', status: 'complete',
      source: 'native-hook', title: 'Updated original assistant reply', content: body, createdAt: 21, updatedAt: 21
    } })
    publisher.publishTimeline(upsert, { source: 'native-hook', observedAt: 21, run: session.run }, 'local')
    expect(first.send.mock.calls.at(-1)?.[1].event.mutation).toEqual(upsert.mutation)
  } finally { releaseEvents(); releaseFirst(); releaseSecond(); await controller.dispose() }
})

async function attachRunningAgentForStop(controller: RuntimeController, client: InstanceType<typeof runtimeFixture.FakeClient>,
  config: AppConfig, hostId = 'local') {
  const renderer = webContentsFixture(), detach = controller.attach(renderer)
  const status = agentStatusFixture(), run = { ...status.run, state: 'running' as const }
  const control = { kind: 'agent', hostId, agentSessionId: status.session.agentSessionId, run: status.session.run } as const
  client.reattachAgent.mockResolvedValueOnce({ session: status.session, attachment: { run, replay: [], gap: null } })
  client.runtimeProjection.mockResolvedValue({ hostId, subjects: [{
    subjectId: `agent:${hostId}:${control.agentSessionId}`, kind: 'agent', hostId, workspacePath: status.session.workspacePath,
    providerId: status.session.providerId, executorId: status.session.executorId, agentSession: status.session, run
  }] })
  const attachment = await controller.attachSession(renderer.id, control, 0, config)
  return { control, attachmentId: attachment.attachmentId, rendererId: renderer.id, async dispose() {
    try { await controller.detachSession(renderer.id, attachment.attachmentId) }
    finally { detach(); await controller.dispose() }
  } }
}

describe('RuntimeController configuration transaction', () => {
  beforeEach(() => {
    runtimeFixture.FakeClient.instances.length = 0
    runtimeFixture.FakeClient.failNextConnect = false
    runtimeFixture.FakeClient.initializeNext = undefined
    runtimeFixture.createdHosts.length = 0
    vi.clearAllMocks()
  })

  it('canonical original Session recheck reads a rebound Run without lifecycle or input', async () => {
    const controller = await configuredController(), client = runtimeFixture.FakeClient.instances[0]!, old = agentStatusFixture()
    const session = { ...old.session, run: { runId: 'canonical-rebound' } }
    client.refreshAgentSession.mockResolvedValueOnce(session)
    client.runtimeProjection.mockResolvedValueOnce({ hostId: 'local', subjects: [{ subjectId: 'agent:local:agent-1', kind: 'agent',
      hostId: 'local', workspacePath: old.session.workspacePath, providerId: 'codex', executorId: 'review', agentSession: session,
      run: { ...old.run, runId: session.run.runId } }] })
    const control: SessionControl = { kind: 'agent', hostId: 'local', agentSessionId: 'agent-1', run: old.session.run }
    await expect(controller.refresh(control, localConfig)).resolves.toMatchObject({ id: 'agent-1', control: { hostId: 'local', run: session.run } })
    expect(client.refreshAgentSession).toHaveBeenCalledExactlyOnceWith('agent-1')
    expect(client.createAgentWithDelivery).not.toHaveBeenCalled(); expect(client.resumeAgent).not.toHaveBeenCalled()
    expect(client.ensureAgentContinuity).not.toHaveBeenCalled(); expect(client.stopAgent).not.toHaveBeenCalled()
    await controller.dispose()
  })

  it('canonical original Session recheck refuses a foreign reply and retains observation failure', async () => {
    const controller = await configuredController(), client = runtimeFixture.FakeClient.instances[0]!, control: SessionControl = {
      kind: 'agent', hostId: 'local', agentSessionId: 'agent-1', run: { runId: 'run-1' }
    }
    client.refreshAgentSession.mockResolvedValueOnce({ ...agentStatusFixture().session, agentSessionId: 'foreign' })
    await expect(controller.refresh(control, localConfig)).rejects.toThrow('another original owner')
    client.refreshAgentSession.mockRejectedValueOnce(new Error('Original metadata read failed'))
    await expect(controller.refresh(control, localConfig)).rejects.toThrow('Original metadata read failed')
    expect(client.runtimeSubject).not.toHaveBeenCalled(); expect(client.ensureAgentContinuity).not.toHaveBeenCalled()
    expect(client.stopAgent).not.toHaveBeenCalled(); await controller.dispose()
  })

  it('reads the local Provider catalog without requiring a Runtime handshake', async () => {
    const controller = await configuredController(), client = runtimeFixture.FakeClient.instances[0]!
    const catalog = new AgentProviderRegistry().catalog()
    client.connect.mockRejectedValue(new AgentMuxError('Runtime unavailable', 'CONTROL_UNAVAILABLE'))
    client.providers.catalog.mockReturnValue(catalog)
    client.connect.mockClear()
    try {
      await expect(controller.providerCatalog()).resolves.toEqual(catalog)
      expect(client.connect).not.toHaveBeenCalled()
      expect(client.providers.catalog).toHaveBeenCalledOnce()
      expect(client.stopAgent).not.toHaveBeenCalled()
      expect(client.stopTerminal).not.toHaveBeenCalled()
    } finally { await controller.dispose() }
  })

  it('retains conflicting declarations under the exact Host in Provider observation', async () => {
    const controller = await configuredController()
    const otherHost = { ...remoteHost, id: 'other', hostname: 'other.example' }
    controller.commit(await controller.prepare({ ...localConfig, hosts: [...localConfig.hosts, remoteHost, otherHost] }))
    const [local, remote, other] = runtimeFixture.FakeClient.instances
    const [original] = new AgentProviderRegistry().catalog()
    const first = { ...original!, label: 'Local declaration', executable: 'local-wrapper' }
    const second = { ...original!, label: 'Remote declaration', executable: 'remote-wrapper' }
    const third = { ...original!, label: 'Other remote declaration', executable: 'other-wrapper' }
    local!.providers.catalog.mockReturnValue([first])
    remote!.providers.catalog.mockReturnValue([second])
    other!.providers.catalog.mockReturnValue([third])
    try {
      await vi.waitFor(() => expect([remote!.connected, other!.connected]).toEqual([true, true]))
      const observation = await controller.providerCatalog({ observation: true })
      expect(observation.catalogsByHost).toEqual({ local: [first], remote: [second], other: [third] })
    } finally { await controller.dispose() }
  })

  it('retains each connection observation origin and clears only that boundary through the real Main event consumer', async () => {
    const controller = await configuredController(), client = runtimeFixture.FakeClient.instances[0]!
    const renderer = webContentsFixture(), release = controller.attach(renderer)
    const send = (boundary: 'core-ctxmux' | 'consumer-core', state: 'lost' | 'restored', observedAt: number, diagnostic?: { code: string; message: string }) =>
      client.eventListener?.({ type: 'connection-state', state, observationOrigin: { kind: 'runtime-connection', boundary },
        evidence: { source: boundary === 'consumer-core' ? 'agentmux' : 'run-process', observedAt }, ...(diagnostic ? { diagnostic } : {}) })
    try {
      send('core-ctxmux', 'lost', _reshape_fixtureEpoch(0, 0, 100))
      send('consumer-core', 'lost', _reshape_fixtureEpoch(0, 0, 101))
      expect(controller.endpointWarningSnapshot().map(w => [w.observationOrigin?.boundary, w.evidence?.observedAt])).toEqual([
        ['core-ctxmux', 100], ['consumer-core', 101]
      ])
      const frames = renderer.send.mock.calls.map(call => call[1])
      expect(frames).toHaveLength(2)
      expect(frames[0].endpointObservation.warning).toMatchObject({ hostId: 'local', scope: 'observation', availability: 'unverified',
        observationOrigin: { kind: 'runtime-connection', boundary: 'core-ctxmux' }, evidence: { source: 'run-process', observedAt: _reshape_fixtureEpoch(0, 0, 100) } })
      send('consumer-core', 'restored', _reshape_fixtureEpoch(0, 0, 102))
      expect(controller.endpointWarningSnapshot()).toHaveLength(1)
      expect(controller.endpointWarningSnapshot()[0]!.observationOrigin?.boundary).toBe('core-ctxmux')
      send('core-ctxmux', 'restored', _reshape_fixtureEpoch(0, 0, 103), { code: 'CTXMUX_CONNECTION_OBSERVATION_PENDING', message: 'Session observation is pending' })
      expect(controller.endpointWarningSnapshot()).toContainEqual(expect.objectContaining({ availability: 'connected', code: 'CTXMUX_CONNECTION_OBSERVATION_PENDING' }))
      send('consumer-core', 'restored', _reshape_fixtureEpoch(0, 0, 104))
      expect(controller.endpointWarningSnapshot()).toHaveLength(1)
      send('core-ctxmux', 'restored', _reshape_fixtureEpoch(0, 0, 105))
      expect(controller.endpointWarningSnapshot()).toEqual([])
      expect(client.stopAgent).not.toHaveBeenCalled(); expect(client.stopTerminal).not.toHaveBeenCalled()
    } finally { release(); await controller.dispose() }
  })

  it('retains a missing or malformed connection observation origin from actual Unix wire without clearing either known boundary', async () => {
    const { AgentMuxControlServer } = await import('../../../packages/core/dist/public-rpc-server.js')
    const { connectAgentMuxRpc } = await import('../../../packages/core/dist/public-rpc-client.js')
    const { AgentMuxHostedRuntimeService } = await import('../../../packages/core/dist/hosted-runtime-service.js')
    const { connectHostedAgentMux } = await import('../../../packages/core/dist/hosted-client.js')
    const { rpcOwnerFixture } = await import('../../../packages/core/test/helpers/public-rpc-owner.js')
    const f = await rpcOwnerFixture([])
    f.inner.kernel.list = vi.fn(async () => [])
    vi.spyOn(f.client, 'runtimeIdentity').mockReturnValue({ hostId: 'local', instanceId: 'original-native', buildIdentity: 'fixture',
      protocolVersion: 22, processId: 42, ownership: 'unverified' })
    const owner = () => ({ runtimeId: 'original-core', ownerInstanceId: 'core-epoch', protocolVersion: 1 as const,
      processId: process.pid, ctxmux: f.client.runtimeIdentity(), availability: 'connected' as const })
    const service = new AgentMuxHostedRuntimeService(f.client, join(f.root, 'sessions.json'), owner)
    const server = new AgentMuxControlServer({ socketPath: join(f.root, 'connection.sock'), hostedRuntime: () => service })
    await server.start()
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    const consumer = await connectHostedAgentMux({ rpc })
    const controller = new RuntimeController(store, async () => consumer)
    controller.commit(await controller.prepare(localConfig))
    const renderer = webContentsFixture(), release = controller.attach(renderer)
    const publisher = (f.client as unknown as { publisher: { publish(event: AgentMuxClientEvent): void } }).publisher
    const wireEvent = (observationOrigin: unknown, observedAt: number, state = 'lost') => publisher.publish({ type: 'connection-state', state,
      ...(observationOrigin === undefined ? {} : { observationOrigin }), evidence: { source: 'run-process', observedAt } } as AgentMuxClientEvent)
    try {
      wireEvent({ kind: 'runtime-connection', boundary: 'core-ctxmux' }, _reshape_fixtureEpoch(0, 0, 1))
      wireEvent({ kind: 'runtime-connection', boundary: 'consumer-core' }, _reshape_fixtureEpoch(0, 0, 2))
      await vi.waitFor(() => expect(controller.endpointWarningSnapshot()).toHaveLength(2))
      wireEvent(undefined, _reshape_fixtureEpoch(0, 0, 3), 'restored')
      await vi.waitFor(() => expect(controller.endpointWarningSnapshot()).toHaveLength(3))
      wireEvent({ kind: 'runtime-connection', boundary: 'unrecognized' }, _reshape_fixtureEpoch(0, 0, 4), 'restored')
      await vi.waitFor(() => expect(controller.endpointWarningSnapshot()).toContainEqual(expect.objectContaining({
        observationOrigin: null, code: 'CONTROL_PROTOCOL_ERROR', availability: 'unverified', evidence: { source: 'run-process', observedAt: _reshape_fixtureEpoch(0, 0, 4) } })))
      expect(controller.endpointWarningSnapshot().map(warning => warning.observationOrigin?.boundary ?? null)).toEqual(['core-ctxmux', 'consumer-core', null])
      expect(renderer.send.mock.calls).toHaveLength(4)
      wireEvent({ kind: 'runtime-connection', boundary: 'consumer-core' }, _reshape_fixtureEpoch(0, 0, 5), 'restored')
      await vi.waitFor(() => expect(controller.endpointWarningSnapshot()).toHaveLength(2))
      expect(controller.endpointWarningSnapshot()).toContainEqual(expect.objectContaining({ observationOrigin: null }))
      wireEvent({ kind: 'runtime-connection', boundary: 'core-ctxmux' }, _reshape_fixtureEpoch(0, 0, 6), 'restored')
      await vi.waitFor(() => expect(controller.endpointWarningSnapshot()).toEqual([]))
      expect(renderer.send.mock.calls.at(-1)![1].endpointObservation).toEqual({ step: 'Core to ctxmux connection', warning: null,
        resolvedSteps: ['Connection observation source unconfirmed'] })
      expect(f.inner.kernel.stop).not.toHaveBeenCalled()
    } finally { release(); await controller.dispose(); await rpc.dispose(); await server.stop(); await service.dispose(); await f.close() }
  })

  it('keeps exact terminal input, paste and control available with a persistent pending observation window', async () => {
    const controller = await configuredController(), client = runtimeFixture.FakeClient.instances[0]!
    const control: SessionControl = { kind: 'agent', hostId: 'local', agentSessionId: 'original-agent', run: { runId: 'original-run' } }
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    client.connect.mockClear()
    client.connectRuntime.mockClear()
    client.connect.mockImplementation(() => pending)
    Object.assign(client, { pasteAgent: vi.fn(async () => {}), signalAgent: vi.fn(async () => {}) })
    const diag = { code: 'CTXMUX_CONNECTION_OBSERVATION_PENDING', message: 'Original terminal is available; Session observation pending. Retry observation.' }
    client.eventListener?.({ type: 'connection-state', state: 'restored', diagnostic: diag, evidence: { source: 'run-process', observedAt: _reshape_fixtureEpoch(0, 0, 1) } })
    let input: Promise<void> | undefined
    try {
      let written = false
      input = controller.write(control, 'original input', 'user').then(() => { written = true })
      void input.catch(() => {})
      await vi.waitFor(() => expect(written).toBe(true))
      await input
      await controller.paste(control, 'original paste', 'terminal paste')
      await controller.interrupt(control)
      expect((client as any).signalAgent).toHaveBeenCalledExactlyOnceWith('original-agent', control.run, 'SIGINT')
      expect(client.connect).not.toHaveBeenCalled()
      expect(client.connectRuntime).toHaveBeenCalledTimes(3)
      expect(client.writeAgent).toHaveBeenCalledExactlyOnceWith({ agentSessionId: 'original-agent', expectedRun: { runId: 'original-run' }, data: 'original input', source: 'user' })
      expect((client as any).pasteAgent).toHaveBeenCalledExactlyOnceWith({ agentSessionId: 'original-agent', expectedRun: { runId: 'original-run' }, text: 'original paste', terminalData: 'terminal paste' })
      expect(controller.endpointWarningSnapshot()).toContainEqual(expect.objectContaining({ hostId: 'local', code: diag.code, message: diag.message }))
      client.eventListener?.({ type: 'connection-state', state: 'restored', evidence: { source: 'run-process', observedAt: _reshape_fixtureEpoch(0, 0, 2) } })
      expect(controller.endpointWarningSnapshot()).toEqual([])
    } finally { release(); await input?.catch(() => {}); await controller.dispose() }
  })

  it('retains the original Host and working input when the Provider catalog read fails', async () => {
    const controller = await configuredController(), client = runtimeFixture.FakeClient.instances[0]!
    Object.assign(client, { runtimeOwnerIdentity: vi.fn(() => null) })
    const host = controller.executionHost('local'), originalSession = client.agentSession()
    const failure = new AgentMuxError('The original Host observation is unavailable.', 'CONTROL_UNAVAILABLE')
    client.providers.catalog.mockImplementationOnce(() => { throw failure })
    try {
      await expect(controller.providerCatalog()).rejects.toBe(failure)
      expect(client.providers.catalog).toHaveBeenCalledOnce()
      expect(controller.executionHost('local')).toBe(host)
      expect(client.agentSession()).toEqual(originalSession)
      expect(client.dispose).not.toHaveBeenCalled()
      expect(client.stopAgent).not.toHaveBeenCalled()
      expect(client.stopTerminal).not.toHaveBeenCalled()
      client.listRuns.mockResolvedValue([{ runId: 'healthy-terminal', acceptedInputBytes: 0 }])
      await controller.write({ kind: 'terminal', hostId: 'local', runId: 'healthy-terminal', run: { runId: 'healthy-terminal' } }, 'Still working', 'user')
      expect(client.writeTerminal).toHaveBeenCalledExactlyOnceWith({ runId: 'healthy-terminal' }, expect.objectContaining({ data: 'Still working' }))
    } finally { await controller.dispose() }
  })

  it('isolates a failed first Host Provider observation and keeps the other Host catalog and input', async () => {
    const controller = await configuredController()
    const config = { ...localConfig, hosts: [...localConfig.hosts, remoteHost] }
    controller.commit(await controller.prepare(config))
    const [first, healthy] = runtimeFixture.FakeClient.instances
    const failure = new AgentMuxError('Original Provider RPC ended before response.', 'CONTROL_UNAVAILABLE')
    const catalog = new AgentProviderRegistry().catalog()
    first!.providers.catalog.mockImplementation(() => { throw failure })
    healthy!.providers.catalog.mockReturnValue(catalog)
    const originalHost = controller.executionHost('remote'), originalSession = healthy!.agentSession()
    try {
      await expect(controller.providerCatalog()).resolves.toEqual(catalog)
      expect(catalog.length).toBeGreaterThan(0)
      expect(first!.providers.catalog).toHaveBeenCalledOnce()
      expect(controller.endpointWarningSnapshot()).toContainEqual(expect.objectContaining({ hostId: 'local',
        step: 'Reading Provider catalog', availability: 'unverified', message: failure.message }))
      expect(controller.executionHost('remote')).toBe(originalHost)
      expect(healthy!.agentSession()).toEqual(originalSession)
      healthy!.listRuns.mockResolvedValue([{ runId: 'original-healthy-run', acceptedInputBytes: 0 }])
      await controller.write({ kind: 'terminal', hostId: 'remote', runId: 'original-healthy-run',
        run: { runId: 'original-healthy-run' } }, 'original healthy input', 'user')
      expect(healthy!.writeTerminal).toHaveBeenCalledExactlyOnceWith({ runId: 'original-healthy-run' },
        expect.objectContaining({ data: 'original healthy input' }))
      for (const client of [first!, healthy!]) {
        expect(client.dispose).not.toHaveBeenCalled(); expect(client.stopAgent).not.toHaveBeenCalled()
        expect(client.stopTerminal).not.toHaveBeenCalled()
      }
    } finally { await controller.dispose() }
  })

  it('isolates retained History observations without requiring a Runtime connection', async () => {
    const controller = await configuredController()
    const config = { ...localConfig, hosts: [...localConfig.hosts, remoteHost] }
    controller.commit(await controller.prepare(config))
    const [healthy, failing] = runtimeFixture.FakeClient.instances
    const history: AgentSessionHistoryDescriptor[] = [{ agentSessionId: 'original-retired', hostId: 'local', state: 'retired', retiredAt: _reshape_fixtureEpoch(0, 0, 3) }]
    healthy!.sessionHistorySources.mockResolvedValue(history)
    failing!.sessionHistorySources.mockRejectedValue(new Error('The retained Store observation failed.'))
    await vi.waitFor(() => expect(failing!.connected).toBe(true))
    healthy!.connect.mockClear(); failing!.connect.mockClear()
    try {
      await expect(controller.sessionHistorySources({ observation: true })).resolves.toEqual({ sources: history,
        warnings: [expect.objectContaining({ hostId: 'remote', scope: 'observation', availability: 'connected' })] })
      await expect(controller.sessionHistorySources()).rejects.toThrow('retained Store observation failed')
      expect(healthy!.connect).not.toHaveBeenCalled(); expect(failing!.connect).not.toHaveBeenCalled()
      expect(controller.endpointWarningSnapshot()).toContainEqual(expect.objectContaining({ hostId: 'remote',
        step: 'Reading retained History sources', availability: 'connected' }))
      expect((await controller.snapshot(config)).runtimeEndpointWarnings).toContainEqual(expect.objectContaining({ hostId: 'remote',
        step: 'Reading retained History sources', availability: 'connected' }))
    } finally { await controller.dispose() }
  })

  it('keeps failed Provider and History steps independent until the exact observation succeeds', async () => {
    const controller = await configuredController()
    const config = { ...localConfig, hosts: [...localConfig.hosts, remoteHost] }
    controller.commit(await controller.prepare(config))
    const [, remote] = runtimeFixture.FakeClient.instances
    await vi.waitFor(() => expect(remote!.connected).toBe(true))
    remote!.providers.catalog.mockImplementation(() => { throw new Error('Provider bootstrap read failed') })
    remote!.sessionHistorySources.mockRejectedValue(new Error('History Store read failed'))
    try {
      await controller.providerCatalog(); await controller.sessionHistorySources({ observation: true })
      const warnings = () => controller.endpointWarningSnapshot().filter(warning => warning.hostId === 'remote')
      expect(warnings().map(warning => [warning.step, warning.availability])).toEqual([
        ['Reading Provider catalog', 'connected'], ['Reading retained History sources', 'connected']
      ])
      await controller.snapshot(config)
      remote!.eventListener?.({ type: 'connection-state', state: 'restored',
        observationOrigin: { kind: 'runtime-connection', boundary: 'consumer-core' }, evidence: { source: 'agentmux', observedAt: Date.now() } })
      expect(warnings()).toHaveLength(2)
      remote!.providers.catalog.mockReturnValue([])
      await controller.providerCatalog()
      expect(warnings().map(warning => warning.step)).toEqual(['Reading retained History sources'])
      remote!.sessionHistorySources.mockResolvedValue([])
      await controller.sessionHistorySources()
      expect(warnings()).toEqual([])
    } finally { await controller.dispose() }
  })

  it.each(['Provider', 'History'] as const)('reports an all-Host %s observation failure as the original error', async (step) => {
    const controller = await configuredController()
    const config = { ...localConfig, hosts: [...localConfig.hosts, remoteHost] }
    controller.commit(await controller.prepare(config))
    const [first, second] = runtimeFixture.FakeClient.instances
    await vi.waitFor(() => expect(second!.connected).toBe(true))
    const failure = new AgentMuxError('Original observation failure.', 'CONTROL_UNAVAILABLE')
    for (const client of [first!, second!]) {
      if (step === 'Provider') client.providers.catalog.mockImplementation(() => { throw failure })
      else client.sessionHistorySources.mockRejectedValue(failure)
    }
    try {
      await expect(step === 'Provider' ? controller.providerCatalog() : controller.sessionHistorySources()).rejects.toBe(failure)
      if (step === 'History') await expect(controller.sessionHistorySources({ observation: true })).rejects.toBe(failure)
      else await expect(controller.providerCatalog({ observation: true })).rejects.toBe(failure)
      expect(controller.endpointWarningSnapshot()).toEqual(expect.arrayContaining([
        expect.objectContaining({ hostId: 'local', message: failure.message }),
        expect.objectContaining({ hostId: 'remote', message: failure.message })
      ]))
    } finally { await controller.dispose() }
  })

  it.each(['Provider', 'History'] as const)('rejects a retired Host %s observation without contaminating its replacement', async (step) => {
    const controller = await configuredController()
    const config = { ...localConfig, hosts: [...localConfig.hosts, remoteHost] }
    controller.commit(await controller.prepare(config))
    const original = runtimeFixture.FakeClient.instances[1]!
    await vi.waitFor(() => expect(original.connected).toBe(true))
    const observation = deferred<void>()
    if (step === 'Provider') original.providerCatalogRead.mockImplementationOnce(async () => { await observation.promise; return { routeHostId: 'local', runtimeId: null, observedAt: Date.now(), catalog: original.providers.catalog() } })
    else original.sessionHistorySources.mockImplementationOnce(async () => { await observation.promise; return [{ agentSessionId: 'retired-owner-data', hostId: 'local', state: 'active' }] })
    const pending = step === 'Provider' ? controller.providerCatalog({ observation: true }) : controller.sessionHistorySources({ observation: true })
    const changed: AppConfig = { ...config, hosts: [config.hosts[0]!, { ...remoteHost, hostname: 'replacement.example.test' }] }
    try {
      controller.commit(await controller.prepare(changed))
      const replacement = runtimeFixture.FakeClient.instances[2]!
      observation.resolve()
      if (step === 'Provider') expect(await pending).toEqual({ catalog: [], warnings: [expect.objectContaining({ hostId: 'remote', scope: 'observation', code: 'EXECUTOR_HOST_CHANGED' })] })
      else expect(await pending).toEqual({ sources: [], warnings: [expect.objectContaining({ hostId: 'remote', scope: 'observation', code: 'EXECUTOR_HOST_CHANGED' })] })
      if (step === 'Provider') expect(original.providerCatalogRead).toHaveBeenCalledOnce()
      expect(controller.endpointWarningSnapshot().filter(warning => warning.hostId === 'remote')).toEqual([])
      expect(replacement.sessionHistorySources).not.toHaveBeenCalled()
      expect(replacement.providers.catalog).not.toHaveBeenCalled()
    } finally { observation.resolve(); await pending.catch(() => {}); await controller.dispose() }
  })

  it.each(['Provider', 'History'] as const)('retains the successful Host and the read-cut warning when a completed %s owner is replaced', async (step) => {
    const controller = await configuredController()
    const config = { ...localConfig, hosts: [{ ...remoteHost, id: 'waiting' }, remoteHost] }
    controller.commit(await controller.prepare(config))
    // The initial local client was retired by this two-remote-Host configuration.
    const [waiting, completed] = runtimeFixture.FakeClient.instances.slice(1)
    await vi.waitFor(() => expect(waiting!.connected && completed!.connected).toBe(true))
    const release = deferred<void>()
    const registry = new AgentProviderRegistry().catalog()
    const retainedProvider = registry.filter(entry => entry.id === 'claude'), oldProvider = registry.filter(entry => entry.id === 'codex')
    if (step === 'Provider') {
      waiting!.providerCatalogRead.mockImplementationOnce(async () => { await release.promise; return { routeHostId: 'local', runtimeId: null, observedAt: Date.now(), catalog: waiting!.providers.catalog() } })
      waiting!.providers.catalog.mockReturnValue(retainedProvider)
      completed!.providers.catalog.mockReturnValue(oldProvider)
    } else {
      waiting!.sessionHistorySources.mockImplementationOnce(async () => { await release.promise; return [{ agentSessionId: 'retained-cut', hostId: 'waiting', state: 'active' }] })
      completed!.sessionHistorySources.mockResolvedValue([{ agentSessionId: 'old-owner-data', hostId: 'waiting', state: 'active' }])
    }
    const pending = step === 'Provider' ? controller.providerCatalog({ observation: true }) : controller.sessionHistorySources({ observation: true })
    try {
      await vi.waitFor(() => expect(step === 'Provider' ? completed!.providers.catalog : completed!.sessionHistorySources).toHaveBeenCalledOnce())
      controller.commit(await controller.prepare({ ...config, hosts: [config.hosts[0]!, { ...remoteHost, hostname: 'replacement.example.test' }] }))
      // A fresh read has already confirmed the replacement. The older cut cannot overwrite it.
      if (step === 'Provider') await controller.providerCatalog()
      else await controller.sessionHistorySources()
      release.resolve()
      const cut = await pending
      if (step === 'Provider') {
        expect(cut).toEqual({ catalog: retainedProvider, warnings: [expect.objectContaining({ hostId: 'remote', scope: 'observation', code: 'EXECUTOR_HOST_CHANGED' })] })
      } else expect(cut).toEqual({ sources: [{ agentSessionId: 'retained-cut', hostId: 'waiting', state: 'active' }],
        warnings: [expect.objectContaining({ hostId: 'remote', scope: 'observation', code: 'EXECUTOR_HOST_CHANGED' })] })
      expect(controller.endpointWarningSnapshot().filter(warning => warning.hostId === 'remote')).toEqual([])
    } finally { release.resolve(); await pending.catch(() => {}); await controller.dispose() }
  })

  it('prepares the changed Host projection before commit and confirms its endpoint in the background', async () => {
    const controller = await configuredController()
    const next = { ...localConfig, hosts: [...localConfig.hosts, remoteHost] }

    const preparation = await controller.prepare(next)
    expect(runtimeFixture.FakeClient.instances[1]?.connect).not.toHaveBeenCalled()
    expect(() => controller.executionHost('remote')).toThrow('not configured')

    controller.commit(preparation)
    expect(runtimeFixture.FakeClient.instances[1]?.connect).toHaveBeenCalledOnce()
    expect(controller.executionHost('remote')).toMatchObject({ id: 'remote' })
  })

  it('checks with a fresh temporary client and releases it while the connected owner still accepts input', async () => {
    const controller = await configuredController(), connected = runtimeFixture.FakeClient.instances[0]!
    const connectedHost = controller.executionHost('local')
    try {
      expect(await controller.checkHost(localConfig.hosts[0]!)).toEqual({ detail: 'Runtime 0.1.0 · protocol 5' })
      expect(runtimeFixture.FakeClient.instances).toHaveLength(2)
      const temporary = runtimeFixture.FakeClient.instances[1]!
      expect(temporary).not.toBe(connected); expect(temporary.dispose).toHaveBeenCalledOnce()
      expect(runtimeFixture.createdHosts).toHaveLength(2)
      expect(runtimeFixture.createdHosts[1]!.dispose).toHaveBeenCalledOnce()
      expect(connected.dispose).not.toHaveBeenCalled(); expect(connected.stopTerminal).not.toHaveBeenCalled()
      expect(connected.stopAgent).not.toHaveBeenCalled(); expect(connected.listRuns).not.toHaveBeenCalled()
      expect(controller.executionHost('local')).toBe(connectedHost)
      connected.listRuns.mockResolvedValue([{ runId: 'healthy-terminal', acceptedInputBytes: 0 }])
      await controller.write({ kind: 'terminal', hostId: 'local', runId: 'healthy-terminal', run: { runId: 'healthy-terminal' } }, 'Still working', 'user')
      expect(connected.writeTerminal).toHaveBeenCalledExactlyOnceWith({ runId: 'healthy-terminal' }, expect.objectContaining({ data: 'Still working' }))
      expect(temporary.writeTerminal).not.toHaveBeenCalled()
    } finally { await controller.dispose() }
  })

  it('propagates temporary read and release failures after trying both client and Host cleanup', async () => {
    const controller = await configuredController(), connected = runtimeFixture.FakeClient.instances[0]!
    try {
      runtimeFixture.FakeClient.initializeNext = client => {
        client.runtimeIdentity.mockImplementationOnce(() => { throw new Error('Identity read failed') })
      }
      await expect(controller.checkHost(localConfig.hosts[0]!)).rejects.toThrow('Identity read failed')
      expect(runtimeFixture.FakeClient.instances[1]!.dispose).toHaveBeenCalledOnce()
      expect(runtimeFixture.createdHosts[1]!.dispose).toHaveBeenCalledOnce()
      runtimeFixture.FakeClient.initializeNext = client => {
        client.dispose.mockRejectedValueOnce(new Error('Client release failed'))
        runtimeFixture.createdHosts.at(-1)!.dispose.mockRejectedValueOnce(new Error('Host release failed'))
      }
      await expect(controller.checkHost(localConfig.hosts[0]!)).rejects.toThrow('Failed to dispose prepared Runtime hosts.')
      expect(runtimeFixture.FakeClient.instances[2]!.dispose).toHaveBeenCalledOnce()
      expect(runtimeFixture.createdHosts[2]!.dispose).toHaveBeenCalledOnce()
      expect(connected.dispose).not.toHaveBeenCalled(); expect(controller.executionHost('local').id).toBe('local')
    } finally { await controller.dispose() }
  })

  // T-002 发现四态：detect 必须把探测的三态结局逐一透传，不折叠。check-failed（环境退化，没查成）
  // 与 missing（查成了，确实没装）是两件事——那次误报正是把前者显示成了后者。unknown（还没查）
  // 不是 detect 能得出的结论，由 store 的 checking 承载，故 detect 只透传三态。
  it('carries the probe outcome verbatim so check-failed never collapses into missing', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const config: AppConfig = {
      ...localConfig,
      executors: {
        'codex-review': { label: 'Codex review', providerId: 'codex', command: 'codex', args: [], env: { CODEX_TOKEN: 'sk-secret-value' }, injectAgentMuxGuide: true }
      }
    }

    client.probeExecutorAvailability.mockResolvedValueOnce({ executable: 'codex', availability: 'available' })
    await expect(controller.detect('codex-review', 'local', config))
      .resolves.toMatchObject({ availability: 'available' })
    client.probeExecutorAvailability.mockResolvedValueOnce({ executable: 'codex', availability: 'missing' })
    await expect(controller.detect('codex-review', 'local', config))
      .resolves.toMatchObject({ availability: 'missing' })
    client.probeExecutorAvailability.mockResolvedValueOnce({ executable: 'codex', availability: 'check-failed', cause: { code: 'EIO', message: 'controlled executable read failure' } })
    const checkFailed = await controller.detect('codex-review', 'local', config)
    // 单钉这条判据：探测说 check-failed，detect 就必须报 check-failed，绝不许退化成 missing。
    // 破坏点：runtime-controller.detect 里若把三态压回 boolean 再 ready?missing，这条红。
    expect(checkFailed.availability).toBe('check-failed')
  })

  // T-002 不暴露环境值：发现元信息里不许出现任何环境变量的**值**（token/路径）。detect 只带
  // executorId/providerId/hostId/availability——env 是启动期才用的，不进发现面。
  it('never leaks an environment variable value onto the discovery surface', async () => {
    const controller = await configuredController()
    const config: AppConfig = {
      ...localConfig,
      executors: {
        'codex-review': { label: 'Codex review', providerId: 'codex', command: 'codex', args: [], env: { CODEX_TOKEN: 'sk-secret-value' }, injectAgentMuxGuide: true }
      }
    }

    const detection = await controller.detect('codex-review', 'local', config)
    // 判据落在**实际序列化的那份对象**上，不是「object 里没有 env 字段」——后者在有人把 env 塞进
    // 一个内部对象再 spread 出来时会假绿。这里断言整个 JSON 里不含那个秘密值。
    expect(JSON.stringify(detection)).not.toContain('sk-secret-value')
  })

  it.each(['connect', 'probe'] as const)('rejects this diagnostic when the same Host owner changes during %s', async (stage) => {
    // Controlled clients exercise the actual RuntimeController transaction and detect owner.
    // They do not prove SSH support or the health of an external Runtime.
    const controller = await configuredController()
    const config: AppConfig = { ...localConfig, hosts: [...localConfig.hosts, remoteHost], executors: {
      review: { label: 'Review', providerId: 'codex', command: 'authored-review', args: [], env: {}, injectAgentMuxGuide: true }
    } }
    controller.commit(await controller.prepare(config))
    const healthy = runtimeFixture.FakeClient.instances[0]!
    const original = runtimeFixture.FakeClient.instances[1]!
    const entered = deferred<void>(), release = deferred<void>(), dispose = deferred<void>()
    original.dispose.mockImplementationOnce(async () => await dispose.promise)
    if (stage === 'connect') original.connect.mockImplementationOnce(async () => { entered.resolve(); await release.promise })
    else original.probeExecutorAvailability.mockImplementationOnce(async () => {
      entered.resolve(); await release.promise
      return { executable: 'provider-resolved-review', availability: 'available' }
    })
    const pending = controller.detect('review', 'remote', config)
    try {
      await entered.promise
      const changed: AppConfig = { ...config, hosts: [config.hosts[0]!, { ...remoteHost, hostname: 'later.example.test' }] }
      controller.commit(await controller.prepare(changed))
      expect(runtimeFixture.FakeClient.instances).toHaveLength(3)
      const replacement = runtimeFixture.FakeClient.instances[2]!
      release.resolve()
      const result = await pending
      expect(result).toMatchObject({
        input: { executorId: 'review', providerId: 'codex', command: 'authored-review', host: remoteHost },
        availability: 'check-failed', cause: { code: 'EXECUTOR_HOST_CHANGED', message: expect.stringContaining('changed') }
      })
      if (stage === 'connect') {
        expect(result).not.toHaveProperty('executable')
        expect(original.probeExecutorAvailability).not.toHaveBeenCalled()
      } else {
        expect(result.executable).toBe('provider-resolved-review')
        expect(original.probeExecutorAvailability).toHaveBeenCalledExactlyOnceWith('codex', 'authored-review')
      }
      expect(replacement.probeExecutorAvailability).not.toHaveBeenCalled()
      expect(healthy.stopAgent).not.toHaveBeenCalled(); expect(healthy.stopTerminal).not.toHaveBeenCalled()
      expect(healthy.writeTerminal).not.toHaveBeenCalled()
      healthy.listRuns.mockResolvedValue([{ runId: 'healthy-terminal', acceptedInputBytes: 0 }])
      await controller.write({ kind: 'terminal', hostId: 'local', runId: 'healthy-terminal', run: { runId: 'healthy-terminal' } }, 'Still working', 'user')
      expect(healthy.writeTerminal).toHaveBeenCalledExactlyOnceWith({ runId: 'healthy-terminal' }, expect.objectContaining({ data: 'Still working' }))
    } finally {
      release.resolve(); dispose.resolve()
      await pending
      await controller.dispose()
    }
  })

  it('retains a reconnectable remote endpoint and reports an unverified handshake without blocking local input', async () => {
    const controller = await configuredController()
    const next = { ...localConfig, hosts: [...localConfig.hosts, remoteHost] }
    runtimeFixture.FakeClient.failNextConnect = true
    const prepared = await controller.prepare(next)
    expect(prepared.hosts).toHaveLength(1)
    expect(prepared.hosts[0]?.warning).toMatchObject({ hostId: 'remote', step: 'Connecting to Runtime', availability: 'unverified' })
    controller.commit(prepared)
    try {
      await vi.waitFor(async () => {
        const issues = (await controller.snapshot(next)).runtimeEndpointWarnings?.filter(item => item.hostId === 'remote')
        expect(issues?.find(item => item.scope !== 'observation' && item.step === 'Connecting to Runtime'))
          .toMatchObject({ availability: 'unverified', code: 'RUNTIME_UNAVAILABLE' })
        expect(issues?.find(item => item.scope === 'observation' && item.observationOrigin?.boundary === 'consumer-core'))
          .toMatchObject({ step: 'Core control connection', code: 'RUNTIME_UNAVAILABLE', message: 'Runtime discovery failed' })
      })
      const [local, remote] = runtimeFixture.FakeClient.instances
      const control = { kind: 'terminal', hostId: 'local', runId: 'local-control', run: { runId: 'local-control' } } as const
      await controller.write(control, 'Local input', 'user')
      expect(local!.writeTerminalBytes).toHaveBeenCalledTimes(1)
      expect(local!.writeTerminalBytes.mock.calls[0]?.slice(0, 2)).toEqual([control.run, 'Local input'])
      expect(remote!.writeTerminalBytes).not.toHaveBeenCalled()
      expect(controller.executionHost('remote')).toMatchObject({ id: 'remote' })
      expect(local!.dispose).not.toHaveBeenCalled()
      expect(remote!.dispose).not.toHaveBeenCalled()
    } finally { await controller.dispose() }
  })

  it('does not reserve or replace a live owner when only its display label changes', async () => {
    const controller = await configuredController()
    const next: AppConfig = { ...localConfig, hosts: [{ ...localConfig.hosts[0]!, label: 'Renamed Mac' }] }
    const preparation = await controller.prepare(next)
    expect(preparation.hosts).toEqual([])
    expect(preparation.reservedHostIds).toEqual([])
    expect(runtimeFixture.FakeClient.instances).toHaveLength(1)
    controller.commit(preparation)
    expect(runtimeFixture.FakeClient.instances[0]!.dispose).not.toHaveBeenCalled()
    await controller.dispose()
  })

  it('does not replace an SSH owner when dormant Tailcat credentials are edited', async () => {
    const controller = await configuredController()
    controller.commit(await controller.prepare({ ...localConfig, hosts: [...localConfig.hosts, remoteHost] }))
    const original = runtimeFixture.FakeClient.instances[1]!
    try {
      const next: AppConfig = { ...localConfig, hosts: [...localConfig.hosts, { ...remoteHost, transport: 'ssh',
        tailcat: { address: 'tcFixture_-0123', keyFile: 'saved-client' } }] }
      const preparation = await controller.prepare(next)
      expect(preparation.hosts).toEqual([])
      expect(preparation.reservedHostIds).toEqual([])
      expect(runtimeFixture.FakeClient.instances).toHaveLength(2)
      controller.commit(preparation)
      expect(original.dispose).not.toHaveBeenCalled()
    } finally { await controller.dispose() }
  })

  it('keeps the original Host working while a replacement connection is still being prepared', async () => {
    const candidate = deferred<void>()
    const replacement = { ...remoteHost, hostname: 'replacement.example.test' }
    const controller = await configuredController(async (host, sessionStore) => {
      const client = await localRuntimeConnector(host, sessionStore)
      if (host.kind === 'ssh' && host.hostname === replacement.hostname) await candidate.promise
      return client
    })
    const config: AppConfig = { ...localConfig, hosts: [...localConfig.hosts, remoteHost] }
    controller.commit(await controller.prepare(config))
    const original = runtimeFixture.FakeClient.instances[1]!
    await vi.waitFor(() => expect(original.connected).toBe(true))
    const control: SessionControl = { kind: 'terminal', hostId: 'remote', runId: 'healthy-run', run: { runId: 'healthy-run' } }
    Object.assign(original, { writeTerminalBytes: vi.fn(async (_run: unknown, data: string) => ({
      appliedByteRange: { startByte: 0, endByte: data.length }, acceptedThroughByte: data.length })) })
    const changed: AppConfig = { ...config, hosts: [config.hosts[0]!, replacement] }
    const preparing = controller.prepare(changed)
    try {
      await vi.waitFor(() => expect(runtimeFixture.FakeClient.instances).toHaveLength(3))
      // The replacement is still connecting. Every capability of the original connection stays reachable.
      await controller.write(control, 'still typing', 'user')
      expect((original as unknown as { writeTerminalBytes: ReturnType<typeof vi.fn> }).writeTerminalBytes)
        .toHaveBeenCalledExactlyOnceWith(control.run, 'still typing', undefined)
      const inspected = { key: { kind: 'prompt' as const, agentSessionId: 'agent-1', expectedRun: { runId: 'healthy-run' }, submissionId: 'original-input' } }
      const mailbox = { agentSessionId: 'agent-1', queueId: 'original-mailbox', cut: { incarnation: 'original-journal', throughSequence: 0 },
        budgetBytes: 65536, items: [], nextCursor: null, coverage: { kind: 'recorded-inputs', unrecorded: 'unconfirmed' } }
      Object.assign(original, { inspectAgentInput: vi.fn(async () => inspected), readAgentInputMailbox: vi.fn(async () => mailbox) })
      const agent: SessionControl = { kind: 'agent', hostId: 'remote', agentSessionId: 'agent-1', run: { runId: 'healthy-run' } }
      expect(await controller.inspectInput(agent, inspected.key)).toBe(inspected)
      expect(await controller.inputMailbox(agent)).toEqual(mailbox)
      await controller.stopSession(agent, 'explicit-stop')
      expect(original.stopAgent).toHaveBeenCalledExactlyOnceWith(agent.agentSessionId, agent.run, { operationId: 'explicit-stop' })
      candidate.resolve()
      controller.commit(await preparing)
      expect(controller.executionHost('remote')).toBe(runtimeFixture.createdHosts.at(-1))
      expect(original.dispose).toHaveBeenCalledOnce()
    } finally { candidate.resolve(); await preparing.catch(() => {}); await controller.dispose() }
  })

  it('refuses a Host change at once while the original Host still has work in flight, and keeps that work', async () => {
    const controller = await configuredController()
    const config: AppConfig = { ...localConfig, hosts: [...localConfig.hosts, remoteHost] }
    controller.commit(await controller.prepare(config))
    const original = runtimeFixture.FakeClient.instances[1]!
    await vi.waitFor(() => expect(original.connected).toBe(true))
    const control: SessionControl = { kind: 'terminal', hostId: 'remote', runId: 'healthy-run', run: { runId: 'healthy-run' } }
    const reply = deferred<void>()
    Object.assign(original, { writeTerminalBytes: vi.fn(async (_run: unknown, data: string) => {
      await reply.promise
      return { appliedByteRange: { startByte: 0, endByte: data.length }, acceptedThroughByte: data.length }
    }) })
    const pending = controller.write(control, 'reply still unknown', 'user')
    const changed: AppConfig = { ...config, hosts: [config.hosts[0]!, { ...remoteHost, hostname: 'replacement.example.test' }] }
    let attempt: ReturnType<RuntimeController['prepare']> | undefined
    try {
      await vi.waitFor(() => expect((original as unknown as { writeTerminalBytes: ReturnType<typeof vi.fn> }).writeTerminalBytes).toHaveBeenCalledOnce())
      // The attempt is refused without waiting for the unknown reply, and no candidate connection is opened.
      attempt = controller.prepare(changed)
      const result = vi.fn()
      void attempt.then(() => result('unexpected preparation'), result)
      await vi.waitFor(() => expect(result).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        code: 'SETTING_RESOURCE_IN_USE', message: expect.stringMatching(/remote.*in progress/u)
      })))
      expect(runtimeFixture.FakeClient.instances).toHaveLength(2)
      // The refused attempt leaves no gate behind: the original input still completes and later work is admitted.
      reply.resolve()
      await pending
      await controller.write(control, 'after the refusal', 'user')
      expect(original.dispose).not.toHaveBeenCalled(); expect(original.stopTerminal).not.toHaveBeenCalled()
      // Once the original Host is idle, the same change goes through.
      controller.commit(await controller.prepare(changed))
      expect(original.dispose).toHaveBeenCalledOnce()
    } finally {
      reply.resolve()
      await pending.catch(() => {})
      const unexpected = await attempt?.catch(() => undefined)
      if (unexpected) await controller.discard(unexpected)
      await controller.dispose()
    }
  })

  it('keeps the original Host when work invalidates the Runtime facts read for retirement', async () => {
    const controller = await configuredController()
    const config: AppConfig = { ...localConfig, hosts: [...localConfig.hosts, remoteHost] }
    controller.commit(await controller.prepare(config))
    const original = runtimeFixture.FakeClient.instances[1]!
    await vi.waitFor(() => expect(original.connected).toBe(true))
    const originalHost = controller.executionHost('remote')
    const control: SessionControl = { kind: 'terminal', hostId: 'remote', runId: 'healthy-run', run: { runId: 'healthy-run' } }
    const receipt = { appliedByteRange: { startByte: 0, endByte: 6 }, acceptedThroughByte: 6 }
    Object.assign(original, { writeTerminalBytes: vi.fn(async () => receipt) })
    const observed = deferred<void>()
    original.listRuns.mockImplementationOnce(async () => { await observed.promise; return [] })
    const changed: AppConfig = { ...config, hosts: [config.hosts[0]!, { ...remoteHost, hostname: 'replacement.example.test' }] }
    const preparing = controller.prepare(changed)
    void preparing.catch(() => {})
    try {
      await vi.waitFor(() => expect(original.listRuns).toHaveBeenCalledOnce())
      await controller.write(control, 'typing', 'user')
      observed.resolve()
      await expect(preparing).rejects.toMatchObject({ code: 'SETTING_RESOURCE_IN_USE',
        message: expect.stringMatching(/remote.*received work/u) })
      expect(controller.executionHost('remote')).toBe(originalHost)
      expect(original.dispose).not.toHaveBeenCalled()
      expect(runtimeFixture.FakeClient.instances[2]!.dispose).toHaveBeenCalledOnce()
      await controller.write(control, 'typing', 'user')
      controller.commit(await controller.prepare(changed))
      expect(original.dispose).toHaveBeenCalledOnce()
    } finally { observed.resolve(); await preparing.catch(() => {}); await controller.dispose() }
  })

  it('keeps the original Host transport when input is in flight at a same-Runtime cutover', async () => {
    const controller = await configuredController()
    const bound = { ...remoteHost, runtimeId: 'controlled-remote-owner' }
    const config: AppConfig = { ...localConfig, hosts: [...localConfig.hosts, bound] }
    const confirmed = deferred<void>(), inputReply = deferred<void>()
    const route = { assertCurrent: vi.fn(), activate: vi.fn(), dispose: vi.fn(async () => {}) }
    const prepareRoute = vi.fn(async () => { await confirmed.promise; return route })
    const writeTerminalBytes = vi.fn(async () => { await inputReply.promise; return {
      appliedByteRange: { startByte: 0, endByte: 6 }, acceptedThroughByte: 6
    } })
    runtimeFixture.FakeClient.initializeNext = client => {
      Object.assign(client, { prepareRoute, setRemoteCommand: vi.fn(), writeTerminalBytes })
    }
    controller.commit(await controller.prepare(config))
    const original = runtimeFixture.FakeClient.instances[1]!
    const control: SessionControl = { kind: 'terminal', hostId: 'remote', runId: 'healthy-run', run: { runId: 'healthy-run' } }
    const next = { ...config, hosts: [config.hosts[0]!, { ...bound, hostname: 'replacement.example.test' }] }
    const preparing = controller.prepare(next)
    void preparing.catch(() => {})
    let input: Promise<void> | undefined
    try {
      await vi.waitFor(() => expect(prepareRoute).toHaveBeenCalledOnce())
      input = controller.write(control, 'typing', 'user')
      await vi.waitFor(() => expect(writeTerminalBytes).toHaveBeenCalledExactlyOnceWith(control.run, 'typing', undefined))
      confirmed.resolve()
      await expect(preparing).rejects.toMatchObject({ code: 'SETTING_RESOURCE_IN_USE' })
      expect(route.activate).not.toHaveBeenCalled()
      expect(route.dispose).toHaveBeenCalledOnce()
      expect(original.dispose).not.toHaveBeenCalled()
      inputReply.resolve()
      await input

      const retry = { assertCurrent: vi.fn(), activate: vi.fn(), dispose: vi.fn(async () => {}) }
      prepareRoute.mockResolvedValueOnce(retry)
      const ready = await controller.prepare(next)
      controller.validatePreparation(ready)
      controller.commit(ready)
      expect(retry.activate).toHaveBeenCalledOnce()
      expect(original.dispose).not.toHaveBeenCalled()
    } finally {
      confirmed.resolve(); inputReply.resolve()
      await input?.catch(() => {})
      const abandoned = await preparing.catch(() => undefined)
      if (abandoned) await controller.discard(abandoned)
      await controller.dispose()
    }
  })

  it('preserves the original Agent attachment when Host configuration is still persisting and Stop was never dispatched', async () => {
    const controller = await configuredController()
    const bound = { ...remoteHost, runtimeId: 'controlled-remote-owner' }
    const config: AppConfig = { ...localConfig, hosts: [...localConfig.hosts, bound] }
    const route = { assertCurrent: vi.fn(), activate: vi.fn(), dispose: vi.fn(async () => {}) }
    runtimeFixture.FakeClient.initializeNext = client => {
      Object.assign(client, { prepareRoute: vi.fn(async () => route), setRemoteCommand: vi.fn() })
    }
    controller.commit(await controller.prepare(config))
    const original = runtimeFixture.FakeClient.instances[1]!
    const { control, rendererId, attachmentId, dispose } = await attachRunningAgentForStop(controller, original, config, bound.id)
    const persisting = deferred<void>(), release = deferred<void>()
    const next = { ...config, hosts: [config.hosts[0]!, { ...bound, hostname: 'replacement.example.test' }] }
    const saving = saveRuntimeConfig({ runtime: controller, next, configWriter: { save: async () => {
      persisting.resolve(); await release.promise; throw new Error('Original configuration was not saved')
    } } })
    void saving.catch(() => {})
    try {
      await Promise.race([persisting.promise, saving])
      await expect(controller.stopSession(control, 'kept-stop')).rejects.toThrow('Runtime host is being reconfigured: remote')
      expect(original.stopAgent).not.toHaveBeenCalled()
      release.resolve()
      await expect(saving).rejects.toThrow('Original configuration was not saved')
      expect(route.activate).not.toHaveBeenCalled()
      expect(route.dispose).toHaveBeenCalledOnce()
      expect(original.dispose).not.toHaveBeenCalled()
      await expect(controller.resizeSessionAttachment(rendererId, attachmentId, 121, 41)).resolves.toEqual({ cols: 80, rows: 24 })
      expect(original.resizeAgent).toHaveBeenCalledExactlyOnceWith(control.agentSessionId, control.run, 121, 41)
      expect(controller.resourceOwnerCounts()).toEqual({ sessionAttachmentOwners: 1, sessionAttachmentLeases: 1 })
    } finally { release.resolve(); await saving.catch(() => {}); await dispose() }
  })

  it('preserves the original Agent attachment when Stop cannot obtain the original Core connection', async () => {
    const controller = await configuredController(), client = runtimeFixture.FakeClient.instances[0]!
    const { control, rendererId, attachmentId, dispose } = await attachRunningAgentForStop(controller, client, localConfig)
    try {
      client.connectRuntime.mockRejectedValueOnce(new Error('Original connection unavailable'))
      await expect(controller.stopSession(control, 'unadmitted-stop')).rejects.toThrow('Original connection unavailable')
      expect(client.stopAgent).not.toHaveBeenCalled()
      await expect(controller.resizeSessionAttachment(rendererId, attachmentId, 121, 41)).resolves.toEqual({ cols: 80, rows: 24 })
      expect(client.resizeAgent).toHaveBeenCalledExactlyOnceWith(control.agentSessionId, control.run, 121, 41)
    } finally { await dispose() }
  })

  it('checks Desktop template changes against their local Sessions without consulting an unrelated SSH Host', async () => {
    const controller = await configuredController()
    const executor = { providerId: 'codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide: true } as const
    const config = { ...localConfig, hosts: [...localConfig.hosts, remoteHost], executors: { legacy: { ...executor, args: [] } } }
    controller.commit(await controller.prepare(config))
    const [local, remote] = runtimeFixture.FakeClient.instances
    remote!.sessionHistorySources.mockRejectedValue(new Error('Unrelated SSH Host offline'))
    const next = { ...config, executors: {} }
    try {
      const release = await controller.reserveExecutorConfigEdit(config, next).catch(() => undefined)
      expect(typeof release).toBe('function'); release!()
      const history = { ...local!.agentSession(), executorId: 'legacy' }
      local!.sessionHistorySources.mockResolvedValue([{ agentSessionId: history.agentSessionId, hostId: 'local', state: 'active', history }])
      await expect(controller.reserveExecutorConfigEdit(config, next)).rejects.toMatchObject({ code: 'SETTING_RESOURCE_IN_USE' })
      expect(remote!.sessionHistorySources).not.toHaveBeenCalled()
    } finally { await controller.dispose() }
  })

  it('keeps the original Agent attachment when Core fails before stopping the Run', async () => {
    const controller = await configuredController(), client = runtimeFixture.FakeClient.instances[0]!
    const { control, rendererId, attachmentId, dispose } = await attachRunningAgentForStop(controller, client, localConfig)
    try {
      client.stopAgent.mockRejectedValueOnce(new Error('Run observation unavailable'))
      await expect(controller.stopSession(control)).rejects.toThrow('Run observation unavailable')
      await expect(controller.resizeSessionAttachment(rendererId, attachmentId, 121, 41)).resolves.toEqual({ cols: 80, rows: 24 })
    } finally { await dispose() }
  })

  it('revokes the original Agent attachment after Stop confirmation without waiting for resize or a previous Stop', async () => {
    const controller = await configuredController(), client = runtimeFixture.FakeClient.instances[0]!
    const { control, rendererId, attachmentId, dispose } = await attachRunningAgentForStop(controller, client, localConfig)
    const resizeEntered = deferred<void>(), resizeReply = deferred<void>(), firstReply = deferred<void>()
    const operationId = 'original-agent-stop'
    const inspection: import('@agentmux/core').AgentMuxAgentStopInspection = {
      agentSessionId: control.agentSessionId, expectedRun: control.run, operationIdMatched: true,
      phase: 'stopping', canRetry: true, lifecycleOperationId: 'original-stop-lifecycle', observedAt: _reshape_fixtureEpoch(0, 0, 3)
    }
    const inspectAgentStop = vi.fn(async () => inspection)
    Object.assign(client, { inspectAgentStop })
    client.resizeAgent.mockImplementationOnce(async () => {
      resizeEntered.resolve(); await resizeReply.promise
      return { runId: control.run.runId, cols: 120, rows: 40 }
    })
    client.stopAgent.mockImplementationOnce(async () => { await firstReply.promise })
    const resize = controller.resizeSessionAttachment(rendererId, attachmentId, 120, 40)
    let firstStop: ReturnType<RuntimeController['stopSession']> | undefined
    let secondStop: ReturnType<RuntimeController['stopSession']> | undefined
    try {
      await resizeEntered.promise
      firstStop = controller.stopSession(control, operationId)
      void firstStop.catch(() => {})
      await vi.waitFor(() => expect(client.stopAgent).toHaveBeenCalledOnce())
      expect(controller.resourceOwnerCounts()).toEqual({ sessionAttachmentOwners: 1, sessionAttachmentLeases: 1 })
      secondStop = controller.stopSession(control, operationId)
      void secondStop.catch(() => {})
      await vi.waitFor(() => expect(client.stopAgent).toHaveBeenCalledTimes(2))
      expect(client.stopAgent).toHaveBeenNthCalledWith(1, control.agentSessionId, control.run, { operationId })
      expect(client.stopAgent).toHaveBeenNthCalledWith(2, control.agentSessionId, control.run, { operationId })
      await expect(controller.inspectSessionStop(control, operationId)).resolves.toBe(inspection)
      expect(inspectAgentStop).toHaveBeenCalledExactlyOnceWith({ agentSessionId: control.agentSessionId, expectedRun: control.run, operationId })
      resizeReply.resolve(); firstReply.resolve()
      await Promise.all([firstStop, secondStop, resize])
      await expect(controller.resizeSessionAttachment(rendererId, attachmentId, 121, 41)).resolves.toBeNull()
      expect(client.resizeAgent).toHaveBeenCalledOnce()
    } finally {
      resizeReply.resolve(); firstReply.resolve()
      await Promise.allSettled([firstStop, secondStop, resize])
      await dispose()
    }
  })

  it('does not reserve or replace a live owner when only its Tailcat listener changes', async () => {
    const controller = await configuredController(), client = runtimeFixture.FakeClient.instances[0]!
    client.agentSessions.mockReturnValue([{ ...agentStatusFixture().session, run: { runId: 'healthy-agent' } }])
    const control: SessionControl = { kind: 'agent', hostId: 'local', agentSessionId: 'agent-1', run: { runId: 'healthy-agent' } }
    try {
      for (const enabled of [true, false]) {
        const next: AppConfig = { ...localConfig, hosts: [{ ...localConfig.hosts[0]!, kind: 'local', id: 'local',
          tailcat: { enabled, keyFile: 'saved-server', allowedClients: ['nodekey:fixture'] } }] }
        const preparation = await controller.prepare(next)
        expect(preparation.hosts).toEqual([])
        expect(preparation.reservedHostIds).toEqual([])
        expect(runtimeFixture.FakeClient.instances).toHaveLength(1)
        await controller.write(control, enabled ? 'While enabling' : 'While disabling', 'user')
        controller.commit(preparation)
        expect(client.dispose).not.toHaveBeenCalled()
        expect(client.stopAgent).not.toHaveBeenCalled(); expect(client.stopTerminal).not.toHaveBeenCalled()
      }
      expect(client.writeAgent.mock.calls.map(([operation]) => operation)).toEqual([
        { agentSessionId: 'agent-1', expectedRun: { runId: 'healthy-agent' }, data: 'While enabling', source: 'user' },
        { agentSessionId: 'agent-1', expectedRun: { runId: 'healthy-agent' }, data: 'While disabling', source: 'user' }
      ])
    } finally { await controller.dispose() }
  })

  it('releases the quit reservation when owner cleanup fails so a healthy host is not fenced forever', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances.at(-1)!
    client.dispose.mockRejectedValueOnce(new Error('old app did not exit'))

    await expect(controller.dispose()).rejects.toThrow('Failed to dispose prepared Runtime hosts.')

    // The cleanup failure is a Desktop workflow fact. It must not leave the host reservation
    // latched, otherwise every subsequent operation reports the same reconfiguration error and
    // the healthy Runtime can never be retried or recovered.
    const retry = await controller.prepare({
      ...localConfig,
      hosts: [{ ...localConfig.hosts[0]!, label: 'Retry after failed quit' }]
    })
    expect(retry.hosts).toEqual([])
    await controller.discard(retry)
    expect(client.dispose).toHaveBeenCalledOnce()
  })

  it('disposes the GUI consumer before pending create, attachment and terminal input receipts', async () => {
    const controller = await configuredController(), client = runtimeFixture.FakeClient.instances[0]!
    const renderer = webContentsFixture(), detach = controller.attach(renderer)
    const control: SessionControl = { kind: 'terminal', hostId: 'local', runId: 'original-run', run: { runId: 'original-run' } }
    const release = deferred<void>()
    client.createTerminal.mockImplementationOnce(async () => { await release.promise; throw new AgentMuxError('Original creation reply unknown.', 'CONTROL_CANCELLED') })
    client.attachTerminal.mockImplementationOnce(async () => { await release.promise; throw new AgentMuxError('Original attachment cancelled.', 'CONTROL_CANCELLED') })
    client.listRuns.mockResolvedValue([{ runId: 'original-run', acceptedInputBytes: 0 }])
    client.writeTerminal.mockImplementationOnce(async () => { await release.promise; throw new AgentMuxError('Original input reply unknown.', 'CONTROL_CANCELLED') })
    const pending = [controller.launchTerminal({ hostId: 'local', workspacePath: _hygiene_fixturePath('repo'), createOperationId: 'original-create' }, localConfig),
      controller.attachSession(renderer.id, control, 0, localConfig), controller.write(control, 'original bytes', 'user')]
      .map(value => value.catch(error => error))
    try {
      await vi.waitFor(() => {
        expect(client.createTerminal).toHaveBeenCalledOnce(); expect(client.attachTerminal).toHaveBeenCalledOnce(); expect(client.writeTerminal).toHaveBeenCalledOnce()
      })
      const disposing = controller.dispose()
      await vi.waitFor(() => expect(client.dispose).toHaveBeenCalledOnce())
      await disposing
      expect(controller.rpcClients()).toEqual([])
      expect(client.stopTerminal).not.toHaveBeenCalled(); expect(client.stopAgent).not.toHaveBeenCalled()
    } finally { release.resolve(); await Promise.all(pending); detach() }
  })

  it('refuses to retire a Host until its original lifecycle request settles', async () => {
    const controller = await configuredController(), client = runtimeFixture.FakeClient.instances[0]!, release = deferred<void>()
    client.createTerminal.mockImplementationOnce(async () => { await release.promise; throw new Error('Original creation failure') })
    const pending = controller.launchTerminal({ hostId: 'local', workspacePath: _hygiene_fixturePath('repo'), createOperationId: 'original-create' }, localConfig).catch(error => error)
    const next = { ...localConfig, hosts: [remoteHost] }
    let attempt: ReturnType<RuntimeController['prepare']> | undefined
    try {
      await vi.waitFor(() => expect(client.createTerminal).toHaveBeenCalledOnce())
      attempt = controller.prepare(next)
      const result = vi.fn()
      void attempt.then(() => result('unexpected preparation'), result)
      await vi.waitFor(() => expect(result).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'SETTING_RESOURCE_IN_USE' })))
      expect(runtimeFixture.FakeClient.instances).toHaveLength(1)
      expect(client.dispose).not.toHaveBeenCalled()
      release.resolve()
      expect(await pending).toMatchObject({ message: 'Original creation failure' })
      await controller.discard(await controller.prepare(next))
      expect(client.dispose).not.toHaveBeenCalled()
    } finally {
      release.resolve()
      await pending
      const unexpected = await attempt?.catch(() => undefined)
      if (unexpected) await controller.discard(unexpected)
      await controller.dispose()
    }
  })

  it.each(['progress', 'check-in', 'automatic delivery'] as const)('cancels an active %s read without waiting for the original status receipt', async kind => {
    const controller = await configuredController(), client = runtimeFixture.FakeClient.instances[0]!, status = deferred<ReturnType<typeof agentStatusFixture>>()
    client.statusAgent.mockImplementationOnce(async () => await status.promise)
    const cancellation = new AbortController(), input = vi.fn(async () => false)
    controller.setContinuousProgressInputObserver(input)
    const target = { hostId: 'local', agentSessionId: 'agent-1', providerId: 'codex', workspacePath: _hygiene_fixturePath('repo') }
    let settled = false
    const pending = (kind === 'progress' ? controller.observeContinuousProgress(target, 'original-tick', 1, cancellation.signal)
      : kind === 'check-in' ? controller.observeCheckIn(target, 1, cancellation.signal, localConfig)
      : controller.submitPrompt({ kind: 'agent', hostId: target.hostId, agentSessionId: target.agentSessionId, run: { runId: 'run-1' } },
        'original automatic input', 'original-tick', { expectedRun: { runId: 'run-1' }, afterSubmissionId: null }, { isCurrent: () => true, signal: cancellation.signal }))
      .catch(error => error).finally(() => { settled = true })
    try {
      await vi.waitFor(() => expect(client.statusAgent).toHaveBeenCalledOnce())
      const reason = new Error('Original scheduler stopped.')
      cancellation.abort(reason)
      await vi.waitFor(() => expect(settled, 'stopping the scheduler releases a pending read before its owner receipt').toBe(true))
      expect(await pending).toBe(reason)
      status.resolve(agentStatusFixture()); await Promise.resolve(); await Promise.resolve()
      expect(input).not.toHaveBeenCalled()
      expect(client.submitAgentPrompt).not.toHaveBeenCalled()
      expect(client.stopTerminal).not.toHaveBeenCalled(); expect(client.stopAgent).not.toHaveBeenCalled()
    } finally { status.resolve(agentStatusFixture()); await pending; await controller.dispose() }
  })

  it('cancels automatic prompt admission while the configured Host connection is still pending', async () => {
    const controller = await configuredController(), client = runtimeFixture.FakeClient.instances[0]!, connecting = deferred<void>()
    client.connect.mockClear()
    client.connect.mockImplementationOnce(async () => { await connecting.promise })
    const cancellation = new AbortController(), reason = new Error('Original scheduler stopped before connection.')
    const control = { kind: 'agent' as const, hostId: 'local', agentSessionId: 'agent-1', run: { runId: 'run-1' } }
    let settled = false
    const pending = controller.submitPrompt(control, 'original automatic input', 'original-connect-tick',
      { expectedRun: control.run, afterSubmissionId: null }, { isCurrent: () => true, signal: cancellation.signal })
      .catch(error => error).finally(() => { settled = true })
    try {
      await vi.waitFor(() => expect(client.connect).toHaveBeenCalledOnce())
      cancellation.abort(reason)
      await vi.waitFor(() => expect(settled, 'abort must not await the configured connection receipt').toBe(true), { timeout: 1_000, interval: 10 })
      expect(await pending).toBe(reason)
      expect(client.statusAgent).not.toHaveBeenCalled(); expect(client.submitAgentPrompt).not.toHaveBeenCalled()
    } finally { connecting.resolve(); await pending; await controller.dispose() }
  })

  it('cancels automatic prompt admission while the original Agent status is still pending', async () => {
    const controller = await configuredController(), client = runtimeFixture.FakeClient.instances[0]!
    const status = deferred<ReturnType<typeof agentStatusFixture>>(), cancellation = new AbortController(), reason = new Error('Original scheduler stopped during status.')
    client.statusAgent.mockClear(); client.statusAgent.mockImplementationOnce(async () => await status.promise)
    client.submitAgentPrompt.mockClear()
    const control = { kind: 'agent' as const, hostId: 'local', agentSessionId: 'agent-1', run: { runId: 'run-1' } }
    let settled = false
    const pending = controller.submitPrompt(control, 'original automatic input', 'original-status-tick',
      { expectedRun: control.run, afterSubmissionId: null }, { isCurrent: () => true, signal: cancellation.signal })
      .catch(error => error).finally(() => { settled = true })
    try {
      await vi.waitFor(() => expect(client.statusAgent).toHaveBeenCalledOnce())
      cancellation.abort(reason)
      await vi.waitFor(() => expect(settled, 'abort must not await the post-connect status receipt').toBe(true))
      expect(await pending).toBe(reason); expect(client.submitAgentPrompt).not.toHaveBeenCalled()
    } finally { status.resolve(agentStatusFixture()); await pending; await controller.dispose() }
  })

  it('maps one Terminal shell command only at the Desktop creation boundary', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    client.runtimeProjection.mockResolvedValue({
      hostId: 'local',
      subjects: [{
        subjectId: 'terminal:local:terminal-run',
        kind: 'terminal',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        run: await client.createTerminal.mock.results[0]?.value ?? {
          runId: 'terminal-run', kind: 'terminal', providerId: null, executorId: null,
          agentSessionId: null, workspacePath: _hygiene_fixturePath("repo"), pid: 44, state: 'running', cols: 80,
          rows: 24, observedAt: _reshape_fixtureEpoch(0, 0, 1), latestOutputBytes: 0, acceptedInputBytes: 0
        }
      }]
    })

    await controller.launchTerminal({
      hostId: 'local',
      workspacePath: _hygiene_fixturePath("repo"),
      createOperationId: 'terminal-op',
      shellCommand: 'pnpm test:fast'
    }, localConfig)

    expect(client.createTerminal).toHaveBeenCalledWith({
      createOperationId: 'terminal-op',
      workspacePath: _hygiene_fixturePath("repo"),
      command: '/bin/sh',
      args: ['-lc', 'pnpm test:fast']
    })
  })

  it('passes the complete local Executor rotation to Core without choosing or flattening a profile', async () => {
    const controller = await configuredController(), client = runtimeFixture.FakeClient.instances[0]!
    const rotation = { strategy: 'least-active' as const, fallback: true,
      profiles: [{ id: 'one', label: 'One', args: [], env: { KEY: 'private' } }, { id: 'two', label: 'Two', disabled: true as const }] }
    const config: AppConfig = { ...localConfig, executors: { pool: { label: 'Pool', providerId: 'codex', command: 'wrapper',
      args: ['--base'], env: { BASE: 'original' }, injectAgentMuxGuide: false, terminalOnly: true, rotation } } }
    await expect(controller.launchAgent({ executorId: 'pool', hostId: 'local', workspacePath: _hygiene_fixturePath("repo") }, config))
      .rejects.toThrow('stopped after input capture')
    expect(client.createAgent).toHaveBeenCalledWith(expect.objectContaining({
      executorId: 'pool', commandOverride: 'wrapper', args: ['--base'], env: { BASE: 'original' }, terminalOnly: true, executorRotation: rotation
    }))
  })

  it.each([true, false])('passes the Executor guide setting and Provider identity to Core (%s)', async (injectAgentMuxGuide) => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const config: AppConfig = {
      ...localConfig,
      executors: {
        'codex-review': { label: 'Codex review', providerId: 'codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide }
      }
    }

    await expect(controller.launchAgent({
      executorId: 'codex-review',
      hostId: 'local',
      workspacePath: _hygiene_fixturePath("repo"),
      prompt: 'Open Claude on the right.',
      initialMessage: { callerAgentSessionId: 'launch-author', capability: 'launch-capability' }
    }, config)).rejects.toThrow('stopped after input capture')

    expect(client.createAgent).toHaveBeenCalledWith(expect.objectContaining({
      providerId: 'codex',
      executorId: 'codex-review',
      injectAgentMuxGuide,
      prompt: 'Open Claude on the right.',
      initialMessage: { callerAgentSessionId: 'launch-author', capability: 'launch-capability' }
    }))
  })

  it('discovers native conversations through the configured local Executor without launching or changing an Agent', async () => {
    const controller = await configuredController(), client = runtimeFixture.FakeClient.instances[0]!
    const source = { nativeHandle: { kind: 'provider' as const, providerId: 'codex', sessionId: 'native-saved', transcriptPath: _tail_fixturePath("private/native.jsonl") },
      workspacePath: _tail_fixturePath("repo"), revision: 'a'.repeat(64) }
    const result = { providerId: 'codex', capabilities: new AgentProviderRegistry().catalog().find(entry => entry.id === 'codex')!.capabilities,
      availability: 'available' as const, sessions: [{ source, updatedAt: _reshape_fixtureEpoch(0, 0, 8) }], issues: [{ code: 'SOURCE_UNREADABLE', message: 'Another record could not be read.' }] }
    const list = vi.fn(async () => result)
    Object.assign(client, { listNativeAgentSessions: list })
    const config: AppConfig = { ...localConfig, executors: { saved: { label: 'Configured', providerId: 'codex', command: 'wrapper', args: [], env: { CODEX_HOME: _tail_fixturePath("private/profile") }, injectAgentMuxGuide: true } } }
    await expect(controller.nativeAgentSessions({ hostId: 'local', executorId: 'saved', workspacePath: _tail_fixturePath("repo") }, config))
      .resolves.toEqual({ hostId: 'local', executorId: 'saved', ...result })
    expect(list).toHaveBeenCalledWith({ providerId: 'codex', workspacePath: _tail_fixturePath("repo"), env: { CODEX_HOME: _tail_fixturePath("private/profile") } })
    await expect(controller.nativeAgentSessions({ hostId: 'local', executorId: 'missing' }, config)).rejects.toMatchObject({ code: 'EXECUTOR_UNKNOWN' })
    await expect(controller.nativeAgentSessions({ hostId: 'local', executorId: 'saved', env: {} } as never, config)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
    expect(client.createAgent).not.toHaveBeenCalled(); expect(client.stopAgent).not.toHaveBeenCalled()
    expect(client.stopTerminal).not.toHaveBeenCalled(); await controller.dispose()
  })

  it.each([false, true])('routes an SSH fork through the target Executor revision only (same local ID: %s)', async sameId => {
    const config: AppConfig = { ...localConfig, hosts: [remoteHost], executors: sameId ? {
      review: { providerId: 'codex', label: 'Local', command: 'local-wrapper', args: ['local-arg'],
        env: { PRIVATE: 'base' }, injectAgentMuxGuide: false, rotation: { strategy: 'round-robin', fallback: true,
          profiles: [{ id: 'local', label: 'Local', command: 'private-wrapper' },
            { id: 'paused', label: 'Paused', disabled: true, env: { PRIVATE: 'paused' } }] } }
    } : {} }
    const controller = new RuntimeController(store, localRuntimeConnector)
    controller.commit(await controller.prepare(config))
    try {
      const client = runtimeFixture.FakeClient.instances[0]!
      const forkSource = { agentSessionId: 'parent', expectedRun: { runId: 'parent-run' },
        expectedNativeHandle: { kind: 'provider' as const, providerId: 'codex', sessionId: 'native-parent' } }
      const request = { agentSessionId: 'child', createOperationId: 'fork-operation', executorId: 'review',
        workspacePath: _tail_fixturePath('remote/repo'), forkSource, launchOptions: { interaction: 'terminal' }, prompt: 'Side question' }
      const entry = { executorId: request.executorId, providerId: 'codex', configRevision: 'a'.repeat(64) }
      const listHostExecutors = vi.fn(async () => ({ runtimeId: 'controlled-remote-owner', executors: [entry] }))
      const createHostAgentWithDelivery = vi.fn(async () => {
        const creation = { createOperationId: request.createOperationId, initialPrompt: 'confirmed' as const }
        return { session: { ...agentStatusFixture().session, agentSessionId: request.agentSessionId,
          workspacePath: request.workspacePath, forkedFrom: forkSource, creation }, creation }
      })
      Object.assign(client, { listHostExecutors, createHostAgentWithDelivery })
      const input = { ...request, hostId: remoteHost.id }
      const result = await controller.launchAgent(input, config)
      expect(result.created).toMatchObject({ hostId: remoteHost.id, agentSessionId: request.agentSessionId, forkedFrom: forkSource })
      expect(listHostExecutors).toHaveBeenCalledExactlyOnceWith({ executorId: request.executorId })
      const original = { ...request, executorRevision: entry.configRevision }
      expect(createHostAgentWithDelivery).toHaveBeenCalledExactlyOnceWith(original)
      listHostExecutors.mockResolvedValue({ runtimeId: 'controlled-remote-owner', executors: [{ ...entry, configRevision: 'b'.repeat(64) }] })
      await controller.launchAgent({ ...input, executorRevision: original.executorRevision }, config)
      expect(createHostAgentWithDelivery).toHaveBeenNthCalledWith(2, original)
      listHostExecutors.mockResolvedValue({ runtimeId: 'controlled-remote-owner', executors: [] })
      await expect(controller.launchAgent({ ...input, createOperationId: 'another-fork', agentSessionId: 'another-child' }, config))
        .rejects.toMatchObject({ code: 'EXECUTOR_UNKNOWN' })
      expect(createHostAgentWithDelivery).toHaveBeenCalledTimes(2)
      expect(client.createAgentWithDelivery).not.toHaveBeenCalled()
      expect(client.stopAgent).not.toHaveBeenCalled()
    } finally { await controller.dispose() }
  })

  it('keeps a local fork on its local Executor template', async () => {
    const controller = await configuredController()
    try {
      const client = runtimeFixture.FakeClient.instances[0]!
      const config: AppConfig = { ...localConfig, executors: { review: { label: 'Review', providerId: 'codex',
        command: 'local-wrapper', args: ['--local'], env: { PRIVATE: 'local' }, injectAgentMuxGuide: false } } }
      const forkSource = { agentSessionId: 'parent', expectedRun: { runId: 'parent-run' },
        expectedNativeHandle: { kind: 'provider' as const, providerId: 'codex', sessionId: 'native-parent' } }
      await expect(controller.launchAgent({ hostId: 'local', executorId: 'review', workspacePath: _tail_fixturePath('repo'), forkSource }, config))
        .rejects.toThrow('stopped after input capture')
      expect(client.createAgentWithDelivery).toHaveBeenCalledExactlyOnceWith({ providerId: 'codex', executorId: 'review',
        workspacePath: _tail_fixturePath('repo'), commandOverride: 'local-wrapper', args: ['--local'],
        env: { PRIVATE: 'local' }, injectAgentMuxGuide: false, forkSource })
    } finally { await controller.dispose() }
  })

  it('discovers native conversations using the exact remote Host Executor owner', async () => {
    const config: AppConfig = { ...localConfig, hosts: [remoteHost] }
    const controller = new RuntimeController(store, localRuntimeConnector)
    controller.commit(await controller.prepare(config))
    const client = runtimeFixture.FakeClient.instances[0]!
    const result = { providerId: 'generic', capabilities: { terminal: true, timeline: 'unavailable', permission: 'none', providerResume: false, replyCorrelation: 'none' },
      availability: 'unsupported', sessions: [], issues: [] }
    const remote = vi.fn(async () => result), local = vi.fn()
    Object.assign(client, { listHostNativeAgentSessions: remote, listNativeAgentSessions: local })
    await expect(controller.nativeAgentSessions({ hostId: 'remote', executorId: 'host-owned' }, config))
      .resolves.toEqual({ hostId: 'remote', executorId: 'host-owned', ...result })
    expect(remote).toHaveBeenCalledWith({ executorId: 'host-owned' }); expect(local).not.toHaveBeenCalled()
    expect(client.createAgent).not.toHaveBeenCalled(); expect(client.stopAgent).not.toHaveBeenCalled(); await controller.dispose()
  })

  it('passes one exact native source through creation without inventing a request and refuses relocation before dispatch', async () => {
    const controller = await configuredController(), client = runtimeFixture.FakeClient.instances[0]!
    const source = { nativeHandle: { kind: 'provider' as const, providerId: 'codex', sessionId: 'native-saved', transcriptPath: _tail_fixturePath("private/native.jsonl") }, workspacePath: _tail_fixturePath("repo"), revision: 'a'.repeat(64) }
    const config: AppConfig = { ...localConfig, executors: { saved: { label: 'Configured', providerId: 'codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide: true } } }
    const input = { executorId: 'saved', hostId: 'local', workspacePath: _tail_fixturePath("repo"), nativeResumeSource: source, createOperationId: 'original-resume' }
    await expect(controller.launchAgent(input, config)).rejects.toThrow('stopped after input capture')
    expect(client.createAgent).toHaveBeenCalledWith(expect.objectContaining({ nativeResumeSource: source, createOperationId: 'original-resume', workspacePath: _tail_fixturePath("repo"), providerId: 'codex' }))
    expect(client.createAgent.mock.calls[0]![0]).not.toHaveProperty('prompt')
    await expect(controller.launchAgent({ ...input, workspacePath: _tail_fixturePath("elsewhere") }, config)).rejects.toMatchObject({ code: 'INVALID_AGENT_NATIVE_RESUME_SOURCE' })
    await expect(controller.launchAgent({ ...input, nativeResumeSource: { ...source, nativeHandle: { ...source.nativeHandle, providerId: 'claude' } } }, config)).rejects.toMatchObject({ code: 'INVALID_AGENT_NATIVE_RESUME_SOURCE' })
    expect(client.createAgent).toHaveBeenCalledOnce(); expect(client.stopAgent).not.toHaveBeenCalled(); await controller.dispose()
  })

  it.each([true, false])('new launch consumes the saved human profile only when shared (%s)', async shareWithAgents => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const prompt = '  Keep this exact request.\n'
    const profile = { displayName: 'Alex', about: 'Be direct and preserve my work.', avatar: 'visual-only', shareWithAgents }
    const config: AppConfig = { ...localConfig, profile, executors: { codex: { label: 'Profile test', providerId: 'codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide: false } } }
    await expect(controller.launchAgent({ executorId: 'codex', hostId: 'local', workspacePath: _hygiene_fixturePath("repo"),
      prompt, agentMuxNote: 'Existing launch note.' }, config)).rejects.toThrow('stopped after input capture')
    const input = client.createAgent.mock.calls[0]![0] as { agentMuxNote: string; prompt: string; workspacePath: string }
    expect(input.prompt).toBe(prompt)
    expect(input.workspacePath).toBe(_hygiene_fixturePath("repo"))
    expect(input.agentMuxNote).toContain('Existing launch note.')
    expect(input.agentMuxNote.includes('Preferred name: Alex')).toBe(shareWithAgents)
    expect(input.agentMuxNote.includes(profile.about)).toBe(shareWithAgents)
    expect(input.agentMuxNote).not.toContain('visual-only')
    const wire = composeAgentLaunchPrompt(input.prompt, false, input.agentMuxNote)
    expect(wire.text).toContain(prompt)
    expect(wire.systemContext?.includes('Preferred name: Alex') ?? false).toBe(shareWithAgents)
  })

  it('launches a Scratch Agent inside its filesystem Topic with wiki context', async () => {
    const parent = await realpath(await mkdtemp(join(tmpdir(), 'agentmux-runtime-topic-')))
    const root = join(parent, 'scratch'); await mkdir(root)
    try {
      const controller = await configuredController()
      const client = runtimeFixture.FakeClient.instances[0]!
      const config: AppConfig = {
        ...localConfig,
        executors: {
          codex: {
            label: 'Codex',
            providerId: 'codex',
            command: 'codex',
            args: [],
            env: { EXECUTOR_SETTING: 'kept' },
            injectAgentMuxGuide: true
          }
        },
        workspaces: [{
          id: SCRATCH_WORKSPACE_ID,
          name: 'Scratch',
          hostId: 'local',
          path: root,
          kind: 'folder'
        }]
      }

      await expect(controller.launchAgent({
        executorId: 'codex', hostId: 'local', workspacePath: root, scratchTopicId: 'view:shared-work',
        agentSessionId: 'unplaced', expectedTopicPath: join(parent, 'other')
      }, config)).rejects.toThrow(/Topic directory changed/)
      expect(client.createAgent).not.toHaveBeenCalled()

      await expect(controller.launchAgent({
        executorId: 'codex',
        hostId: 'local',
        workspacePath: root,
        scratchTopicId: 'view:shared-work',
        expectedTopicPath: join(parent, 'topics', 'topic--view--shared-work'),
        agentSessionId: 'agent-one',
        prompt: 'Ship the result'
      }, config)).rejects.toThrow('stopped after input capture')

      expect(client.createAgent).toHaveBeenCalledWith(expect.objectContaining({
        workspacePath: join(await realpath(parent), 'topics', 'topic--view--shared-work'),
        env: expect.objectContaining({ EXECUTOR_SETTING: 'kept' }),
        // Topic 说明是 AgentMux 自己的话：作为 agentMuxNote 分开传给 Core 的信封出口署名，
        // 不再被拼进用户段。用户的真实请求原样留在 prompt。
        agentMuxNote: expect.stringContaining('Inspect .agents/'),
        prompt: 'Ship the result'
      }))
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  })

  it('forwards the original main Mote notes through the public Core composer while keeping the visible exploration request raw', async () => {
    const parent = await realpath(await mkdtemp(join(tmpdir(), 'agentmux-main-mote-notes-')))
    const root = join(parent, 'scratch'); await mkdir(root)
    try {
      const workspace = { id: SCRATCH_WORKSPACE_ID, name: 'Topics', hostId: 'local', path: root, kind: 'folder' as const }
      const topics = new ScratchTopics(), snapshot = await topics.ensureMote(workspace, PMO_TEAMS_TOPIC_ID)
      const directory = snapshot.physicalDirectoryPath!, soul = '# User-owned main Mote personality\nKeep this original identity.\n', wiki = '# User-owned guide\nPreserve these original notes.\n'
      await writeFile(join(directory, 'SOUL.md'), soul); await writeFile(join(directory, SCRATCH_TOPIC_WIKI_PATH), wiki)
      const controller = await configuredController(), client = runtimeFixture.FakeClient.instances[0]!
      const config: AppConfig = { ...localConfig, workspaces: [workspace], executors: {
        wrong: { label: 'First other bot', providerId: 'codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide: true },
        'codex-2': { label: 'Original main bot', providerId: 'claude', command: _hygiene_fixturePath("original/claude"), args: ['--original'], env: {}, injectAgentMuxGuide: false }
      } }
      const user = '我还不知道能做什么，可以了解我并给我建议吗？'
      await expect(controller.launchAgent({ executorId: 'codex-2', hostId: 'local', workspacePath: root, scratchTopicId: PMO_TEAMS_TOPIC_ID,
        agentSessionId: 'new-primary-discussion', prompt: user }, config)).rejects.toThrow('stopped after input capture')
      expect(client.createAgent).toHaveBeenCalledTimes(1)
      const input = client.createAgent.mock.calls[0]![0] as unknown as { agentMuxNote: string; prompt: string; providerId: string; executorId: string; injectAgentMuxGuide: boolean; workspacePath: string }
      expect(input).toMatchObject({ providerId: 'claude', executorId: 'codex-2', prompt: user, injectAgentMuxGuide: false })
      expect(input.agentMuxNote).toContain(MOTE_COORDINATION_ROLE); expect(input.agentMuxNote).toContain(soul.trim())
      const wire = composeAgentLaunchPrompt(input.prompt, input.injectAgentMuxGuide, input.agentMuxNote)
      expect(wire.text).toContain(`<amux from="amux">\n${input.agentMuxNote}`)
      expect(wire.text).toMatch(new RegExp(`</amux>\\n\\n${user}$`))
      expect(wire.systemContext).toContain(MOTE_COORDINATION_ROLE); expect(wire.systemContext).not.toContain(user)
      expect(await readFile(join(directory, 'SOUL.md'), 'utf8')).toBe(soul); expect(await readFile(join(directory, SCRATCH_TOPIC_WIKI_PATH), 'utf8')).toBe(wiki)
      expect(await readdir(dirname(directory))).toEqual([snapshot.directoryPath])
      expect(await readdir(root)).toEqual([])
      await recordGoalCoordinationEvidence('initial-main-mote', { executorId: input.executorId, providerId: input.providerId, workspacePath: input.workspacePath,
        prompt: input.prompt, agentMuxNote: input.agentMuxNote, finalWire: wire.text, systemContext: wire.systemContext,
        boundary: 'actual Main createAgent input, then actual public Core composeAgentLaunchPrompt; no process execution asserted' })
    } finally { await rm(parent, { recursive: true, force: true }) }
  })

  it('launches two Executors through one Provider with their own commands and arguments', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const config: AppConfig = {
      ...localConfig,
      executors: {
        review: {
          label: 'Review Codex',
          providerId: 'codex',
          command: _hygiene_fixturePath("opt/codex-review"),
          args: ['--model', 'review'],
          env: { CODEX_PROFILE: 'review' },
          injectAgentMuxGuide: true
        },
        ship: {
          label: 'Ship Codex',
          providerId: 'codex',
          command: _hygiene_fixturePath("opt/codex-ship"),
          args: ['--full-auto'],
          env: { CODEX_PROFILE: 'ship' },
          injectAgentMuxGuide: false
        }
      }
    }

    for (const executorId of ['review', 'ship']) {
      await expect(controller.launchAgent({
        executorId,
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo")
      }, config)).rejects.toThrow('stopped after input capture')
    }

    expect(client.createAgent).toHaveBeenNthCalledWith(1, expect.objectContaining({
      executorId: 'review',
      providerId: 'codex',
      commandOverride: _hygiene_fixturePath("opt/codex-review"),
      args: ['--model', 'review'],
      env: { CODEX_PROFILE: 'review' }
    }))
    expect(client.createAgent).toHaveBeenNthCalledWith(2, expect.objectContaining({
      executorId: 'ship',
      providerId: 'codex',
      commandOverride: _hygiene_fixturePath("opt/codex-ship"),
      args: ['--full-auto'],
      env: { CODEX_PROFILE: 'ship' }
    }))
  })

  it('projects unverified daemon provenance without suppressing the Runtime snapshot', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    client.runtimeIdentity.mockReturnValue({ ...client.runtimeIdentity(), ownership: 'unverified' } as ReturnType<typeof client.runtimeIdentity>)
    const snapshot = await controller.snapshot(localConfig)
    expect(snapshot.runtimeOwnershipWarnings).toEqual(['local'])
    expect(snapshot.sessions).toEqual([])
    client.runtimeIdentity.mockReturnValue({ ...client.runtimeIdentity(), ownership: 'owned' } as ReturnType<typeof client.runtimeIdentity>)
    expect((await controller.snapshot(localConfig)).runtimeOwnershipWarnings).toBeUndefined()
  })

  it('returns a Session and its revision baseline from one Agent launch result', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const status = agentStatusFixture()
    client.createAgent.mockResolvedValue(status.session)
    client.runtimeProjection.mockResolvedValue({
      hostId: 'local',
      subjects: [{
        subjectId: 'agent:local:agent-1',
        kind: 'agent',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        providerId: status.session.providerId,
        executorId: status.session.executorId,
        agentSession: status.session,
        run: status.run
      }]
    })
    const timeline = {
      agentSessionId: status.session.agentSessionId,
      revision: 1,
      items: []
    }
    client.sessionTimeline.mockResolvedValue(timeline)
    const config: AppConfig = {
      ...localConfig,
      executors: {
        review: {
          label: 'Review Codex',
          providerId: 'codex',
          command: 'codex',
          args: [],
          env: {},
          injectAgentMuxGuide: true
        }
      }
    }

    await expect(controller.launchAgent({
      executorId: 'review',
      hostId: 'local',
      workspacePath: _hygiene_fixturePath("repo"),
      agentSessionId: 'agent-1'
    }, config)).resolves.toMatchObject({
      session: { id: 'agent-1', kind: 'agent' },
      timeline
    })
    expect(client.stopAgent).not.toHaveBeenCalled()
  })

  it('projects Core delivery degradation with the launch snapshot', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const status = agentStatusFixture()
    const delivery = {
      state: 'unverified' as const, mode: 'degraded' as const, reason: 'screen-evidence-replaced' as const,
      submissionId: 'prompt-1', run: { ...status.session.run }, observedAt: _reshape_fixtureEpoch(0, 0, 10)
    }
    Object.assign(status.session, { terminalPromptDelivery: delivery })
    client.createAgent.mockResolvedValue(status.session)
    client.runtimeProjection.mockResolvedValue({
      hostId: 'local',
      subjects: [{
        subjectId: 'agent:local:agent-1',
        kind: 'agent',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        providerId: status.session.providerId,
        executorId: status.session.executorId,
        agentSession: status.session,
        run: status.run
      }]
    })
    const timeline = {
      agentSessionId: status.session.agentSessionId,
      revision: 1,
      items: []
    }
    client.sessionTimeline.mockResolvedValue(timeline)
    const config: AppConfig = {
      ...localConfig,
      executors: {
        review: {
          label: 'Review Codex',
          providerId: 'codex',
          command: 'codex',
          args: [],
          env: {},
          injectAgentMuxGuide: true
        }
      }
    }

    await expect(controller.launchAgent({
      executorId: 'review',
      hostId: 'local',
      workspacePath: _hygiene_fixturePath("repo"),
      agentSessionId: 'agent-1'
    }, config)).resolves.toMatchObject({
      session: { id: 'agent-1', kind: 'agent', terminalPromptDelivery: delivery },
      timeline
    })
    expect(client.stopAgent).not.toHaveBeenCalled()
  })

  it('keeps a created Agent when its launch projection cannot produce the matching Timeline baseline', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const status = agentStatusFixture()
    client.createAgent.mockResolvedValue(status.session)
    client.runtimeProjection.mockResolvedValue({
      hostId: 'local',
      subjects: [{
        subjectId: 'agent:local:agent-1',
        kind: 'agent',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        providerId: status.session.providerId,
        executorId: status.session.executorId,
        agentSession: status.session,
        run: status.run
      }]
    })
    client.sessionTimeline.mockResolvedValue({ agentSessionId: 'another-session', revision: 0, items: [] })
    const config: AppConfig = {
      ...localConfig,
      executors: {
        review: {
          label: 'Review Codex',
          providerId: 'codex',
          command: 'codex',
          args: [],
          env: {},
          injectAgentMuxGuide: true
        }
      }
    }

    await expect(controller.launchAgent({
      executorId: 'review',
      hostId: 'local',
      workspacePath: _hygiene_fixturePath("repo"),
      agentSessionId: 'agent-1'
    }, config)).resolves.toMatchObject({
      created: { agentSessionId: 'agent-1', run: { runId: 'run-1' } },
      session: { id: 'agent-1' },
      projectionFailures: [{ step: 'timeline', message: 'Agent launch returned a Timeline for another Session: another-session' }]
    })
    expect(client.stopAgent).not.toHaveBeenCalled()
  })

  it.each([false, true])('delivers the exact Core recovery result without an event projection (changed Run: %s)', async changed => {
    const controller = await configuredController(), client = runtimeFixture.FakeClient.instances[0]!, original = agentStatusFixture()
    const run = { ...original.run, state: 'running' as const, pid: 42 }
    client.agentSession.mockImplementation(() => { throw new AgentMuxError('Original event observation is unconfirmed.', 'RUNTIME_UNAVAILABLE') })
    client.ensureAgentContinuity.mockResolvedValue({ kind: 'reattachable', session: original.session,
      previousRun: original.session.run, run, evidence: { kind: 'run-running', observedAt: run.observedAt } })
    const canonicalRun = changed ? { ...run, runId: 'new-canonical-run' } : run
    client.runtimeSubject.mockResolvedValue({ subjectId: 'agent:local:agent-1', kind: 'agent', hostId: 'local',
      providerId: original.session.providerId, executorId: original.session.executorId,
      workspacePath: original.session.workspacePath, agentSession: { ...original.session, run: { runId: canonicalRun.runId } }, run: canonicalRun })
    const result = controller.recoverSession({ kind: 'agent', hostId: 'local', agentSessionId: 'agent-1', run: original.session.run },
      localConfig, undefined, 'original-exact-recovery', { trigger: 'manual' })
    if (changed) await expect(result, 'a changed canonical Run cannot impersonate the original Core recovery result').rejects.toMatchObject({ code: 'STALE_AGENT_SESSION' })
    else await expect(result, 'an unconfirmed event projection cannot refuse the exact Core recovery result').resolves.toMatchObject({ kind: 'reattachable', session: { id: 'agent-1', control: { run: original.session.run } } })
    await controller.dispose()
  })

  it.each(['resumeSession', 'recoverSession'] as const)(
    'fails %s closed when an existing Executor was rebound to another Provider',
    async (operation) => {
      const controller = await configuredController()
      const client = runtimeFixture.FakeClient.instances[0]!
      client.statusAgent.mockResolvedValue(agentStatusFixture())
      const config: AppConfig = {
        ...localConfig,
        executors: {
          review: {
            label: 'Claude review',
            providerId: 'claude',
            command: 'claude',
            args: ['--resume'],
            env: {},
            injectAgentMuxGuide: true
          }
        }
      }
      const control = {
        kind: 'agent' as const,
        hostId: 'local',
        agentSessionId: 'agent-1',
        run: { runId: 'run-1' }
      }

      const result = operation === 'resumeSession'
        ? controller.resumeSession(control, 'continue', 'op-1', config)
        : controller.recoverSession(control, config)

      await expect(result).rejects.toThrow(
        'Agent Executor review is bound to Provider claude, but this Session uses Provider codex'
      )
      expect(client.resumeAgent).not.toHaveBeenCalled()
      expect(client.submitAgentPrompt).not.toHaveBeenCalled()
    }
  )

  it('submits prompt to running agent through single Core submitAgentPrompt invocation', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const running = agentStatusFixture()
    client.statusAgent.mockResolvedValue({
      ...running,
      run: { ...running.run, state: 'running' as const }
    })
    const control = {
      kind: 'agent' as const,
      hostId: 'local',
      agentSessionId: 'agent-1',
      run: { runId: 'run-1' }
    }

    await controller.submitPrompt(control, 'hello', 'message-op', { expectedRun: control.run, afterSubmissionId: null }, undefined)
    expect(client.submitAgentPrompt).toHaveBeenCalledTimes(1)
    expect(client.submitAgentPrompt).toHaveBeenCalledWith(expect.objectContaining({ afterSubmissionId: null,
      agentSessionId: 'agent-1',
      expectedRun: control.run,
      prompt: 'hello'
    }))
  })

  it('fences the actual Core admission if a healthy Run changes after Main precheck', async () => {
    const controller = await configuredController()
    const bridge = runtimeFixture.FakeClient.instances[0]!
    const privateStore = new ActualCoreMemoryStore()
    const original: AgentMuxStoredAgentSession = {
      kind: 'agent', agentSessionId: 'agent-1', providerId: 'codex', executorId: 'review',
      hostId: 'local', workspacePath: _hygiene_fixturePath("repo"), run: { runId: 'run-1' }, retiredRuns: [],
      hookBindingId: 'race-binding', hookToken: 'race-token',
      createdAt: _reshape_fixtureEpoch(0, 0, 1), updatedAt: _reshape_fixtureEpoch(0, 0, 1)
    }
    await privateStore.compareAndSwap(null, original)
    const core = new ActualCoreClient({ store: privateStore })
    const inner = core as unknown as {
      connected: boolean
      registry: AgentMuxAgentSessionRegistry
      screenEvidence: AgentScreenEvidenceStore
      kernel: {
        isConnected(): boolean
        identity(): { daemonInstanceId: string }
        status(runId: string): Promise<CtxmuxAdapterRun>
        input(runId: string, operation: { expectedByte: number; data: string }): Promise<{
          run: CtxmuxAdapterRun; appliedByteRange: { startByte: number; endByte: number }
        }>
      }
    }
    await inner.registry.load('local')
    inner.connected = true
    const cursors = new Map<string, number>()
    const run = (runId: string): CtxmuxAdapterRun => ({
      nativeService: null,
      runId, lifecycleOperationId: null, program: 'codex', args: [], workspacePath: _hygiene_fixturePath("repo"),
      pid: runId === 'run-1' ? 123 : 124, state: { type: 'running' }, cols: 80, rows: 24,
      latestOutputBytes: 0, firstAvailableByte: 0, acceptedInputBytes: cursors.get(runId) ?? 0
    })
    const writes: Array<{ runId: string; data: string }> = []
    inner.kernel.isConnected = () => true
    inner.kernel.identity = () => ({ daemonInstanceId: 'race-daemon' })
    inner.kernel.status = async (runId) => run(runId)
    inner.kernel.input = async (runId, operation) => {
      writes.push({ runId, data: operation.data })
      const endByte = operation.expectedByte + Buffer.byteLength(operation.data)
      cursors.set(runId, endByte)
      return { run: run(runId), appliedByteRange: { startByte: operation.expectedByte, endByte } }
    }
    vi.spyOn(inner.screenEvidence, 'wait').mockResolvedValue(1)
    bridge.statusAgent.mockImplementation(async () => {
      const checked = await core.statusAgent('agent-1')
      await inner.registry.put({ ...original, run: { runId: 'run-2' }, updatedAt: _reshape_fixtureEpoch(0, 0, 2) }, original.run)
      expect(checked.run).toMatchObject({ runId: 'run-1', state: 'running' })
      expect(core.agentSession('agent-1').run).toEqual({ runId: 'run-2' })
      return checked
    })
    bridge.submitAgentPrompt.mockImplementation(async (input) => await core.submitAgentPrompt(input))
    const control = { kind: 'agent' as const, hostId: 'local', agentSessionId: 'agent-1', run: original.run }
    try {
      await expect(controller.submitPrompt(control, 'bound text', 'bound-operation', { expectedRun: control.run, afterSubmissionId: null }))
        .rejects.toMatchObject({ code: 'STALE_AGENT_SESSION' })
      expect(bridge.submitAgentPrompt).toHaveBeenCalledWith({ agentSessionId: 'agent-1',
        expectedRun: original.run, afterSubmissionId: null, operationId: 'bound-operation', prompt: 'bound text' })
      expect(writes).toEqual([])
      expect(core.agentSession('agent-1').promptCompletionAdmission).toBeUndefined()
      expect((await privateStore.loadTimeline('agent-1')).items).toEqual([])
      expect(await core.statusAgent('agent-1')).toMatchObject({ run: { runId: 'run-2', state: 'running' } })
    } finally {
      await core.dispose()
      await controller.dispose()
    }
  })

  it('carries completion and cancellation through the Core boundary', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const running = agentStatusFixture()
    client.statusAgent.mockResolvedValue({ ...running, run: { ...running.run, state: 'running' as const } })
    const control = { kind: 'agent' as const, hostId: 'local', agentSessionId: 'agent-1', run: { runId: 'run-1' } }
    const signal = new AbortController().signal
    await controller.submitPrompt(control, 'next', 'original', { expectedRun: control.run, afterSubmissionId: null }, { completionId: '["run-1",1]', inputByte: 0, isCurrent: () => true, signal })
    expect(client.submitAgentPrompt).toHaveBeenCalledWith({ afterSubmissionId: null, agentSessionId: 'agent-1', operationId: 'original', prompt: 'next',
      expectedRun: control.run, expectedCompletionId: '["run-1",1]', expectedInputByte: 0, signal })
    await expect(controller.submitPrompt(control, 'next', 'stopped', { expectedRun: control.run, afterSubmissionId: null }, { completionId: '["run-1",1]', inputByte: 0, isCurrent: () => false, signal }))
      .rejects.toMatchObject({ code: 'AGENT_COMPLETION_CHANGED' })
    expect(client.submitAgentPrompt).toHaveBeenCalledTimes(1)
  })

  it('passes explicit uncertainty only for this manual message, never for automation', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const running = agentStatusFixture()
    client.statusAgent.mockResolvedValue({ ...running, run: { ...running.run, state: 'running' as const } })
    const control = { kind: 'agent' as const, hostId: 'local', agentSessionId: 'agent-1', run: { runId: 'run-1' } }
    await controller.submitPrompt(control, 'first', 'original', { expectedRun: control.run, afterSubmissionId: null }, undefined, { allowUncertainTurn: true })
    expect(client.submitAgentPrompt).toHaveBeenLastCalledWith({ afterSubmissionId: null, agentSessionId: 'agent-1', operationId: 'original',
      expectedRun: control.run, prompt: 'first', allowUncertainTurn: true })
    await controller.submitPrompt(control, 'second', 'other', { expectedRun: control.run, afterSubmissionId: null })
    expect(client.submitAgentPrompt).toHaveBeenLastCalledWith({ afterSubmissionId: null, agentSessionId: 'agent-1', expectedRun: control.run,
      operationId: 'other', prompt: 'second' })
    await controller.submitPrompt(control, 'auto', 'automatic', { expectedRun: control.run, afterSubmissionId: null }, {
      completionId: '["run-1",1]', isCurrent: () => true, signal: new AbortController().signal
    }, { allowUncertainTurn: true })
    expect(client.submitAgentPrompt.mock.calls.at(-1)?.[0]).not.toHaveProperty('allowUncertainTurn')
    await controller.dispose()
  })

  it.each([
    {
      code: 'AGENT_PROMPT_SUBMISSION_BUSY',
      coreMessage: 'Another Agent prompt operation is incomplete for this Run.',
      detail: 'runId=run-1 activeSubmissionId=submission-1 payloadAcknowledged=true submitAcknowledged=false',
      expected: /Another message is still being delivered.*retry after that delivery completes/i
    },
    {
      code: 'AGENT_PROMPT_READINESS_CONFLICT',
      coreMessage: 'Prompt readiness changed or was consumed by another Client.',
      detail: 'expectedRunId=run-1 canonicalRunId=run-2 reason=session-cas-rejected-after-refresh',
      expected: /Session changed.*refresh the Session/i
    }
  ] as const)('classifies $code into an actionable message and preserves diagnostics', async ({
    code,
    coreMessage,
    detail,
    expected
  }) => {
    // Core remains fail-closed. Main classifies only the stable code, while carrying the non-sensitive
    // Run/epoch/submission facts through the Error detail for logs and the IPC-visible message.
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const running = agentStatusFixture()
    client.statusAgent.mockResolvedValue({
      ...running,
      run: { ...running.run, state: 'running' as const }
    })
    client.submitAgentPrompt.mockRejectedValue(new AgentMuxError(coreMessage, code, detail))
    const control = {
      kind: 'agent' as const,
      hostId: 'local',
      agentSessionId: 'agent-1',
      run: { runId: 'run-1' }
    }

    const rejection = await controller.submitPrompt(control, 'steer mid-turn', 'test-prompt-operation', { expectedRun: control.run, afterSubmissionId: null }).then(
      () => { throw new Error('submitPrompt resolved but should have rejected') },
      (error: unknown) => error
    )
    expect(rejection).toBeInstanceOf(AgentMuxError)
    const error = rejection as AgentMuxError
    expect(error.code).toBe(code)
    expect(error.detail).toBe(detail)
    expect(error.message).toMatch(expected)
    expect(error.message).toContain(`Diagnostic: code=${code} ${detail}`)
    // User content is never copied into Core detail or the classified message.
    expect(error.message).not.toContain('steer mid-turn')
  })

  it('re-checks the authoritative Run before telling a stopped Agent to wait', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const running = agentStatusFixture()
    client.statusAgent
      .mockResolvedValueOnce({ ...running, run: { ...running.run, state: 'running' as const } })
      .mockResolvedValueOnce({ ...running, run: { ...running.run, state: 'exited' as const } })
    client.submitAgentPrompt.mockRejectedValue(new AgentMuxError(
      'Agent prompt requires a ready composer epoch for this exact Run.',
      'AGENT_PROMPT_SUBMISSION_BUSY',
      'runId=run-1 readinessId=readiness-1 readyThroughByte=pending reason=observation-pending'
    ))
    const control = {
      kind: 'agent' as const,
      hostId: 'local',
      agentSessionId: 'agent-1',
      run: { runId: 'run-1' }
    }

    await expect(controller.submitPrompt(control, 'hello', 'test-prompt-operation', { expectedRun: control.run, afterSubmissionId: null })).rejects.toThrow(/Run has ended.*resume the Agent/i)
  })

  it('keeps delivery conflict independent of semantic turn completion', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const running = agentStatusFixture()
    client.statusAgent
      .mockResolvedValueOnce({ ...running, run: { ...running.run, state: 'running' as const } })
      .mockResolvedValueOnce({
        ...running,
        run: { ...running.run, state: 'running' as const },
        session: {
          ...running.session,
          semanticStatus: { state: 'done' as const, source: 'native-hook' as const, observedAt: _reshape_fixtureEpoch(0, 0, 8) }
        }
      })
    client.submitAgentPrompt.mockRejectedValue(new AgentMuxError(
      'Agent prompt requires a ready composer epoch for this exact Run.',
      'AGENT_PROMPT_SUBMISSION_BUSY',
      'runId=run-1 readinessId=readiness-1 readyThroughByte=pending reason=observation-pending'
    ))
    const control = {
      kind: 'agent' as const,
      hostId: 'local',
      agentSessionId: 'agent-1',
      run: { runId: 'run-1' }
    }

    await expect(controller.submitPrompt(control, 'hello', 'test-prompt-operation', { expectedRun: control.run, afterSubmissionId: null })).rejects.toThrow(/Another message is still being delivered/i)
  })

  it('forwards a typed interaction response with the exact Session Run fence despite Runtime observation failure', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const control = {
      kind: 'agent' as const,
      hostId: 'local',
      agentSessionId: 'agent-1',
      run: { runId: 'run-1' }
    }
    const response = {
      kind: 'permission' as const,
      requestId: 'permission-1',
      decision: { outcome: 'selected' as const, optionId: 'allow' }
    }

    client.connect.mockRejectedValue(new Error('Runtime observation unavailable'))
    const beforeConnect = client.connect.mock.calls.length
    const intent = { operationId: 'original-response', expectedRequest: { kind: 'permission' as const, id: response.requestId, agentSessionId: control.agentSessionId, title: 'Original permission', options: [{ id: 'allow', label: 'Allow', kind: 'allow-once' as const }], evidence: { source: 'native-hook' as const, run: control.run, observedAt: _newTailFixtureEpoch(0, 0, 1), hookReceiptId: response.requestId } } }
    await controller.respondInteraction(control, response, intent)
    expect(client.connect.mock.calls.length).toBe(beforeConnect)

    expect(client.respondAgentInteraction).toHaveBeenCalledWith({
      agentSessionId: 'agent-1',
      expectedRun: { runId: 'run-1' },
      response, ...intent
    })
  })

  it('rejects send for an ended Run and resumes only through the explicit operation', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const previous = agentStatusFixture()
    client.statusAgent.mockResolvedValue(previous)
    const control = {
      kind: 'agent' as const,
      hostId: 'local',
      agentSessionId: 'agent-1',
      run: { runId: 'run-1' }
    }

    await expect(controller.submitPrompt(control, 'continue', 'test-prompt-operation', { expectedRun: control.run, afterSubmissionId: null })).rejects.toMatchObject({
      code: 'SESSION_NOT_RUNNING'
    })
    expect(client.resumeAgent).not.toHaveBeenCalled()

    client.resumeAgent.mockResolvedValue({ ...previous.session, run: { runId: 'run-2' } })
    client.runtimeProjection.mockResolvedValue({
      hostId: 'local',
      subjects: [{
        subjectId: 'agent:local:agent-1',
        kind: 'agent',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        providerId: 'codex',
        executorId: 'review',
        agentSession: { ...previous.session, run: { runId: 'run-2' } },
        run: { ...previous.run, runId: 'run-2', state: 'running', exitCode: undefined }
      }]
    })
    const resumeConfig: AppConfig = {
      ...localConfig,
      executors: {
        review: {
          label: 'Review Codex', providerId: 'codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide: true
        }
      }
    }
    await expect(controller.resumeSession(control, 'continue', 'resume-op', resumeConfig)).resolves.toMatchObject({
      id: 'agent-1', control: { run: { runId: 'run-2' } }
    })
    expect(client.resumeAgent).toHaveBeenCalledWith(expect.objectContaining({
      agentSessionId: 'agent-1', operationId: 'resume-op', prompt: 'continue'
    }))
  })

  it('delegates Agent recovery to Core continuity without inventing a prompt', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const previous = agentStatusFixture()
    const config: AppConfig = {
      ...localConfig,
      executors: {
        review: {
          label: 'Review Codex',
          providerId: 'codex',
          command: 'codex',
          args: [],
          env: {},
          injectAgentMuxGuide: true
        }
      }
    }
    const resumedSession = {
      ...previous.session,
      run: { runId: 'run-2' },
      retiredRuns: [previous.session.run],
      updatedAt: _reshape_fixtureEpoch(0, 0, 3)
    }
    const { exitCode: _exitCode, ...previousRun } = previous.run
    const resumedRun = {
      ...previousRun,
      runId: 'run-2',
      state: 'running' as const,
      pid: 43,
      observedAt: _reshape_fixtureEpoch(0, 0, 3)
    }
    client.ensureAgentContinuity.mockResolvedValueOnce({
      kind: 'resumed',
      session: resumedSession,
      previousRun: previous.session.run,
      run: resumedSession.run,
      evidence: {
        kind: 'provider-native',
        providerId: 'codex',
        nativeSessionId: 'native-1',
        previousRun: { kind: 'run-ended', state: 'exited', observedAt: _reshape_fixtureEpoch(0, 0, 2) }
      }
    })
    client.runtimeProjection.mockResolvedValueOnce({
      hostId: 'local',
      subjects: [{
        subjectId: 'agent:local:agent-1',
        kind: 'agent',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        providerId: 'codex',
        executorId: 'review',
        agentSession: resumedSession,
        run: resumedRun
      }]
    })

    await expect(controller.recoverSession({
      kind: 'agent',
      hostId: 'local',
      agentSessionId: 'agent-1',
      run: { runId: 'run-1' }
    }, config, undefined, 'first-execution-stable-op')).resolves.toMatchObject({
      kind: 'resumed',
      session: { id: 'agent-1', control: { run: { runId: 'run-2' } } }
    })
    expect(client.ensureAgentContinuity).toHaveBeenCalledWith(expect.objectContaining({
      agentSessionId: 'agent-1',
      expectedRun: { runId: 'run-1' },
      operationId: 'first-execution-stable-op',
      commandOverride: 'codex'
    }))
    expect(client.ensureAgentContinuity.mock.calls[0]?.[0]).not.toHaveProperty('prompt')
    expect(client.statusAgent).not.toHaveBeenCalled()
    expect(client.resumeAgent).not.toHaveBeenCalled()
  })

  it('returns Core continuity unavailability without projecting a replacement Run', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const config: AppConfig = {
      ...localConfig,
      executors: {
        review: {
          label: 'Review Codex',
          providerId: 'codex',
          command: 'codex',
          args: [],
          env: {},
          injectAgentMuxGuide: true
        }
      }
    }
    client.ensureAgentContinuity.mockResolvedValueOnce({
      kind: 'unavailable',
      agentSessionId: 'agent-1',
      previousRun: { runId: 'run-1' },
      reason: 'native-handle-unavailable',
      evidence: { kind: 'run-missing', observedAt: _reshape_fixtureEpoch(0, 0, 2) }
    })

    await expect(controller.recoverSession({
      kind: 'agent',
      hostId: 'local',
      agentSessionId: 'agent-1',
      run: { runId: 'run-1' }
    }, config)).resolves.toEqual({
      kind: 'unavailable',
      agentSessionId: 'agent-1',
      previousRun: { runId: 'run-1' },
      reason: 'native-handle-unavailable',
      evidence: { kind: 'run-missing', observedAt: _reshape_fixtureEpoch(0, 0, 2) }
    })
    expect(client.runtimeProjection).not.toHaveBeenCalled()
    expect(client.resumeAgent).not.toHaveBeenCalled()
  })

  it.each(['exact-running', 'other-run', 'ended'] as const)('recovery receipt: retains Core conflict even when the canonical Run is %s', async situation => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const config: AppConfig = { ...localConfig, executors: {
      review: { label: 'Review', providerId: 'codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide: false }
    } }
    const previous = agentStatusFixture()
    const canonicalRunId = situation === 'other-run' ? 'different-run' : 'canonical-run'
    const canonicalSession = { ...previous.session, run: { runId: canonicalRunId } }
    const { exitCode: _exit, ...run } = previous.run
    client.runtimeProjection.mockResolvedValueOnce({ hostId: 'local', subjects: [{
      subjectId: 'agent:local:agent-1', kind: 'agent', hostId: 'local', workspacePath: _hygiene_fixturePath("repo"),
      providerId: 'codex', executorId: 'review', agentSession: canonicalSession,
      run: { ...run, runId: canonicalRunId, state: situation === 'ended' ? 'exited' : 'running' }
    }] })
    const conflict = { kind: 'conflict' as const, agentSessionId: 'agent-1',
      previousRun: previous.session.run, currentRun: { runId: 'canonical-run' },
      reason: 'session-run-changed' as const, evidence: { kind: 'agent-session-store' as const } }
    client.ensureAgentContinuity.mockResolvedValueOnce(conflict)
    const result = await controller.recoverSession({ kind: 'agent', hostId: 'local', agentSessionId: 'agent-1',
      run: previous.session.run }, config, undefined, 'same-stable-intent')
    expect(result).toEqual(conflict)
    expect(client.ensureAgentContinuity).toHaveBeenCalledTimes(1)
    expect(client.ensureAgentContinuity.mock.calls[0]?.[0]).toMatchObject({ operationId: 'same-stable-intent' })
    expect(client.ensureAgentContinuity.mock.calls[0]?.[0]).not.toHaveProperty('prompt')
    expect(client.submitAgentPrompt).not.toHaveBeenCalled()
    expect(client.resumeAgent).not.toHaveBeenCalled()
  })

  it('does not project a rebound Executor label onto a Session owned by another Provider', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const status = agentStatusFixture()
    client.runtimeProjection.mockResolvedValue({
      hostId: 'local',
      subjects: [{
        subjectId: 'agent:local:agent-1',
        kind: 'agent',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        providerId: status.session.providerId,
        executorId: status.session.executorId,
        agentSession: status.session,
        run: status.run
      }]
    })
    const snapshot = await controller.snapshot({
      ...localConfig,
      executors: {
        review: {
          label: 'Claude review',
          providerId: 'claude',
          command: 'claude',
          args: [],
          env: {},
          injectAgentMuxGuide: true
        }
      },
      workspaces: [{ id: 'workspace', name: 'Repository', hostId: 'local', path: _hygiene_fixturePath("repo"), kind: 'folder' }]
    })

    expect(snapshot.sessions[0]).toMatchObject({
      id: 'agent-1',
      providerId: 'codex',
      executorId: 'review',
      label: 'review · Repository'
    })
    expect(client.sessionTimeline).not.toHaveBeenCalled()
  })

  it('carries the exit reason through the snapshot — reload must not degrade it to a bare signal', async () => {
    // 这条守的是 reload / 冷启动那条路。exitReason 由 Core 在退出那一刻合成后挂在 run 上；projectSession
    // 若不把它抄到 status，横幅就从「它自己崩了」退化成 detail:"signal SIGKILL"——同一个已死的 Agent，
    // 在场时说得清，重开窗口就说不清了。事件路径的那一半在 session-state 里另有断言，两条路必须同答案。
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const status = agentStatusFixture()
    client.runtimeProjection.mockResolvedValue({
      hostId: 'local',
      subjects: [{
        subjectId: 'agent:local:agent-1',
        kind: 'agent',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        providerId: status.session.providerId,
        executorId: status.session.executorId,
        agentSession: status.session,
        run: { ...status.run, state: 'exited' as const, exitCode: 0, exitSignal: 'SIGKILL', exitReason: 'crashed' as const }
      }]
    })

    const snapshot = await controller.snapshot(localConfig)

    expect(snapshot.sessions[0]?.status).toMatchObject({ state: 'error', exitReason: 'crashed' })
  })

  it('carries the killing signal into the visible detail — the same sentence the live path shows', async () => {
    // 两条路径同一句话那一半。这段投影现在是 Core 的共享实现（@agentmux/core/run-status），实时路径的
    // 姊妹断言在 run-process-status-convergence.test.ts；两个文件各自独立红，因为「一条路走了共享投影、
    // 另一条还留着手抄版」正是这个缺陷此前活下来的形状。
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const status = agentStatusFixture()
    client.runtimeProjection.mockResolvedValue({
      hostId: 'local',
      subjects: [{
        subjectId: 'agent:local:agent-1',
        kind: 'agent',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        providerId: status.session.providerId,
        executorId: status.session.executorId,
        agentSession: status.session,
        run: { ...status.run, state: 'exited' as const, exitCode: 139, exitSignal: 'SIGSEGV' }
      }]
    })

    const snapshot = await controller.snapshot(localConfig)

    expect(snapshot.sessions[0]?.status).toMatchObject({ state: 'error', detail: 'signal SIGSEGV' })
  })

  it.each([
    [{ state: 'interrupted', interruptionReason: 'daemon_restart' }, 'disconnected', 'The Runtime restarted and interrupted this Run.'],
    [{ state: 'exited', exitCode: 137, exitSignal: 'SIGKILL', exitReason: 'user-stopped' }, 'exited', 'signal SIGKILL']
  ] as const)('restores honest status from the durable Run after reconnect: %j', async (run, expectedState, detail) => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const status = agentStatusFixture()
    client.runtimeProjection.mockResolvedValue({ hostId: 'local', subjects: [{
      subjectId: 'agent:local:agent-1', kind: 'agent', hostId: 'local', workspacePath: _hygiene_fixturePath("repo"),
      providerId: status.session.providerId, executorId: status.session.executorId,
      agentSession: status.session, run: { ...status.run, ...run }
    }] })
    const snapshot = await controller.snapshot(localConfig)
    expect(snapshot.sessions).toHaveLength(1)
    expect(snapshot.sessions[0]).toMatchObject({ id: 'agent-1', processState: run.state, status: { state: expectedState, detail } })
  })

  it('says the PTY went away in the same words the live path uses', async () => {
    // interrupted 那条分支：它既没有退出码也没有信号可给，不解释一句用户只会看到一个没有下文的 error。
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const status = agentStatusFixture()
    client.runtimeProjection.mockResolvedValue({
      hostId: 'local',
      subjects: [{
        subjectId: 'agent:local:agent-1',
        kind: 'agent',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        providerId: status.session.providerId,
        executorId: status.session.executorId,
        agentSession: status.session,
        run: { ...status.run, state: 'interrupted' as const }
      }]
    })

    const snapshot = await controller.snapshot(localConfig)

    expect(snapshot.sessions[0]?.status).toMatchObject({
      state: 'disconnected',
      detail: 'The Run was interrupted; the cause was not reported.'
    })
  })

  it('does not invent an exit reason the Run never carried', async () => {
    // 反向那一侧：run 上没有 exitReason 时不许凭空造一个。少了它，「一律填 crashed」这种过宽的抄法
    // 也会让上面那条全绿——而那会把一个我们自己关掉的 Agent 说成崩溃。
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const status = agentStatusFixture()
    client.runtimeProjection.mockResolvedValue({
      hostId: 'local',
      subjects: [{
        subjectId: 'agent:local:agent-1',
        kind: 'agent',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        providerId: status.session.providerId,
        executorId: status.session.executorId,
        agentSession: status.session,
        run: { ...status.run, state: 'exited' as const, exitCode: 0 }
      }]
    })

    const snapshot = await controller.snapshot(localConfig)

    expect(snapshot.sessions[0]?.status).toMatchObject({ state: 'exited' })
    expect(snapshot.sessions[0]?.status.exitReason).toBeUndefined()
  })

  it('carries why the PTY went away through the snapshot — on the terminal, whose auto-recovery reads it', async () => {
    // 第四条同族事实的**快照**一半。它与上面三条的区别是落点：`interruptionReason` 挂在 Session 本体
    // 而不是 `status` 里，所以 :1023/:1049/:1101 那三条断言（全都取 `.status`）对它整条失明。
    //
    // 为什么先钉 terminal：SessionPane 的自动恢复 effect 第一句就是
    // `if (session.kind !== 'terminal') return`，随后才判 `interruptionReason === 'daemon_restart'`。
    // 也就是说这条事实的唯一行为消费者只看 terminal 那个分支——而 terminal 与 agent 是投影里两个
    // 各自 return 的对象，各写一次。少写一处不会有任何东西红。
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    client.runtimeProjection.mockResolvedValue({
      hostId: 'local',
      subjects: [{
        subjectId: 'terminal:local:run-1',
        kind: 'terminal',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        run: {
          runId: 'run-1',
          kind: 'terminal' as const,
          providerId: null,
          executorId: null,
          agentSessionId: null,
          workspacePath: _hygiene_fixturePath("repo"),
          pid: 42,
          state: 'interrupted' as const,
          cols: 80,
          rows: 24,
          observedAt: _reshape_fixtureEpoch(0, 0, 2),
          latestOutputBytes: 0,
          acceptedInputBytes: 0,
          interruptionReason: 'daemon_restart',
          nativeService: null
        }
      }]
    })

    const snapshot = await controller.snapshot(localConfig)

    expect(snapshot.sessions[0]).toMatchObject({
      kind: 'terminal',
      processState: 'interrupted',
      interruptionReason: 'daemon_restart'
    })
  })

  it('carries why the PTY went away on the agent too — the two projections are written separately', async () => {
    // 姊妹的姊妹：agent 分支是同一条事实的第二个写入点。上面那条 terminal 断言绿着，也不能替这一处
    // 担保——那正是 exitSignal / exitReason 各自漏过一次的方式。
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const status = agentStatusFixture()
    client.runtimeProjection.mockResolvedValue({
      hostId: 'local',
      subjects: [{
        subjectId: 'agent:local:agent-1',
        kind: 'agent',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        providerId: status.session.providerId,
        executorId: status.session.executorId,
        agentSession: status.session,
        run: { ...status.run, state: 'interrupted' as const, interruptionReason: 'daemon_restart' }
      }]
    })

    const snapshot = await controller.snapshot(localConfig)

    expect(snapshot.sessions[0]).toMatchObject({
      kind: 'agent',
      processState: 'interrupted',
      interruptionReason: 'daemon_restart'
    })
  })

  it('does not put an interruption reason on a Run that simply exited', async () => {
    // 条件里 `state === 'interrupted'` 那一半。少了这条，把判据放宽成「只看理由在不在」也能让上面两条
    // 全绿——而那会让一个正常退出的终端带上中断理由，于是 SessionPane 会去自动重开它。
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const status = agentStatusFixture()
    client.runtimeProjection.mockResolvedValue({
      hostId: 'local',
      subjects: [{
        subjectId: 'agent:local:agent-1',
        kind: 'agent',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        providerId: status.session.providerId,
        executorId: status.session.executorId,
        agentSession: status.session,
        run: { ...status.run, state: 'exited' as const, exitCode: 0, interruptionReason: 'daemon_restart' }
      }]
    })

    const snapshot = await controller.snapshot(localConfig)

    expect(snapshot.sessions[0]).toMatchObject({ processState: 'exited' })
    expect(snapshot.sessions[0]).not.toHaveProperty('interruptionReason')
  })

  it('does not put an EMPTY interruption reason on an interrupted Run either', async () => {
    // 姊妹于上一条。上一条守的是条件里 `state === 'interrupted'` 那一半（正常退出不带理由）；这一条
    // 守另一半：即便 state 确实是 interrupted，理由是空串时也不能落。runInterruptionFact 的注释逐字
    // 写着空串会把「没说原因」伪装成「原因是空的」，并让 SessionPane 的 `=== 'daemon_restart'` 判定读到
    // 假值。把真值判据放宽成 `interruptionReason !== undefined` 会放行空串——它挡住 undefined、放行 ''，
    // 所以只喂 undefined 的断言对它整条失明。这里让快照路径也各钉一次（agent 与 terminal 分开投影）。
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const status = agentStatusFixture()
    client.runtimeProjection.mockResolvedValue({
      hostId: 'local',
      subjects: [{
        subjectId: 'agent:local:agent-1',
        kind: 'agent',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        providerId: status.session.providerId,
        executorId: status.session.executorId,
        agentSession: status.session,
        run: { ...status.run, state: 'interrupted' as const, interruptionReason: '' }
      }]
    })

    const snapshot = await controller.snapshot(localConfig)

    expect(snapshot.sessions[0]).toMatchObject({ processState: 'interrupted' })
    expect(snapshot.sessions[0]).not.toHaveProperty('interruptionReason')
  })

  it('projects persisted semantic status and typed interaction over a live Run', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const status = agentStatusFixture()
    const request = {
      kind: 'permission' as const,
      id: 'permission-1',
      agentSessionId: 'agent-1',
      title: 'Allow command?',
      options: [{ id: 'allow', label: 'Allow', kind: 'allow-once' as const }],
      evidence: {
        source: 'native-hook' as const,
        observedAt: _reshape_fixtureEpoch(0, 0, 3),
        run: { runId: 'run-1' },
        hookReceiptId: 'permission-1'
      }
    }
    client.runtimeProjection.mockResolvedValue({
      hostId: 'local',
      subjects: [{
        subjectId: 'agent:local:agent-1',
        kind: 'agent',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        providerId: 'codex',
        executorId: 'review',
        agentSession: {
          ...status.session,
          updatedAt: _reshape_fixtureEpoch(0, 0, 3),
          semanticStatus: {
            state: 'waiting',
            source: 'native-hook',
            observedAt: _reshape_fixtureEpoch(0, 0, 3),
            detail: 'PermissionRequest'
          },
          pendingInteraction: { request, nativeInput: { operationId: 'private-native-input', delivery: 'unknown', observedAt: _reshape_fixtureEpoch(0, 0, 3) } }
        },
        run: {
          ...status.run,
          state: 'running',
          observedAt: _reshape_fixtureEpoch(0, 0, 4),
          exitCode: undefined
        }
      }]
    })

    const snapshot = await controller.snapshot(localConfig)

    expect(snapshot.sessions[0]).toMatchObject({
      processState: 'running',
      status: { state: 'waiting', source: 'native-hook', detail: 'PermissionRequest' },
      pendingInteraction: request,
      agentSessionUpdatedAt: _reshape_fixtureEpoch(0, 0, 3),
      updatedAt: _reshape_fixtureEpoch(0, 0, 4),
      interactionResponseUnavailableReason: 'Native input delivery is unknown. Check the terminal before answering; input will not be resent.'
    })
  })

  it('语义状态跨 reload 带回原来的观察时刻，而不是盖成当下——否则衰减永远等不到', async () => {
    // 为什么要单独钉这一条：`working` 会不会「陈旧到不再算数」完全按 `observedAt` 判
    // （agent-status-freshness 的阈值 + renderer 的 agent-status-decay）。快照投影是 reload 与重连
    // 补发唯一的取值来源，它只要把 observedAt 换成 Date.now()，每次 reload 就把计时器重置一次——
    // 一个 hook 流早已断掉的 Agent 会永远转圈，而这正是衰减本身要解决的那个问题。
    //
    // 现有那条 permission 测试用 toMatchObject 且没列 observedAt，所以盖掉它 55 条全绿（实测）。
    // 这里必须逐值比对那个时刻本身。
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const status = agentStatusFixture()
    // 一个远早于「现在」的时刻：真实场景里它是 hook 最后一次说话的时间。
    const lastHeardFrom = _tailFixtureEpoch(0, 0, 1_000)
    // 进程台账自己的观测时刻必须**与上面那个不同**：投影里 `const observedAt = run.observedAt`
    // （runtime-controller.ts:159），所以「把语义状态的时刻盖成进程时刻」这个变异，只有在两者
    // 取值不同时才是可观测的改动。实测两者都填 1000 时，那次变异是恒等替换，42 条照旧全绿——
    // fixture 自己让被测的缺陷变成了 no-op。
    const processObservedAt = _tailFixtureEpoch(0, 0, 900_000)
    client.runtimeProjection.mockResolvedValue({
      hostId: 'local',
      subjects: [{
        subjectId: 'agent:local:agent-1',
        kind: 'agent',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        providerId: 'codex',
        executorId: 'review',
        agentSession: {
          ...status.session,
          updatedAt: lastHeardFrom,
          semanticStatus: {
            state: 'working',
            source: 'native-hook',
            observedAt: lastHeardFrom
          }
        },
        // run 仍在跑：只有 running 才会走 semanticStatus 那条分支（非 running 时用进程投影）。
        run: { ...status.run, state: 'running', observedAt: processObservedAt, exitCode: undefined }
      }]
    })

    const snapshot = await controller.snapshot(localConfig)
    const projected = snapshot.sessions[0]!

    expect(projected.status.state).toBe('working')
    expect(
      projected.status.observedAt,
      '快照必须原样带回语义状态自己的观察时刻；盖成 Date.now() 会让衰减在每次 reload 后重新计时'
    ).toBe(lastHeardFrom)
    // 判据不止「等于那个数」，还要「衰减据此真的会降它」——数字对但取值口径变了同样是坏的。
    // 阈值本身在 core 里刻意不导出（零调用者原则），所以这里让 core 自己回答「还剩多久」，
    // 再走到那一刻之后去问「陈旧了吗」，全程不手抄任何毫秒数。
    const remaining = msUntilSemanticStatusStale(projected.status, lastHeardFrom)
    expect(remaining, '一条刚被观察到的 working 必须还剩正的寿命').toBeGreaterThan(0)
    expect(
      semanticStatusStale(projected.status, lastHeardFrom + remaining),
      '带回的时刻要能让 core 的陈旧判据在到点后认定它该降级'
    ).toBe(true)
    // 对照：同一条 status 在它自己那一刻还不算陈旧。少了这条，上面那句在「判据恒为真」时也会绿。
    expect(semanticStatusStale(projected.status, lastHeardFrom)).toBe(false)
  })

  it.each([
    { source: 'acp' as const, kept: true },
    { source: 'native-hook' as const, kept: true },
    { source: 'user' as const, kept: false }
  ])(
    'reload 后语义状态按「来源是不是活动声明」保留：$source',
    async ({ source, kept }) => {
      // 这条守的是快照路径与实时路径（session-state.ts）判同一条规则。
      //
      // 此前两侧形状不同：实时侧是来源白名单（`native-hook || acp`），快照侧是在场判定
      // （`semanticStatus` 非空即保留）。它们一致纯属巧合——那个字段的唯二写入方恰好就是这两个
      // 来源。实测把快照侧收窄成只认 native-hook（等于 reload 后丢掉 ACP 的语义状态），
      // runtime-controller + renderer-state-owners + run-process-status-convergence 共 93 条**全绿**：
      // 实时侧有 ACP 的姊妹用例，快照侧一条都没有。这里补上缺的那半。
      //
      // `user` 是对照组，也是真正让这条有判别力的一半：只测两个 true 的话，把谓词改成恒真照样绿，
      // 而恒真意味着一次 stop 留下的 `user` 印记会在 reload 后冒充 Agent 的活动状态。
      const controller = await configuredController()
      const client = runtimeFixture.FakeClient.instances[0]!
      const status = agentStatusFixture()
      // `exactOptionalPropertyTypes` 下「还在跑所以没有退出码」要**拿掉**这个键，而不是赋 undefined
      // ——本文件 1029 行已经是这个写法。赋 undefined 表达的是"有这条事实，值是 undefined"。
      const { exitCode: _exitCode, ...runningRun } = status.run
      client.runtimeProjection.mockResolvedValue({
        hostId: 'local',
        subjects: [{
          subjectId: 'agent:local:agent-1',
          kind: 'agent',
          hostId: 'local',
          workspacePath: _hygiene_fixturePath("repo"),
          providerId: 'codex',
          executorId: 'review',
          agentSession: {
            ...status.session,
            updatedAt: _reshape_fixtureEpoch(0, 0, 3),
            semanticStatus: { state: 'waiting', source, observedAt: _reshape_fixtureEpoch(0, 0, 3) }
          },
          run: { ...runningRun, state: 'running', observedAt: _reshape_fixtureEpoch(0, 0, 4) }
        }]
      })

      const projected = (await controller.snapshot(localConfig)).sessions[0]!

      // 保留＝那条语义状态原样带回；不保留＝退回裸进程投影（running/run-process）。
      // 两侧都断言，是因为只断言 state 的话，'waiting' 与 'running' 之外的漂移看不出来。
      expect(projected.status.state).toBe(kept ? 'waiting' : 'running')
      expect(projected.status.source).toBe(kept ? source : 'run-process')
    }
  )

  it('projects the native source conflict on first load and retains the original failure for history', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const { session, run: { exitCode: _exitCode, ...run } } = agentStatusFixture()
    const failure = { state: 'error' as const, source: 'native-transcript' as const, detail: 'Previous failure', observedAt: run.observedAt }
    const handle = { kind: 'provider' as const, providerId: 'codex', sessionId: 'old-main' }
    client.runtimeProjection.mockResolvedValue({ hostId: 'local', subjects: [{
      subjectId: 'agent:local:agent-1', kind: 'agent', hostId: 'local', workspacePath: session.workspacePath,
      providerId: 'codex', executorId: 'review', run: { ...run, state: 'running', nativeService: null },
      agentSession: { ...session, semanticStatus: failure, nativeHandle: handle, nativeSourceObservation: {
        state: 'ambiguous', run: session.run, observedAt: run.observedAt + 1, reason: 'multiple-main',
        candidates: [handle, { ...handle, sessionId: 'forked-main' }] } },
    }] })
    const [snapshot] = (await controller.snapshot(localConfig)).sessions
    expect(snapshot).toMatchObject({ semanticStatus: failure, status: { state: 'running', source: 'run-process' } })
    expect(snapshot?.status.detail).toBeUndefined()
  })

  it('每个 Session 的能力声明按它自己的 providerId 取，两家不同的 Provider 不共用一份', async () => {
    // 这条守的是「能力声明从哪来」这条规则本身，而不是某几个取值。
    //
    // 为什么必须让两家 Provider 同场、且声明互不相同：能力投影此前完全无人守——把取值口整个换成一份
    // 写死的"什么都不支持"字面量，42 条全绿。原因是 fixture 的 `providers.get` 忽略入参恒返回同一个
    // 对象，于是"按这个 Session 的 providerId 查"与"返回常量"在断言下无从区分。两家同场之后，常量化、
    // 取错 id（比如两处都拿第一个 subject 的 providerId）、读错字段都会红。
    //
    // 为什么这件事值得守：`timeline` 决定界面给不给这个 Agent 画时间轴，`providerResume` 决定"恢复"
    // 按钮是不是死的。安错一家的声明，用户看到的是一个对着能恢复的 Agent 不给恢复、或对着没有时间轴的
    // Provider 画一个永远空的时间轴的界面——两者都不会报错，只是静默地不对。
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const codex = agentStatusFixture()
    const claude = agentStatusFixture()
    claude.session = { ...claude.session, agentSessionId: 'agent-2', providerId: 'claude' }
    claude.run = { ...claude.run, runId: 'run-2', agentSessionId: 'agent-2', providerId: 'claude' }

    client.runtimeProjection.mockResolvedValue({
      hostId: 'local',
      subjects: [{
        subjectId: 'agent:local:agent-1',
        kind: 'agent',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        providerId: 'codex',
        executorId: codex.session.executorId,
        agentSession: codex.session,
        run: { ...codex.run, state: 'running' as const, exitCode: undefined }
      }, {
        subjectId: 'agent:local:agent-2',
        kind: 'agent',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        providerId: 'claude',
        executorId: claude.session.executorId,
        agentSession: claude.session,
        run: { ...claude.run, state: 'running' as const, exitCode: undefined }
      }]
    })

    const snapshot = await controller.snapshot(localConfig)
    const byId = new Map(snapshot.sessions.map((session) => [session.id, session]))

    // 逐条对上 registry 里那一家自己的声明。期望值从 fixture 的那张表取，不在这里手抄——手抄一份就又是
    // 一处可漂移的副本，而且期望值若由被测取值口算出来，它会跟着变异一起漂、断言恒真。
    expect(byId.get('agent-1')?.capabilities)
      .toEqual(runtimeFixture.FakeClient.PROVIDER_CAPABILITIES.codex)
    expect(byId.get('agent-2')?.capabilities)
      .toEqual(runtimeFixture.FakeClient.PROVIDER_CAPABILITIES.claude)
    // 显式钉死"两家不一样"。少了这条，把两个 Session 的能力都取成同一家（或都取成一份常量）时上面
    // 两句里至少有一句仍可能绿——而"所有 Agent 共用一份能力"正是这个缺陷的实际形状。
    expect(byId.get('agent-1')?.capabilities)
      .not.toEqual(byId.get('agent-2')?.capabilities)
    // registry 必须真的被按各自的 id 问过：取值口若被换成常量，这两句会红而不必依赖取值恰好不同。
    expect(client.providers.get).toHaveBeenCalledWith('codex')
    expect(client.providers.get).toHaveBeenCalledWith('claude')
  })

  it('恢复候选的能力声明与在场 Session 走同一个取值口，不是自己抄一遍 registry 查询', async () => {
    // 分开钉这条出口：`recoveryCandidates` 曾自己抄了一遍那句 registry 查询，两处都在投影
    // `capabilities` 却是两份可独立漂移的表达式。恢复候选正是"进程没了但会话还在"的那一批，
    // `providerResume` 取错就直接决定用户能不能把它救回来。
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const stored = { ...client.agentSession(), providerId: 'claude' as const }
    client.agentSessions.mockReturnValue([stored])
    client.runtimeProjection.mockResolvedValue({ hostId: 'local', subjects: [] })

    const snapshot = await controller.snapshot(localConfig)

    expect(snapshot.recoveryCandidates[0]?.capabilities)
      .toEqual(runtimeFixture.FakeClient.PROVIDER_CAPABILITIES.claude)
    // 对照：不能是默认那家（fixture 里 codex 与 claude 的声明刻意不同），否则"按 Session 自己的
    // providerId 取"与"取了个别的"无从区分。
    expect(snapshot.recoveryCandidates[0]?.capabilities)
      .not.toEqual(runtimeFixture.FakeClient.PROVIDER_CAPABILITIES.codex)
    expect(client.providers.get).toHaveBeenCalledWith('claude')
  })

  it.each(['ended', 'missing'] as const)('passes the durable native epoch independently of %s process display status', async (kind) => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const status = agentStatusFixture()
    const semanticStatus = { state: 'done' as const, source: 'native-hook' as const, observedAt: _reshape_fixtureEpoch(0, 0, 999), stateEnteredAt: _reshape_fixtureEpoch(0, 0, 7) }
    const stored = { ...status.session, semanticStatus }
    client.agentSessions.mockReturnValue([stored])
    client.runtimeProjection.mockResolvedValue({ hostId: 'local', subjects: kind === 'missing' ? [] : [{
      subjectId: 'agent:local:agent-1', kind: 'agent', hostId: 'local', workspacePath: _hygiene_fixturePath("repo"),
      providerId: stored.providerId, executorId: stored.executorId, agentSession: stored,
      run: { ...status.run, state: 'exited', observedAt: _reshape_fixtureEpoch(0, 0, 1234), exitCode: 0 }
    }] })
    const snapshot = await controller.snapshot(localConfig)
    if (kind === 'ended') {
      expect(snapshot.sessions).toHaveLength(1)
      expect(snapshot.sessions[0]).toMatchObject({ processState: 'exited', status: { state: 'exited', observedAt: _reshape_fixtureEpoch(0, 0, 1234) }, semanticStatus })
    } else {
      expect(snapshot.recoveryCandidates).toHaveLength(1)
      expect(snapshot.recoveryCandidates[0]?.semanticStatus).toEqual(semanticStatus)
    }
    stored.semanticStatus.stateEnteredAt = 12
    const carried = kind === 'ended' ? snapshot.sessions.find((session) => session.kind === 'agent') : snapshot.recoveryCandidates[0]
    expect(carried?.semanticStatus?.stateEnteredAt).toBe(7)
  })

  it.each([
    ['running', 'provider'], ['running', 'acp'], ['running', 'unknown'],
    ['missing', 'provider'], ['missing', 'acp'], ['missing', 'unknown']
  ] as const)('projects the native Session ID for a %s Run with a %s handle', async (runState, protocol) => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const status = agentStatusFixture()
    const nativeHandle: AgentMuxAgentSession['nativeHandle'] = protocol === 'provider'
      ? { kind: 'provider', providerId: status.session.providerId, sessionId: 'provider-native-session', transcriptPath: _hygiene_fixturePath("private/transcript.jsonl") }
      : protocol === 'acp' ? { kind: 'acp', adapterId: 'generic-adapter', sessionId: 'acp-native-session' } : undefined
    const stored: AgentMuxAgentSession = { ...status.session, ...(nativeHandle ? { nativeHandle } : {}) }
    const { exitCode: _exitCode, ...runningRun } = status.run
    client.agentSessions.mockReturnValue([stored])
    client.runtimeProjection.mockResolvedValue({ hostId: 'local', subjects: runState === 'missing' ? [] : [{
      subjectId: 'agent:local:agent-1', kind: 'agent', hostId: 'local', workspacePath: _hygiene_fixturePath("repo"),
      providerId: stored.providerId, executorId: stored.executorId, agentSession: stored,
      run: { ...runningRun, state: 'running' }
    }] })

    const snapshot = await controller.snapshot(localConfig)
    expect(snapshot.sessions).toHaveLength(runState === 'missing' ? 0 : 1)
    expect(snapshot.recoveryCandidates).toHaveLength(runState === 'missing' ? 1 : 0)
    const projected = runState === 'missing' ? snapshot.recoveryCandidates[0] : snapshot.sessions[0]
    expect(projected).toBeDefined()
    if (nativeHandle) {
      expect(projected).toHaveProperty('nativeSessionId', nativeHandle.sessionId)
      expect(projected).not.toHaveProperty('nativeSessionId', stored.agentSessionId)
    } else expect(projected).not.toHaveProperty('nativeSessionId')
    // Only the display scalar crosses Desktop's projection, not the native locator or transcript path.
    expect(projected).not.toHaveProperty('nativeHandle')
    expect(projected).not.toHaveProperty('transcriptPath')
    if (runState === 'missing') expect(client.sessionTimeline).not.toHaveBeenCalled()
  })

  it('projects a stored Agent with a missing Run only as an exact recovery candidate', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const stored = client.agentSession()
    client.agentSessions.mockReturnValue([stored])
    client.runtimeProjection.mockResolvedValue({ hostId: 'local', subjects: [] })

    await expect(controller.snapshot(localConfig)).resolves.toMatchObject({
      sessions: [],
      recoveryCandidates: [{
        agentSessionId: stored.agentSessionId,
        hostId: stored.hostId,
        workspacePath: stored.workspacePath,
        providerId: stored.providerId,
        executorId: stored.executorId,
        run: stored.run
      }]
    })
    expect(client.sessionTimeline).not.toHaveBeenCalled()
  })

  it('reads Runtime membership independently of history even while the original Session history is pending', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const { session, run } = agentStatusFixture()
    const original = { hostId: 'local', agentSessionId: session.agentSessionId }
    client.runtimeProjection.mockResolvedValue({ hostId: 'local', subjects: [{
      subjectId: 'agent:local:agent-1', kind: 'agent', hostId: 'local', workspacePath: session.workspacePath,
      providerId: session.providerId, executorId: session.executorId, agentSession: session,
      run: { ...run, state: 'running' }
    }] })
    const gate = deferred<{ agentSessionId: string; revision: number; items: never[] }>()
    client.sessionTimeline.mockReturnValue(gate.promise)
    const histories = controller.sessionTimelineObservations([original])
    try {
      const membership = structuredClone(sessionSnapshotPayload(await controller.snapshot(localConfig), undefined))
      expect(membership.sessions).toEqual([expect.objectContaining({ id: session.agentSessionId, processState: 'running' })])
      expect(membership).not.toHaveProperty('timelines')
      expect(client.runtimeProjection).toHaveBeenCalledOnce()
      expect(client.sessionTimeline).toHaveBeenCalledExactlyOnceWith(session.agentSessionId)
    } finally { gate.resolve({ agentSessionId: session.agentSessionId, revision: 3, items: [] }) }
    expect(await histories).toEqual([{ source: original, timeline: { agentSessionId: session.agentSessionId, revision: 3, items: [] } }])
  })

  it('delivers separate original histories, keeping a failed source from hiding another', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const sources = ['unavailable', 'wrong-identity', 'available'].map(agentSessionId => ({ hostId: 'local', agentSessionId }))
    client.sessionTimeline.mockImplementation(async agentSessionId => {
      if (agentSessionId === 'unavailable') throw new AgentMuxError('Original history unavailable', 'HISTORY_READ_FAILED')
      return { agentSessionId: agentSessionId === 'wrong-identity' ? 'another' : agentSessionId, revision: 4, items: [] }
    })
    expect(await controller.sessionTimelineObservations(sources)).toEqual([
      { source: sources[0], issue: { code: 'HISTORY_READ_FAILED', message: 'Original history unavailable' } },
      { source: sources[1], issue: { code: 'TIMELINE_IDENTITY_MISMATCH', message: 'Timeline snapshot belongs to another Session: another' } },
      { source: sources[2], timeline: { agentSessionId: 'available', revision: 4, items: [] } }
    ])
    expect(client.runtimeProjection).not.toHaveBeenCalled()
  })

  it('serializes terminal Input with one retained owner and advancing byte boundaries', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    client.listRuns.mockResolvedValue([{
      runId: 'run-1',
      acceptedInputBytes: 4
    }])
    const control: SessionControl = {
      kind: 'terminal',
      hostId: 'local',
      runId: 'run-1',
      run: { runId: 'run-1' }
    }

    await Promise.all([
      controller.write(control, 'A', 'user'),
      controller.write(control, '😀', 'user')
    ])

    expect(client.writeTerminal.mock.calls.map(([, operation]) => ({
      ownerInstanceId: operation.ownerInstanceId,
      expectedByte: operation.expectedByte,
      data: operation.data
    }))).toEqual([
      { ownerInstanceId: 'runtime-1', expectedByte: 4, data: 'A' },
      { ownerInstanceId: 'runtime-1', expectedByte: 5, data: '😀' }
    ])
    expect(client.writeTerminal.mock.calls[0]?.[1].operationId).not.toBe(
      client.writeTerminal.mock.calls[1]?.[1].operationId
    )
  })

  it('retains the terminal while its input fence is unknown and admits input when the original fence becomes known', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    client.listRuns.mockResolvedValue([{ runId: 'run-1', acceptedInputBytes: null }])
    const control: SessionControl = { kind: 'terminal', hostId: 'local', runId: 'run-1', run: { runId: 'run-1' } }
    await expect(controller.write(control, 'A', 'user')).rejects.toThrow('Input cursor is unavailable')
    expect(client.writeTerminal).not.toHaveBeenCalled()
    expect(client.dispose).not.toHaveBeenCalled()
    expect(client.releaseRunAttachment).not.toHaveBeenCalled()
    client.listRuns.mockResolvedValue([{ runId: 'run-1', acceptedInputBytes: 4 }])
    await controller.write(control, 'A', 'user')
    expect(client.writeTerminal).toHaveBeenCalledOnce()
    expect(client.writeTerminal.mock.calls[0]?.[1].expectedByte).toBe(4)
  })

  it('copies only original terminal bytes to the Desktop event channel', async () => {
    const controller = await configuredController()
    const renderer = webContentsFixture()
    const detach = controller.attach(renderer)
    const client = runtimeFixture.FakeClient.instances[0]!
    const run = { runId: 'run-1' }
    controller.setTerminalEventDemand(renderer, 'local', run.runId, true)
    const chunk = {
      type: 'terminal-output', run, data: '终端',
      dataBytes: new TextEncoder().encode('终端'),
      evidence: { source: 'terminal-output', observedAt: _reshape_fixtureEpoch(0, 0, 1),
        outputByteRange: { startByte: 10, endByte: 16 } }
    } satisfies AgentMuxClientEvent
    try {
      client.eventListener?.(chunk)
      const publication = vi.mocked(renderer.send).mock.calls.at(-1)?.[1]
      expect(publication).toEqual({ type: 'core', hostId: 'local', event: {
        type: 'terminal-output', run, dataBytes: chunk.dataBytes, evidence: chunk.evidence
      } })
      expect(chunk.data).toBe('终端')
    } finally {
      detach()
    }
  })

  it('live byte traffic reaches the Desktop intact with one Host/Run key per event and no decoder', async () => {
    const controller = await configuredController()
    const renderer = webContentsFixture()
    const detach = controller.attach(renderer)
    const client = runtimeFixture.FakeClient.instances[0]!
    controller.setTerminalEventDemand(renderer, 'local', 'run-1', true)
    const data = '普通终端输出\r\n'
    const dataBytes = Buffer.from(data)
    const count = 512
    const constructed = vi.fn()
    const OriginalDecoder = globalThis.TextDecoder
    vi.stubGlobal('TextDecoder', class extends OriginalDecoder {
      constructor(...args: ConstructorParameters<typeof OriginalDecoder>) {
        super(...args)
        constructed()
      }
    })
    const stringify = vi.spyOn(JSON, 'stringify')
    try {
      for (let index = 0; index < count; index++) {
        client.eventListener?.({
          type: 'terminal-output', run: { runId: 'run-1' }, agentSessionId: 'agent-1', data, dataBytes,
          evidence: { source: 'terminal-output', observedAt: 1,
            outputByteRange: { startByte: index * dataBytes.length, endByte: (index + 1) * dataBytes.length } }
        } satisfies AgentMuxClientEvent)
      }
      const routeKeys = stringify.mock.calls.filter(([value]) =>
        Array.isArray(value) && value.length === 2 && value[0] === 'local' && value[1] === 'run-1')
      expect(routeKeys.length).toBeLessThanOrEqual(count)
      expect(renderer.send).toHaveBeenCalledTimes(count)
      expect(vi.mocked(renderer.send).mock.calls.at(-1)?.[1]).toMatchObject({
        type: 'core', hostId: 'local', event: { type: 'terminal-output', run: { runId: 'run-1' },
          dataBytes, evidence: { outputByteRange: { endByte: count * dataBytes.length } } }
      })
      expect(client.writeAgent).not.toHaveBeenCalled()
      expect(constructed).not.toHaveBeenCalled()
    } finally {
      stringify.mockRestore()
      vi.unstubAllGlobals()
      detach()
    }
  })

  it('routes original terminal observations only to current Run readers across windows', async () => {
    const controller = await configuredController()
    const source = runtimeFixture.FakeClient.instances[0]!
    const run = { runId: 'run-1' }
    const control: SessionControl = { kind: 'terminal', hostId: 'local', runId: run.runId, run }
    const chunk = (startByte: number) => ({
      type: 'terminal-output', run, data: '原', dataBytes: new TextEncoder().encode('原'),
      evidence: { source: 'terminal-output', observedAt: 1, outputByteRange: { startByte, endByte: startByte + 3 } }
    } satisfies AgentMuxClientEvent)

    const window = (id: number) => {
      const contents = webContentsFixture(id)
      const disconnect = controller.attach(contents)
      let receive: (event: RuntimeEvent) => void = () => {}
      const send = vi.mocked(contents.send).mockImplementation((_channel, event: RuntimeEvent) => receive(event))
      const onEvent = createRendererSessionEvents(listener => {
        receive = listener
        return () => { receive = () => {} }
      }, (host, runId, active) => controller.setTerminalEventDemand(contents, host, runId, active))
      return { contents, disconnect, send, onEvent }
    }
    const first = window(17)
    const second = window(19)
    const other = window(23)
    const applyFirst = vi.fn()
    const applySameWindow = vi.fn()
    const applySecond = vi.fn()
    const applyOther = vi.fn()
    const sessionEvents = vi.fn()
    const releaseFirst = first.onEvent(applyFirst, control)
    const releaseSameWindow = first.onEvent(applySameWindow, control)
    const releaseOther = other.onEvent(applyOther, { ...control, hostId: 'another-host' })
    const releaseSemantic = other.onEvent(sessionEvents)
    try {
      const initial = await source.attachTerminal.getMockImplementation()!(run.runId)
      const pending = deferred<typeof initial>()
      source.attachTerminal.mockReturnValueOnce(pending.promise)
      source.runtimeSubject.mockResolvedValueOnce({
        subjectId: 'terminal:local:run-1', kind: 'terminal', hostId: 'local',
        workspacePath: initial.run.workspacePath, run: initial.run
      })
      const attaching = controller.attachSession(first.contents.id, control, 0, localConfig)
      await vi.waitFor(() => expect(source.attachTerminal).toHaveBeenCalledOnce())
      source.eventListener?.(chunk(0))
      pending.resolve(initial)
      const attachment = await attaching
      await controller.detachSession(first.contents.id, attachment.attachmentId)
      expect(first.send).toHaveBeenCalledTimes(1)
      expect(applyFirst).toHaveBeenCalledOnce()
      expect(applySameWindow).toHaveBeenCalledOnce()
      expect(second.send).not.toHaveBeenCalled()
      expect(other.send).not.toHaveBeenCalled()

      const releaseSecond = second.onEvent(applySecond, control)
      // The renderer subscribes before requesting the Runtime replay cut.
      source.eventListener?.(chunk(3))
      expect(applySecond).toHaveBeenCalledWith(expect.objectContaining({ event: expect.objectContaining({
        dataBytes: chunk(3).dataBytes, evidence: chunk(3).evidence
      }) }))
      releaseFirst()
      source.eventListener?.(chunk(6))
      expect(first.send).toHaveBeenCalledTimes(3)
      expect(applyFirst).toHaveBeenCalledTimes(2)
      expect(applySameWindow).toHaveBeenCalledTimes(3)

      first.contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
      source.eventListener?.(chunk(9))
      expect(first.send).toHaveBeenCalledTimes(4)
      first.contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
      source.eventListener?.(chunk(12))
      expect(first.send).toHaveBeenCalledTimes(4)
      expect(second.send).toHaveBeenCalledTimes(4)
      expect(other.send).not.toHaveBeenCalled()
      expect(applyOther).not.toHaveBeenCalled()

      releaseSecond()
      source.eventListener?.(chunk(15))
      expect(second.send).toHaveBeenCalledTimes(4)
      source.eventListener?.({ type: 'connection-state', state: 'restored',
        evidence: { source: 'agentmux', observedAt: 1 } } satisfies AgentMuxClientEvent)
      expect(sessionEvents).toHaveBeenCalledOnce()
      // Run identity alone does not make process status a terminal-only event.
      source.eventListener?.({ type: 'process-state', run, state: 'running', pid: 42,
        evidence: { source: 'run-process', observedAt: 1, run } } satisfies AgentMuxClientEvent)
      expect(sessionEvents).toHaveBeenLastCalledWith(expect.objectContaining({
        hostId: 'local', event: expect.objectContaining({ type: 'process-state', run })
      }))
    } finally {
      releaseFirst()
      releaseSameWindow()
      releaseOther()
      releaseSemantic()
      first.disconnect()
      second.disconnect()
      other.disconnect()
    }
  })

  it('answers split Codex color queries only after Core publishes the ready Agent Session', async () => {
    const controller = await configuredController()
    controller.setTerminalViewColors({ foreground: '#ffffff', background: '#000000' })
    const client = runtimeFixture.FakeClient.instances[0]!
    const publish = (data: string, startByte: number) => client.eventListener?.({
      type: 'terminal-output',
      agentSessionId: 'agent-1',
      run: { runId: 'run-1' },
      data,
      evidence: {
        source: 'terminal-output',
        observedAt: _reshape_fixtureEpoch(0, 0, 1),
        run: { runId: 'run-1' },
        outputByteRange: {
          startByte,
          endByte: startByte + Buffer.byteLength(data)
        }
      }
    })

    publish('frame\x1b]10;?;', 0)
    publish('?\x1b\\', 12)
    await Promise.resolve()
    expect(client.writeAgent).not.toHaveBeenCalled()
    client.eventListener?.({
      type: 'agent-session',
      session: {
        kind: 'agent',
        agentSessionId: 'agent-1',
        providerId: 'codex',
        executorId: 'codex',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        run: { runId: 'run-1' },
        retiredRuns: [],

        createdAt: _reshape_fixtureEpoch(0, 0, 1),
        updatedAt: _reshape_fixtureEpoch(0, 0, 1)
      }
    })

    await vi.waitFor(() => {
      expect(client.writeAgent).toHaveBeenCalledWith(
        { agentSessionId: 'agent-1', expectedRun: { runId: 'run-1' }, source: 'terminal-protocol',
          data: '\x1b]10;rgb:ffff/ffff/ffff\x1b\\\x1b]11;rgb:0000/0000/0000\x1b\\' }
      )
    })
  })

  it.each(['contiguous', 'live-gap', 'replay-gap'] as const)(
    'answers color queries only across matching original byte ranges (%s)', async boundary => {
    const controller=await configuredController()
    controller.setTerminalViewColors({foreground:'#ffffff',background:'#000000'})
    const client=runtimeFixture.FakeClient.instances[0]!
    client.eventListener?.({type:'agent-session',session:{kind:'agent',agentSessionId:'agent-1',providerId:'codex',executorId:'codex',
      hostId:'local',workspacePath:_hygiene_fixturePath("repo"),run:{runId:'run-1'},retiredRuns:[],createdAt:_reshape_fixtureEpoch(0, 0, 1),updatedAt:_reshape_fixtureEpoch(0, 0, 1)}} satisfies AgentMuxClientEvent)
    const old='\x1b]11;?\x07ABC\x1b]10;'
    const afterByte=100+Buffer.byteLength(old)
    client.eventListener?.({type:'terminal-output',agentSessionId:'agent-1',run:{runId:'run-1'},data:old,dataBytes:Buffer.from(old),
      evidence:{source:'terminal-output',observedAt:_reshape_fixtureEpoch(0, 0, 1),outputByteRange:{startByte:100,endByte:afterByte}}} satisfies AgentMuxClientEvent)
    await vi.waitFor(()=>expect(client.writeAgent).toHaveBeenCalledExactlyOnceWith({ agentSessionId: 'agent-1', expectedRun: { runId: 'run-1' }, source: 'terminal-protocol', data: '\x1b]11;rgb:0000/0000/0000\x1b\\' }))
    client.writeAgent.mockClear()
    const gap = boundary === 'contiguous' ? 0 : 3
    const completion = '?\x07'
    const fresh = '\x1b]11;?\x07'
    const startByte = afterByte + gap
    const endByte = startByte + completion.length + fresh.length
    if (boundary === 'live-gap') {
      const data = completion + fresh
      client.eventListener?.({ type: 'terminal-output', agentSessionId: 'agent-1', run: { runId: 'run-1' },
        data, dataBytes: Buffer.from(data), evidence: { source: 'terminal-output',
          observedAt: _reshape_fixtureEpoch(0, 0, 2), outputByteRange: { startByte, endByte } } })
    } else {
      const first = gap ? '?' : old + '?'
      const firstByte = gap ? startByte : 100
      const beforeTerminator = firstByte + Buffer.byteLength(first)
      const suffix = '\x07' + fresh
      client.eventListener?.({ type: 'terminal-snapshot', agentSessionId: 'agent-1', afterByte,
        run: { runId: 'run-1', kind: 'agent', providerId: 'codex', executorId: 'codex', agentSessionId: 'agent-1',
          workspacePath: _hygiene_fixturePath("repo"), pid: 123, state: 'running', cols: 80, rows: 24,
          observedAt: _reshape_fixtureEpoch(0, 0, 2), latestOutputBytes: endByte, acceptedInputBytes: 0, nativeService: null },
        terminal: { type: 'basic-vt', checkpoint: { runId: 'run-1', throughByte: 100, resizeRevision: 0, size: { cols: 80, rows: 24 } },
          restoreBytes: Buffer.from('\x1b]10;?\x07'), resizes: [] },
        gap: gap ? { requestedAfterByte: afterByte, firstAvailableByte: startByte } : null, resizeRevision: 0,
        replay: [
          { type: 'data', runId: 'run-1', startByte: firstByte, endByte: beforeTerminator, data: first, dataBytes: Buffer.from(first) },
          { type: 'data', runId: 'run-1', startByte: beforeTerminator, endByte, data: suffix, dataBytes: Buffer.from(suffix) }
        ] } satisfies AgentMuxClientEvent)
    }
    const foreground = '\x1b]10;rgb:ffff/ffff/ffff\x1b\\'
    const background = '\x1b]11;rgb:0000/0000/0000\x1b\\'
    await vi.waitFor(() => expect(client.writeAgent).toHaveBeenCalled())
    expect(client.writeAgent.mock.calls.map(([input]) => input.data)).toEqual(
      boundary === 'contiguous' ? [foreground + background] : [background])
  })

  it('leaves Native color queries to their original Run through live output and reconnect', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const writes = vi.spyOn(controller, 'write')
    const session = { kind: 'agent', agentSessionId: 'agent-1', providerId: 'codex', executorId: 'codex',
      hostId: 'local', workspacePath: _hygiene_fixturePath("repo"), run: { runId: 'run-1' }, retiredRuns: [],
      createdAt: _reshape_fixtureEpoch(0, 0, 1), updatedAt: _reshape_fixtureEpoch(0, 0, 1) } as const
    client.eventListener?.({ type: 'agent-session', session })
    const data = '\x1b]10;?\x07'
    const dataBytes = Buffer.from(data)
    const profile = 'xterm_sixel_with_default_colors'
    const output = { type: 'terminal-output', agentSessionId: session.agentSessionId, run: session.run, data, dataBytes,
      evidence: { source: 'terminal-output', observedAt: session.createdAt, outputByteRange: { startByte: 0, endByte: data.length } } } as const
    client.eventListener?.({ ...output, terminalReplies: { profile, queryEndBytes: [], cancelBytes: [data.length - 1] } })
    client.eventListener?.({ type: 'terminal-snapshot', agentSessionId: session.agentSessionId, afterByte: data.length,
      run: { ...session.run, kind: 'agent', providerId: session.providerId, executorId: session.executorId,
        agentSessionId: session.agentSessionId, workspacePath: session.workspacePath, terminalReplyProfile: profile,
        pid: 123, state: 'running', cols: 80, rows: 24, observedAt: session.createdAt, latestOutputBytes: data.length * 2,
        acceptedInputBytes: 0, nativeService: null },
      terminal: { type: 'not-requested' }, gap: null, resizeRevision: 0,
      replay: [{ type: 'data', runId: session.run.runId, startByte: data.length, endByte: data.length * 2, data, dataBytes }] })
    const other = { ...session, agentSessionId: 'agent-2', run: { runId: 'run-2' } }
    client.eventListener?.({ type: 'agent-session', session: other })
    client.eventListener?.({ ...output, run: other.run, agentSessionId: other.agentSessionId,
      terminalReplies: { profile: 'xterm_sixel_identity', queryEndBytes: [] } })
    await vi.waitFor(() => expect(client.writeAgent).toHaveBeenCalledWith(expect.objectContaining({ expectedRun: other.run })))
    expect(writes).toHaveBeenCalledTimes(1)
  })

  it('shares one retained Run Attachment across concurrent Desktop View leases', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const attachTerminal = client.attachTerminal.getMockImplementation()!
    client.attachTerminal.mockImplementationOnce(async (runId) => {
      const attached = await attachTerminal(runId)
      return { ...attached, run: { ...attached.run, cols: 132, rows: 45 } }
    })
    const readRunReplay = client.readRunReplay.getMockImplementation()!
    client.readRunReplay.mockImplementationOnce(async (run) => {
      const attached = await readRunReplay(run)
      return { ...attached, run: { ...attached.run, cols: null, rows: null } }
    })
    const renderer = webContentsFixture()
    const detachRenderer = controller.attach(renderer)
    client.runtimeProjection.mockResolvedValue({
      hostId: 'local',
      subjects: [{
        subjectId: 'terminal:local:run-1',
        kind: 'terminal',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        run: {
          runId: 'run-1',
          kind: 'terminal',
          providerId: null,
          executorId: null,
          agentSessionId: null,
          workspacePath: _hygiene_fixturePath("repo"),
          pid: 42,
          state: 'running',
          cols: 80,
          rows: 24,
          observedAt: _reshape_fixtureEpoch(0, 0, 1),
          latestOutputBytes: 12,
          acceptedInputBytes: 4
        }
      }]
    })
    const control: SessionControl = {
      kind: 'terminal',
      hostId: 'local',
      runId: 'run-1',
      run: { runId: 'run-1' }
    }

    const [first, second] = await Promise.all([
      controller.attachSession(renderer.id, control, 0, localConfig),
      controller.attachSession(renderer.id, control, 8, localConfig)
    ])

    expect(first.attachmentId).not.toBe(second.attachmentId)
    expect(first.currentSize).toEqual({ cols: 132, rows: 45 })
    expect(second.currentSize).toBeNull()
    expect(client.attachTerminal).toHaveBeenCalledOnce()
    expect(client.readRunReplay).toHaveBeenCalledWith(control.run, 8, 'terminal')
    expect(controller.resourceOwnerCounts()).toEqual({
      sessionAttachmentOwners: 1,
      sessionAttachmentLeases: 2
    })

    await controller.detachSession(renderer.id, first.attachmentId)
    expect(client.releaseRunAttachment).not.toHaveBeenCalled()
    expect(controller.resourceOwnerCounts()).toEqual({
      sessionAttachmentOwners: 1,
      sessionAttachmentLeases: 1
    })
    client.releaseRunAttachment.mockRejectedValueOnce(new Error('release interrupted'))
    await expect(controller.detachSession(renderer.id, second.attachmentId)).rejects.toThrow('release interrupted')
    expect(controller.resourceOwnerCounts()).toEqual({
      sessionAttachmentOwners: 1,
      sessionAttachmentLeases: 1
    })

    await controller.detachSession(renderer.id, second.attachmentId)
    expect(controller.resourceOwnerCounts()).toEqual({
      sessionAttachmentOwners: 0,
      sessionAttachmentLeases: 0
    })

    const third = await controller.attachSession(renderer.id, control, 12, localConfig)
    expect(client.attachTerminal).toHaveBeenCalledTimes(2)
    expect(client.readRunReplay).toHaveBeenCalledOnce()
    await controller.detachSession(renderer.id, third.attachmentId)
    expect(client.releaseRunAttachment).toHaveBeenCalledTimes(3)
    expect(client.releaseRunAttachment).toHaveBeenCalledWith(expect.objectContaining(control.run))
    expect(controller.resourceOwnerCounts()).toEqual({
      sessionAttachmentOwners: 0,
      sessionAttachmentLeases: 0
    })
    detachRenderer()
  })

  it.each([1024, 256 * 1024])('sends terminal replay bytes once across attach, refresh, retained reads and reconnect (%i bytes)', async length => {
    const controller = await configuredController(), client = runtimeFixture.FakeClient.instances[0]!
    const control: SessionControl = { kind: 'terminal', hostId: 'local', runId: 'run-1', run: { runId: 'run-1' } }
    const initial = await client.attachTerminal.getMockImplementation()!(control.runId)
    const snapshot = { ...initial, run: { ...initial.run, nativeService: null },
      terminal: { type: 'unknown', reason: 'origin_unknown' } as const, resizeRevision: 2 }
    const bytes = new TextEncoder().encode('中\x1b[5n' + 'x'.repeat(length - 7))
    const decoder = new TextDecoder()
    snapshot.run.latestOutputBytes = bytes.byteLength
    snapshot.replay = [0, 1, 5].map((startByte, index) => {
      const dataBytes = bytes.subarray(startByte, [1, 5, length][index])
      return { type: 'data', runId: control.runId, startByte, endByte: startByte + dataBytes.length,
        dataBytes, data: decoder.decode(dataBytes, { stream: true }),
        terminalReplies: { profile: 'native_dsr_da', queryEndBytes: index === 2 ? [7] : [] } }
    })
    client.runtimeProjection.mockResolvedValue({ hostId: 'local', subjects: [{ subjectId: 'terminal:local:run-1', kind: 'terminal',
      hostId: 'local', workspacePath: snapshot.run.workspacePath, run: snapshot.run }] })
    client.attachTerminal.mockResolvedValue(snapshot)
    client.readRunReplay.mockResolvedValue(snapshot)
    const renderer = webContentsFixture()
    const detach = controller.attach(renderer)
    controller.setTerminalEventDemand(renderer, control.hostId, control.runId, true)
    try {
      const attached = await controller.attachSession(17, control, 0, localConfig)
      const refreshed = await controller.refreshSessionAttachment(17, control, attached.attachmentId, 0, localConfig)
      const retained = await controller.readSessionReplay(17, attached.attachmentId, 0)
      expect(refreshed.attachmentId).toBe(attached.attachmentId)
      const restored = { type: 'terminal-snapshot', afterByte: 5, ...snapshot } satisfies AgentMuxClientEvent
      client.eventListener?.(restored)
      await controller.detachSession(17, attached.attachmentId)
      const publication: RuntimeEvent = vi.mocked(renderer.send).mock.calls.at(-1)?.[1]
      const { replay: _replay, ...facts } = restored
      expect(publication).toMatchObject({ type: 'core', hostId: 'local', event: facts })
      if (publication.event.type !== 'terminal-snapshot') throw Error('Missing reconnect snapshot')
      for (const { replay } of [attached, refreshed, retained, publication.event]) {
        const payload = serialize(replay)
        expect(payload.length).toBeLessThan(length + 512)
        const received = deserialize(payload)
        expect(received).toHaveLength(3)
        for (const [index, chunk] of replay.entries()) {
          const { data: _text, dataBytes, ...original } = snapshot.replay[index]!
          expect(chunk.dataBytes).toBe(dataBytes)
          const { dataBytes: delivered, ...metadata } = received[index]
          expect(metadata).toEqual(original)
          expect(Buffer.compare(delivered, dataBytes)).toBe(0)
        }
      }
      expect(snapshot.replay.map(item => item.data).join('')).toBe(new TextDecoder().decode(bytes))
    } finally { detach(); await controller.dispose() }
  })

  it('coalesces actual shared observation refresh and preserves both Region leases and exact Run identity', async () => {
    const controller = await configuredController(), client = runtimeFixture.FakeClient.instances[0]!
    const control: SessionControl = { kind: 'terminal', hostId: 'local', runId: 'run-1', run: { runId: 'run-1' } }
    const snapshot = await client.attachTerminal.getMockImplementation()!('run-1')
    client.runtimeProjection.mockResolvedValue({ hostId: 'local', subjects: [{ subjectId: 'terminal:local:run-1', kind: 'terminal',
      hostId: 'local', workspacePath: _hygiene_fixturePath("repo"), run: snapshot.run }] })
    const a = await controller.attachSession(17, control, 0, localConfig)
    const b = await controller.attachSession(19, control, 12, localConfig)
    const pending = deferred<typeof snapshot>()
    client.refreshRunAttachment.mockReturnValueOnce(pending.promise)
    const first = controller.refreshSessionAttachment(17, control, a.attachmentId, 0, localConfig)
    const second = controller.refreshSessionAttachment(19, control, b.attachmentId, 3, localConfig)
    const joining = controller.refreshSessionAttachment(23, control, null, 0, localConfig)
    const reading = { kind: 'terminal-read', position: {
      seedId: '00000000-0000-4000-8000-000000000001', throughByte: 12, resizeRevision: 1
    } }
    const expired = new Error('Original cut expired')
    client.readRunReplay.mockResolvedValueOnce(snapshot).mockRejectedValueOnce(expired)
    const retried = expect(controller.refreshSessionAttachment(29, control, null, 0, localConfig, reading)).rejects.toBe(expired)
    await vi.waitFor(() => expect(client.refreshRunAttachment).toHaveBeenCalledExactlyOnceWith(control.run, 0, 'terminal'))
    expect(client.readRunReplay).toHaveBeenCalledOnce()
    expect(client.releaseRunAttachment).not.toHaveBeenCalled()
    expect(controller.resourceOwnerCounts()).toEqual({ sessionAttachmentOwners: 1, sessionAttachmentLeases: 2 })
    pending.resolve(snapshot)
    const [left, right, joined] = await Promise.all([first, second, joining])
    await retried
    expect(client.refreshRunAttachment).toHaveBeenCalledOnce()
    expect(client.readRunReplay).toHaveBeenNthCalledWith(2, control.run, 3, 'terminal')
    expect(client.readRunReplay).toHaveBeenLastCalledWith(control.run, 0, reading)
    expect([left.attachmentId, right.attachmentId]).toEqual([a.attachmentId, b.attachmentId])
    expect(new Set([a.attachmentId, b.attachmentId, joined.attachmentId]).size).toBe(3)
    expect([left, right, joined].map(result => result.session.control)).toEqual([control, control, control])
    expect(controller.resourceOwnerCounts()).toEqual({ sessionAttachmentOwners: 1, sessionAttachmentLeases: 3 })
    await expect(controller.refreshSessionAttachment(99, control, a.attachmentId, 12, localConfig)).rejects.toThrow('exact Session')
    await controller.detachSession(17, a.attachmentId)
    await controller.detachSession(23, joined.attachmentId)
    expect(client.releaseRunAttachment).not.toHaveBeenCalled()
    await controller.detachSession(19, b.attachmentId)
    expect(client.releaseRunAttachment).toHaveBeenCalledExactlyOnceWith(control.run)
    await controller.dispose()
  })

  it('reads retained history independently for two Attachments on the same Run', async () => {
    const controller = await configuredController(), client = runtimeFixture.FakeClient.instances[0]!
    const control: SessionControl = { kind: 'terminal', hostId: 'local', runId: 'run-1', run: { runId: 'run-1' } }
    const snapshot = await client.attachTerminal.getMockImplementation()!(control.runId)
    client.runtimeProjection.mockResolvedValue({ hostId: 'local', subjects: [{ subjectId: 'terminal:local:run-1', kind: 'terminal',
      hostId: 'local', workspacePath: snapshot.run.workspacePath, run: snapshot.run }] })
    const a = await controller.attachSession(17, control, 0, localConfig)
    const b = await controller.attachSession(19, control, 0, localConfig)
    const pending = deferred<typeof snapshot>()
    client.readRunReplay.mockReturnValueOnce(pending.promise)
    const first = controller.readSessionReplay(17, a.attachmentId, 3)
    try {
      await vi.waitFor(() => expect(client.readRunReplay).toHaveBeenCalledWith(control.run, 3))
      const second = await controller.readSessionReplay(19, b.attachmentId, 7).catch(error => ({ error: String(error) }))
      expect(second).toHaveProperty('replay')
      expect(client.readRunReplay).toHaveBeenCalledWith(control.run, 7)
      await expect(controller.readSessionReplay(17, a.attachmentId, 9)).rejects.toThrow('still pending')
    } finally { pending.resolve(snapshot); await first; await controller.dispose() }
  })

  it('failed observation refresh retains the existing lease and rejects a different-Run reply without restarting', async () => {
    const controller = await configuredController(), client = runtimeFixture.FakeClient.instances[0]!
    const control: SessionControl = { kind: 'terminal', hostId: 'local', runId: 'run-1', run: { runId: 'run-1' } }
    const snapshot = await client.attachTerminal.getMockImplementation()!('run-1')
    client.runtimeProjection.mockResolvedValue({ hostId: 'local', subjects: [{ subjectId: 'terminal:local:run-1', kind: 'terminal',
      hostId: 'local', workspacePath: _hygiene_fixturePath("repo"), run: snapshot.run }] })
    const lease = await controller.attachSession(17, control, 0, localConfig)
    const observation = { type: 'attachment-state', run: control.run, afterByte: 12,
      evidence: { source: 'terminal-output', observedAt: 2 } }
    client.eventListener?.({ ...observation, state: 'unavailable', diagnostic: { code: 'ECONNRESET', message: 'stream closed' } })
    client.refreshRunAttachment.mockRejectedValueOnce(new Error('Native observation stopped'))
      .mockRejectedValueOnce(new Error('Original stream still unavailable'))
    const first = controller.refreshSessionAttachment(17, control, lease.attachmentId, 12, localConfig)
    const reading = { kind: 'terminal-read' }
    const retry = controller.refreshSessionAttachment(19, control, null, 0, localConfig, reading)
    await Promise.all([
      expect(first).rejects.toThrow('Native observation stopped'),
      expect(retry).rejects.toThrow('Original stream still unavailable')
    ])
    expect(client.refreshRunAttachment).toHaveBeenLastCalledWith(control.run, 0, reading)
    expect(client.readRunReplay).not.toHaveBeenCalled()
    expect(controller.resourceOwnerCounts()).toEqual({ sessionAttachmentOwners: 1, sessionAttachmentLeases: 1 })
    client.eventListener?.({ ...observation, state: 'restored' })
    const joined = await controller.refreshSessionAttachment(19, control, null, 0, localConfig, reading)
    expect(client.readRunReplay).toHaveBeenCalledExactlyOnceWith(control.run, 0, reading)
    await controller.detachSession(19, joined.attachmentId)
    client.refreshRunAttachment.mockResolvedValueOnce({ ...snapshot, run: { ...snapshot.run, runId: 'different-run' } })
    await expect(controller.refreshSessionAttachment(17, control, lease.attachmentId, 12, localConfig)).rejects.toThrow('exact Run')
    expect(controller.resourceOwnerCounts()).toEqual({ sessionAttachmentOwners: 1, sessionAttachmentLeases: 1 })
    expect(client.releaseRunAttachment).not.toHaveBeenCalled()
    expect(client.attachTerminal).toHaveBeenCalledOnce()
    await controller.detachSession(17, lease.attachmentId); await controller.dispose()
  })

  it('serializes Attachment-owned resize with exact-Run Stop and revokes late viewport work', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const renderer = webContentsFixture()
    const detachRenderer = controller.attach(renderer)
    const control: SessionControl = {
      kind: 'terminal',
      hostId: 'local',
      runId: 'run-1',
      run: { runId: 'run-1' }
    }
    client.runtimeProjection.mockResolvedValue({
      hostId: 'local',
      subjects: [{
        subjectId: 'terminal:local:run-1',
        kind: 'terminal',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        run: {
          runId: 'run-1', kind: 'terminal', providerId: null, executorId: null, agentSessionId: null,
          workspacePath: _hygiene_fixturePath("repo"), pid: 42, state: 'running', cols: 80, rows: 24,
          observedAt: _reshape_fixtureEpoch(0, 0, 1), latestOutputBytes: 12, acceptedInputBytes: 4
        }
      }]
    })
    const attachment = await controller.attachSession(renderer.id, control, 0, localConfig)
    await expect(controller.resizeSessionAttachment(
      renderer.id + 1,
      attachment.attachmentId,
      100,
      30
    )).rejects.toThrow('different Desktop client')

    const resizeEntered = deferred<void>()
    const releaseResize = deferred<void>()
    client.resizeTerminal.mockImplementationOnce(async (run, cols, rows) => {
      resizeEntered.resolve()
      await releaseResize.promise
      return { runId: run.runId, cols, rows }
    })
    const resize = controller.resizeSessionAttachment(
      renderer.id,
      attachment.attachmentId,
      120,
      40
    )
    await resizeEntered.promise
    const stop = controller.stopSession(control)
    await Promise.resolve()
    expect(client.stopTerminal).not.toHaveBeenCalled()

    releaseResize.resolve()
    await Promise.all([resize, stop])
    expect(client.resizeTerminal).toHaveBeenCalledOnce()
    expect(client.resizeTerminal).toHaveBeenCalledWith(control.run, 120, 40)
    expect(client.stopTerminal).toHaveBeenCalledWith(control.run)
    expect(controller.resourceOwnerCounts()).toEqual({
      sessionAttachmentOwners: 0,
      sessionAttachmentLeases: 0
    })

    await expect(controller.resizeSessionAttachment(
      renderer.id,
      attachment.attachmentId,
      140,
      50
    )).resolves.toBeNull()
    expect(client.resizeTerminal).toHaveBeenCalledOnce()
    detachRenderer()
  })

  it('projects an attached terminal from its exact Run without a global Runtime projection', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const renderer = webContentsFixture()
    const detachRenderer = controller.attach(renderer)
    const control: SessionControl = {
      kind: 'terminal',
      hostId: 'local',
      runId: 'run-1',
      run: { runId: 'run-1' }
    }
    const run = {
      runId: 'run-1',
      kind: 'terminal' as const,
      providerId: null,
      executorId: null,
      agentSessionId: null,
      workspacePath: _hygiene_fixturePath("repo"),
      pid: 42,
      state: 'running' as const,
      cols: 80,
      rows: 24,
      observedAt: _reshape_fixtureEpoch(0, 0, 1),
      latestOutputBytes: 12,
      acceptedInputBytes: 4
    }
    client.runtimeSubject.mockResolvedValueOnce({
      subjectId: 'terminal:local:run-1',
      kind: 'terminal',
      hostId: 'local',
      workspacePath: _hygiene_fixturePath("repo"),
      run
    })
    client.runtimeProjection.mockRejectedValueOnce(new Error('attach must not enumerate Runtime subjects'))

    const attachment = await controller.attachSession(renderer.id, control, 0, localConfig)

    expect(attachment.session).toMatchObject({ id: 'run-1', kind: 'terminal' })
    expect(client.runtimeSubject).toHaveBeenCalledWith(
      { kind: 'terminal-run', runId: 'run-1' },
      expect.objectContaining({ runId: 'run-1' })
    )
    expect(client.runtimeProjection).not.toHaveBeenCalled()
    await controller.detachSession(renderer.id, attachment.attachmentId)
    detachRenderer()
  })

  /**
   * 「经常出现 session 关不掉」的下半场。
   *
   * 上半场（session-stop-timeout.ts）给等待加了上限，到点如实失败，并告诉用户「再关一次」。
   * 但那句话当时是走不通的：停止和 resize/attach/detach 一起排在同一条按 Session 串行的队上，
   * 一次没回执的停止会让那一格队列永远不前进——用户照提示再点一次，第二次卡在队尾，
   * `stopTerminal` 一次都不会被再调到。我们给出的恢复动作必须从当前状态真的走得通。
   *
   * 队列保护的是「改附着状态」的操作不能互相穿插。停止不属于这一族：它是终局动作，同一个 run
   * 停两次对 Runtime 是幂等的，没有需要被上一步保护的中间态；反过来它必须能插队，因为卡住队首
   * 的往往正是它自己。
   */
  it('lets a second Stop reach the Runtime while the first one is still unanswered', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const renderer = webContentsFixture()
    const detachRenderer = controller.attach(renderer)
    const control: SessionControl = {
      kind: 'terminal',
      hostId: 'local',
      runId: 'run-1',
      run: { runId: 'run-1' }
    }
    client.runtimeProjection.mockResolvedValue({
      hostId: 'local',
      subjects: [{
        subjectId: 'terminal:local:run-1',
        kind: 'terminal',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        run: {
          runId: 'run-1', kind: 'terminal', providerId: null, executorId: null, agentSessionId: null,
          workspacePath: _hygiene_fixturePath("repo"), pid: 42, state: 'running', cols: 80, rows: 24,
          observedAt: _reshape_fixtureEpoch(0, 0, 1), latestOutputBytes: 12, acceptedInputBytes: 4
        }
      }]
    })
    await controller.attachSession(renderer.id, control, 0, localConfig)

    // daemon 收下了停止帧却没回执——这个 await 永不结束。
    const stopEntered = deferred<void>()
    const wedged = deferred<void>()
    client.stopTerminal.mockImplementationOnce(async () => {
      stopEntered.resolve()
      await wedged.promise
    })
    const first = controller.stopSession(control)
    await stopEntered.promise
    expect(client.stopTerminal).toHaveBeenCalledTimes(1)

    // 用户等不到回音，按提示又点了一次关闭。
    const second = controller.stopSession(control)
    await second
    expect(
      client.stopTerminal,
      '第二次关闭没到达 Runtime——它卡在队尾，而我们的文案正让用户去做这个动作'
    ).toHaveBeenCalledTimes(2)

    wedged.resolve()
    await first
    detachRenderer()
  })

  it('revokes a late Attachment resize that queues behind an in-flight Stop', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const renderer = webContentsFixture()
    const detachRenderer = controller.attach(renderer)
    const control: SessionControl = {
      kind: 'terminal',
      hostId: 'local',
      runId: 'run-1',
      run: { runId: 'run-1' }
    }
    client.runtimeProjection.mockResolvedValue({
      hostId: 'local',
      subjects: [{
        subjectId: 'terminal:local:run-1',
        kind: 'terminal',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        run: {
          runId: 'run-1', kind: 'terminal', providerId: null, executorId: null, agentSessionId: null,
          workspacePath: _hygiene_fixturePath("repo"), pid: 42, state: 'running', cols: 80, rows: 24,
          observedAt: _reshape_fixtureEpoch(0, 0, 1), latestOutputBytes: 12, acceptedInputBytes: 4
        }
      }]
    })
    const attachment = await controller.attachSession(renderer.id, control, 0, localConfig)
    const stopEntered = deferred<void>()
    const releaseStop = deferred<void>()
    client.stopTerminal.mockImplementationOnce(async () => {
      stopEntered.resolve()
      await releaseStop.promise
    })

    const stop = controller.stopSession(control)
    await stopEntered.promise
    const resize = controller.resizeSessionAttachment(
      renderer.id,
      attachment.attachmentId,
      120,
      40
    )
    await Promise.resolve()
    expect(client.resizeTerminal).not.toHaveBeenCalled()

    releaseStop.resolve()
    await Promise.all([stop, resize])
    expect(client.resizeTerminal).not.toHaveBeenCalled()
    expect(controller.resourceOwnerCounts()).toEqual({
      sessionAttachmentOwners: 0,
      sessionAttachmentLeases: 0
    })
    detachRenderer()
  })

  /**
   * resize 有两条臂，而在此之前只有 terminal 那条被执行过。
   *
   * `resizeSessionAttachment` 按 `owner.control.kind` 分岔：agent 走
   * `resizeAgent(agentSessionId, run, cols, rows)`，terminal 走 `resizeTerminal(run, cols, rows)`。
   * 本文件里四个 `resizeSessionAttachment` 调用点全部喂 `kind:'terminal'`；`resizeAgent` 这个
   * fixture 早就定义好了，却从未出现在任何断言里。实测过：把 agent 那条臂的两个实参对调成
   * `(…, rows, cols)`，本文件 47 条全绿。
   *
   * 这条臂恰好是本应用最主要的用法——每一个 codex / claude-code agent 终端的每一次 resize。
   * 转置之后 PTY 按错几何重绘：换行位置全错、diff 视图花屏、状态栏跑到不该在的列。
   *
   * 判据必须同时否掉 terminal 那条：`resizeAgent` 内部会转发给 `resizeTerminal`，所以只断言
   * 「resizeTerminal 收到了 cols/rows」在两条臂上都成立，分不出走的是哪一条。
   */
  it('resize 一个 Agent 附着时走 agent 那条臂，且 cols/rows 不许对调', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const renderer = webContentsFixture()
    const detachRenderer = controller.attach(renderer)
    const status = agentStatusFixture()
    const control: SessionControl = {
      kind: 'agent',
      hostId: 'local',
      agentSessionId: 'agent-1',
      run: { runId: 'run-1' }
    }
    client.reattachAgent.mockResolvedValueOnce({
      session: status.session,
      attachment: {
        run: { ...status.run, state: 'running' as const },
        replay: [],
        gap: null
      }
    })
    client.runtimeProjection.mockResolvedValue({
      hostId: 'local',
      subjects: [{
        subjectId: 'agent:local:agent-1',
        kind: 'agent',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        providerId: status.session.providerId,
        executorId: status.session.executorId,
        agentSession: status.session,
        run: { ...status.run, state: 'running' as const }
      }]
    })

    const attachment = await controller.attachSession(renderer.id, control, 0, {
      ...localConfig,
      executors: {
        review: {
          label: 'Review Codex',
          providerId: 'codex',
          command: 'codex',
          args: [],
          env: {},
          injectAgentMuxGuide: true
        }
      }
    })
    await controller.resizeSessionAttachment(renderer.id, attachment.attachmentId, 120, 40)

    // 顺序写死：Core 的签名是 (agentSessionId, expectedRun, cols, rows)，对调即转置 PTY。
    expect(client.resizeAgent).toHaveBeenCalledOnce()
    expect(client.resizeAgent).toHaveBeenCalledWith('agent-1', control.run, 120, 40)
    // 分岔的另一半：agent 路上不许直接走 terminal 那条臂（resizeAgent 自己会去转发）。
    expect(client.resizeTerminal).not.toHaveBeenCalled()
    detachRenderer()
  })

  it('rolls back an in-flight attach when its Renderer generation disappears', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const renderer = webContentsFixture()
    const detachRenderer = controller.attach(renderer)
    const control: SessionControl = {
      kind: 'terminal',
      hostId: 'local',
      runId: 'run-1',
      run: { runId: 'run-1' }
    }
    client.runtimeProjection.mockResolvedValue({
      hostId: 'local',
      subjects: [{
        subjectId: 'terminal:local:run-1',
        kind: 'terminal',
        hostId: 'local',
        workspacePath: _hygiene_fixturePath("repo"),
        run: {
          runId: 'run-1', kind: 'terminal', providerId: null, executorId: null, agentSessionId: null,
          workspacePath: _hygiene_fixturePath("repo"), pid: 42, state: 'running', cols: 80, rows: 24,
          observedAt: _reshape_fixtureEpoch(0, 0, 1), latestOutputBytes: 12, acceptedInputBytes: 4
        }
      }]
    })
    const pending = deferred<Awaited<ReturnType<typeof client.attachTerminal>>>()
    client.attachTerminal.mockImplementationOnce(async () => await pending.promise)

    const attaching = controller.attachSession(renderer.id, control, 0, localConfig)
    renderer.emit('render-process-gone')
    pending.resolve({
      run: {
        runId: 'run-1', kind: 'terminal', providerId: null, executorId: null, agentSessionId: null,
        workspacePath: _hygiene_fixturePath("repo"), pid: 42, state: 'running', cols: 80, rows: 24,
        observedAt: _reshape_fixtureEpoch(0, 0, 1), latestOutputBytes: 12, acceptedInputBytes: 4
      },
      replay: [],
      gap: null
    })

    await expect(attaching).rejects.toThrow('Renderer changed')
    expect(client.releaseRunAttachment).toHaveBeenCalledWith(expect.objectContaining(control.run))
    detachRenderer()
  })

  it('releases the actual attached Run when Agent control is stale after resume', async () => {
    const controller = await configuredController()
    const client = runtimeFixture.FakeClient.instances[0]!
    const control: SessionControl = {
      kind: 'agent',
      hostId: 'local',
      agentSessionId: 'agent-1',
      run: { runId: 'old-run' }
    }
    client.reattachAgent.mockResolvedValueOnce({
      session: { agentSessionId: 'agent-1' },
      attachment: {
        run: {
          runId: 'new-run', kind: 'agent', providerId: 'codex', executorId: 'codex', agentSessionId: 'agent-1',
          workspacePath: _hygiene_fixturePath("repo"), pid: 42, state: 'running', cols: 80, rows: 24,
          observedAt: _reshape_fixtureEpoch(0, 0, 1), latestOutputBytes: 12, acceptedInputBytes: 4
        },
        replay: [],
        gap: null
      }
    })

    await expect(controller.attachSession(17, control, 0, localConfig)).rejects.toThrow(
      'exact Run Attachment'
    )
    expect(client.releaseRunAttachment).toHaveBeenCalledWith(expect.objectContaining({ runId: 'new-run' }))
  })

  /**
   * 资源采样的 pid 从哪来，以及退出时谁把它关掉。
   *
   * 这两条都不会自己变红：pid 来源接错了，面板只是显示不出数；退出时漏掉 dispose，
   * 采样定时器在应用关掉之后还在起 `ps`——用户看不到，测试也看不到。
   */
  describe('资源采样的接线', () => {
    const TABLE = `  PID  PPID    RSS  %CPU\n 4242     1  10000   5.0`

    function sampledController(): { controller: RuntimeController; sampler: ProcessResourceSampler } {
      // 注入假的 `ps`：真实进程会让断言依赖机器当时的负载。
      const sampler = new ProcessResourceSampler(
        async () => TABLE,
        () => 1_000_000,
        () => []
      )
      const controller = new RuntimeController(store, localRuntimeConnector, undefined, sampler)
      return { controller, sampler }
    }

    /** 经由共享采样订阅读一帧——Toolkit 与公开 Metricsport 使用同一 sampler。 */
    async function runsInOneFrame(sampler: ProcessResourceSampler): Promise<string[]> {
      let frame: ResourceSample | undefined
      const stop = sampler.subscribe(snapshot => { frame = snapshot })
      try {
        await vi.waitFor(() => expect(frame?.processObservedAt).toBe(1_000_000))
        return frame!.runs.map(run => run.runId)
      } finally { stop() }
    }

    const processState = (runId: string, state: string, pid: number | null) => ({
      type: 'process-state' as const,
      state,
      run: { runId },
      pid
    })

    it('pid 取自 Core 已经在报的 process-state，不另建一份台账', async () => {
      const { controller, sampler } = sampledController()
      controller.commit(await controller.prepare(localConfig))
      const client = runtimeFixture.FakeClient.instances.at(-1)!

      client.eventListener?.(processState('run-a', 'running', 4242))
      // 事件里带着 pid，采样器就该认得这个 run；认不得说明接线断了或接到了别处。
      expect(await runsInOneFrame(sampler)).toContain('run-a')
      await controller.dispose()
    })

    it('run 结束就不再为它采样——退出的进程留在表里会一直报不可用', async () => {
      const { controller, sampler } = sampledController()
      controller.commit(await controller.prepare(localConfig))
      const client = runtimeFixture.FakeClient.instances.at(-1)!

      client.eventListener?.(processState('run-a', 'running', 4242))
      client.eventListener?.(processState('run-a', 'exited', 4242))
      expect(await runsInOneFrame(sampler)).not.toContain('run-a')
      await controller.dispose()
    })

    it('run-removed 同样注销——两条路径都要走到，只堵一条等于没堵', async () => {
      const { controller, sampler } = sampledController()
      controller.commit(await controller.prepare(localConfig))
      const client = runtimeFixture.FakeClient.instances.at(-1)!

      client.eventListener?.(processState('run-a', 'running', 4242))
      client.eventListener?.({ type: 'run-removed', run: { runId: 'run-a' } })
      expect(await runsInOneFrame(sampler)).not.toContain('run-a')
      await controller.dispose()
    })

    it('controller dispose 会把采样器一并关掉，不留后台采样', async () => {
      const { controller, sampler } = sampledController()
      controller.commit(await controller.prepare(localConfig))
      const disposeSampler = vi.spyOn(sampler, 'dispose')
      await controller.dispose()
      // 漏掉这一步，应用退出后采样定时器还在跑，且没有任何别的断言够得着它。
      expect(disposeSampler).toHaveBeenCalledOnce()
    })
  })
})


it('forwards owner geometry to the attached Renderer without requesting another resize', async () => {
  const controller = await configuredController()
  const client = runtimeFixture.FakeClient.instances.at(-1)!
  const renderer = webContentsFixture()
  const release = controller.attach(renderer)
  controller.setTerminalEventDemand(renderer, 'local', 'run-1', true)
  const geometry = { type: 'terminal-resized', run: { runId: 'run-1' }, cols: 132, rows: 45 }
  client.eventListener?.(geometry)
  expect(renderer.send).toHaveBeenCalledWith('agentmux:session-event', {
    type: 'core', hostId: 'local', event: geometry
  })
  expect(client.resizeAgent).not.toHaveBeenCalled()
  expect(client.resizeTerminal).not.toHaveBeenCalled()
  release()
  await controller.dispose()
})

// Recovery is owned by Core continuity; Topic directory metadata never sits on its path.
it('short Mote recovery never reads its Topic directory or scans the library', async () => {
  const scratch: import('../src/shared/contracts').WorkspaceRecord={id:SCRATCH_WORKSPACE_ID,hostId:'local',path:_hygiene_fixturePath("private/wiki-recovery/scratch"),name:'Topics',kind:'folder'}
  const config: AppConfig={...localConfig,workspaces:[scratch],executors:{review:{id:'review',kind:'agent',providerId:'codex',label:'Review',command:'codex',args:[],env:{}}}}
  const topics=new ScratchTopics(),read=vi.spyOn(topics,'readForDirectory').mockImplementation(()=>new Promise(()=>{}))
  const list=vi.spyOn(topics,'list').mockRejectedValue(new Error('Must never scan library'))
  const controller=new RuntimeController(store,localRuntimeConnector,topics);controller.commit(await controller.prepare(config))
  const client=runtimeFixture.FakeClient.instances.at(-1)!,stored={...client.agentSession(),workspacePath:_hygiene_fixturePath("private/wiki-recovery/motes/0123456789abcdef")}
  client.agentSession.mockReturnValue(stored)
  client.ensureAgentContinuity.mockResolvedValue({kind:'reattachable',session:stored,run:stored.run})
  client.runtimeProjection.mockResolvedValue({hostId:'local',subjects:[{subjectId:'agent:local:agent-1',kind:'agent',hostId:'local',workspacePath:stored.workspacePath,providerId:'codex',executorId:'review',agentSession:stored,run:{runId:'run-1',kind:'agent',providerId:'codex',executorId:'review',agentSessionId:'agent-1',workspacePath:stored.workspacePath,pid:42,state:'running',cols:80,rows:24,observedAt:_reshape_fixtureEpoch(0, 0, 1),latestOutputBytes:0,acceptedInputBytes:0}}]})
  const began=Date.now(),result=await controller.recoverSession({kind:'agent',hostId:'local',agentSessionId:'agent-1',run:stored.run},config)
  expect(Date.now()-began).toBeLessThan(1000);expect(result).toMatchObject({kind:'reattachable',session:{id:'agent-1',processState:'running'}})
  expect(client.ensureAgentContinuity).toHaveBeenCalledOnce();expect(read).not.toHaveBeenCalled();expect(list).not.toHaveBeenCalled()
  await controller.dispose();vi.restoreAllMocks()
})


describe('tool execution Desktop boundary', () => {
  beforeEach(() => {
    runtimeFixture.FakeClient.instances.length = 0
    runtimeFixture.FakeClient.failNextConnect = false
    runtimeFixture.FakeClient.initializeNext = undefined
    runtimeFixture.createdHosts.length = 0
    vi.clearAllMocks()
  })

  async function fixture(agentHostId = 'local') {
    const resourceHostId = agentHostId === 'local' ? 'remote' : 'local'
    const launch = { id: 'agent-workspace', hostId: agentHostId, path: _hygiene_fixturePath('agent-workspace'), label: 'Agent' }
    const resource = { id: 'tool-workspace', hostId: resourceHostId, path: _hygiene_fixturePath('tool-workspace'), label: 'Tools' }
    const config: AppConfig = { ...localConfig, hosts: [...localConfig.hosts, remoteHost], workspaces: [launch, resource],
      executors: { review: { label: 'Same name in App namespace', providerId: 'claude', command: 'wrong-app-command', args: [], env: {}, injectAgentMuxGuide: false } } }
    const controller = new RuntimeController(store, localRuntimeConnector)
    controller.commit(await controller.prepare(config))
    const clients = Object.fromEntries(['local', 'remote'].map((hostId, index) => {
      const client = runtimeFixture.FakeClient.instances[index]!
      return [hostId, Object.assign(client, {
        listHostExecutors: vi.fn(async () => ({ runtimeId: `${hostId}-runtime`, executors: [{ executorId: 'review', providerId: 'codex', configRevision: `${hostId}-revision` }] })),
        agentCreationAuthority: vi.fn(async () => ({ runtimeId: `${hostId}-runtime` })),
        resolveAgentCreationSessionId: vi.fn(async () => 'original-agent'),
        createHostAgentWithDelivery: vi.fn(async () => { throw new Error('unbound creation') })
      })]
    }))
    const request = { executorId: 'review', hostId: agentHostId, workspacePath: launch.path, executionWorkspaceId: launch.id,
      toolWorkspace: { id: resource.id, hostId: resource.hostId, path: resource.path }, createOperationId: 'private:工具-open' }
    const create = vi.fn(async (input: Parameters<NonNullable<Parameters<RuntimeController['launchAgent']>[3]>['create']>[0]) => ({
      session: { ...agentStatusFixture().session, agentSessionId: input.agent.agentSessionId, hostId: 'local', workspacePath: launch.path,
        creation: { createOperationId: input.agent.createOperationId, initialPrompt: 'not-requested' as const } }
    }))
    return { controller, config, request, create, clients, launch, resource }
  }

  it('does not hash or submit a bound creation without its original Session identity', async () => {
    const f = await fixture('local')
    f.clients.local!.resolveAgentCreationSessionId.mockResolvedValue(undefined as never)
    try {
      const outcome = await f.controller.launchAgent(f.request, f.config, undefined, { create: f.create }).then(value => ({ value }), error => ({ error }))
      expect(f.create).not.toHaveBeenCalled()
      expect(f.clients.local!.createHostAgentWithDelivery).not.toHaveBeenCalled()
      expect(outcome).toMatchObject({ error: { code: 'EXECUTION_INTENT_UNCONFIRMED' } })
      for (const client of Object.values(f.clients)) { expect(client.stopAgent).not.toHaveBeenCalled(); expect(client.stopTerminal).not.toHaveBeenCalled() }
    } finally { await f.controller.dispose() }
  })

  it.each(['local', 'remote'])('creates on the exact %s Hosted owner while general observation rejects', async hostId => {
    const f = await fixture(hostId)
    const request = { ...f.request, agentSessionId: 'original-targeted-session' }
    for (const client of Object.values(f.clients)) {
      Object.assign(client, { runtimeOwnerIdentity: () => null })
      client.connect.mockClear()
      client.connect.mockRejectedValue(new Error('General Host observation unavailable'))
    }
    try {
      const result = await f.controller.launchAgent(request, f.config, undefined, { create: f.create })
      expect(result.created.agentSessionId).toBe(request.agentSessionId)
      expect(f.create).toHaveBeenCalledOnce()
      expect(f.create.mock.calls[0]![0].agent).toMatchObject({ agentSessionId: request.agentSessionId, createOperationId: request.createOperationId })
      for (const client of Object.values(f.clients)) expect(client.connect).not.toHaveBeenCalled()
    } finally { await f.controller.dispose() }
  })

  it('does not join an already pending general Hosted observation when creating', async () => {
    const f = await fixture('remote')
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    for (const client of Object.values(f.clients)) Object.assign(client, { runtimeOwnerIdentity: () => null })
    f.clients.remote!.connect.mockClear()
    f.clients.remote!.connect.mockImplementation(() => pending)
    const observation = f.clients.remote!.connect()
    try {
      let created = false
      const launch = f.controller.launchAgent({ ...f.request, agentSessionId: 'same-pending-session' }, f.config, undefined, { create: f.create })
        .then(result => { created = true; return result })
      await vi.waitFor(() => expect(created).toBe(true))
      expect((await launch).created.agentSessionId).toBe('same-pending-session')
      expect(f.clients.remote!.connect).toHaveBeenCalledOnce()
      expect(f.create).toHaveBeenCalledOnce()
    } finally { release(); await observation; await f.controller.dispose() }
  })

  it('retains the Direct Core connection before targeted creation', async () => {
    const f = await fixture('local')
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    f.clients.local!.connect.mockClear()
    f.clients.local!.connect.mockImplementation(() => pending)
    const launch = f.controller.launchAgent(f.request, f.config, undefined, { create: f.create })
    try {
      await vi.waitFor(() => expect(f.clients.local!.connect).toHaveBeenCalledOnce())
      expect(f.clients.local!.listHostExecutors).not.toHaveBeenCalled()
      expect(f.create).not.toHaveBeenCalled()
      release()
      expect((await launch).created.agentSessionId).toBe('original-agent')
      expect(f.create).toHaveBeenCalledOnce()
    } finally { release(); await launch.catch(() => {}); await f.controller.dispose() }
  })

  it.each(['inventory', 'authority', 'creation', 'direct-connect'])('retains the original targeted creation on %s failure without replay', async stage => {
    const f = await fixture('remote'), failure = new AgentMuxError('Original ' + stage + ' unavailable', 'CONTROL_UNAVAILABLE')
    const request = { ...f.request, agentSessionId: 'retained-targeted-session' }
    for (const client of Object.values(f.clients)) {
      if (stage === 'direct-connect') Reflect.deleteProperty(client, 'runtimeOwnerIdentity')
      else Object.assign(client, { runtimeOwnerIdentity: () => null })
    }
    if (stage === 'inventory') f.clients.remote!.listHostExecutors.mockRejectedValue(failure)
    if (stage === 'authority') f.clients.local!.agentCreationAuthority.mockRejectedValue(failure)
    if (stage === 'creation') f.create.mockRejectedValue(failure)
    if (stage === 'direct-connect') f.clients.remote!.connect.mockRejectedValue(failure)
    try {
      await expect(f.controller.launchAgent(request, f.config, undefined, { create: f.create })).rejects.toBe(failure)
      expect(request).toMatchObject({ agentSessionId: 'retained-targeted-session', createOperationId: f.request.createOperationId })
      expect(f.create).toHaveBeenCalledTimes(stage === 'creation' ? 1 : 0)
      for (const client of Object.values(f.clients)) {
        expect(client.stopAgent).not.toHaveBeenCalled()
        expect(client.stopTerminal).not.toHaveBeenCalled()
      }
    } finally { await f.controller.dispose() }
  })

  it.each(['local', 'remote'])('uses the exact %s Core inventory with independently authorized tool owner', async hostId => {
    const f = await fixture(hostId)
    try {
      const result = await f.controller.launchAgent(f.request, f.config, undefined, { create: f.create } as NonNullable<Parameters<RuntimeController['launchAgent']>[3]>)
      const input = f.create.mock.calls[0]![0]
      expect(input).toMatchObject({ agentHostId: hostId, agentRuntimeId: `${hostId}-runtime`, resourceHostId: f.resource.hostId,
        resourceRuntimeId: `${f.resource.hostId}-runtime`, resourceWorkspacePath: f.resource.path,
        agent: { executorId: 'review', executorRevision: `${hostId}-revision`, agentSessionId: 'original-agent', workspacePath: f.launch.path, createOperationId: f.request.createOperationId } })
      expect(input.resourceGrant).toEqual({ scope: 'host-user', bindingId: input.bindingId })
      expect(input.bindingId).toMatch(/^[a-zA-Z0-9_-]+$/u)
      expect(input.bindingId).not.toEqual(f.request.createOperationId)
      expect(input.agent).not.toHaveProperty('commandOverride')
      expect(result.created.hostId).toBe(hostId)
      expect(f.clients[hostId]!.listHostExecutors).toHaveBeenCalledOnce()
      expect(f.clients[f.resource.hostId]!.agentCreationAuthority).toHaveBeenCalledOnce()
      expect(f.clients[hostId]!.createAgent).not.toHaveBeenCalled()
      expect(f.clients[hostId]!.createHostAgentWithDelivery).not.toHaveBeenCalled()
    } finally { await f.controller.dispose() }
  })

  it('retains opaque operation IDs while binding identity is stable and Session specific', async () => {
    const f = await fixture()
    try {
      const coordinator = { create: f.create } as NonNullable<Parameters<RuntimeController['launchAgent']>[3]>
      for (const agentSessionId of ['original-agent', 'original-agent', 'another-agent']) {
        await f.controller.launchAgent({ ...f.request, agentSessionId }, f.config, undefined, coordinator)
      }
      const inputs = f.create.mock.calls.map(([input]) => input)
      expect(inputs.map(input => input.agent.createOperationId)).toEqual(Array(3).fill(f.request.createOperationId))
      expect(inputs[0]!.bindingId).toBe(inputs[1]!.bindingId)
      expect(inputs[0]!.bindingId).not.toBe(inputs[2]!.bindingId)
      expect(inputs.every(input => input.resourceGrant.bindingId === input.bindingId)).toBe(true)
    } finally { await f.controller.dispose() }
  })

  it('preserves the frozen inventory revision instead of replacing it with the latest revision', async () => {
    const f = await fixture()
    try {
      await f.controller.launchAgent({ ...f.request, executorRevision: 'original-revision' }, f.config, undefined,
        { create: f.create } as NonNullable<Parameters<RuntimeController['launchAgent']>[3]>)
      expect(f.create.mock.calls[0]![0].agent.executorRevision).toBe('original-revision')
    } finally { await f.controller.dispose() }
  })

  it.each(['tool-path', 'tool-host', 'agent-path', 'agent-host', 'duplicate-tool', 'duplicate-agent', 'caller', 'initial-message', 'coordinator'])(
    'rejects only this new tool execution request for %s', async defect => {
      const f = await fixture()
      try {
        const request = structuredClone(f.request) as Parameters<RuntimeController['launchAgent']>[0]
        if (defect === 'tool-path') request.toolWorkspace!.path += '-replaced'
        if (defect === 'tool-host') request.toolWorkspace!.hostId = 'local'
        if (defect === 'agent-path') request.workspacePath += '-replaced'
        if (defect === 'agent-host') f.config.workspaces[0]!.hostId = 'remote'
        if (defect === 'duplicate-tool') f.config.workspaces.push({ ...f.resource })
        if (defect === 'duplicate-agent') f.config.workspaces.push({ ...f.launch })
        if (defect === 'caller') request.creationCaller = { agentSessionId: 'managed', capability: 'private-capability' }
        if (defect === 'initial-message') request.initialMessage = { callerAgentSessionId: 'managed', capability: 'private-capability' }
        await expect(f.controller.launchAgent(request, f.config, undefined, defect === 'coordinator' ? undefined :
          { create: f.create } as NonNullable<Parameters<RuntimeController['launchAgent']>[3]>)).rejects.toMatchObject({
          code: ['caller', 'initial-message', 'coordinator'].includes(defect) ? 'EXECUTION_RESOURCE_NOT_AUTHORIZED' : 'EXECUTION_BINDING_MISMATCH'
        })
        expect(f.create).not.toHaveBeenCalled()
        for (const client of Object.values(f.clients)) {
          expect(client.stopAgent).not.toHaveBeenCalled()
          expect(client.stopTerminal).not.toHaveBeenCalled()
          expect(client.dispose).not.toHaveBeenCalled()
        }
      } finally { await f.controller.dispose() }
    })

  it('keeps ordinary local launches on their original App executor path', async () => {
    const f = await fixture()
    try {
      await expect(f.controller.launchAgent({ executorId: 'review', hostId: 'local', workspacePath: f.launch.path }, f.config)).rejects.toThrow('input capture')
      expect(f.clients.local!.createAgent).toHaveBeenCalledWith(expect.objectContaining({ providerId: 'claude', commandOverride: 'wrong-app-command' }))
      expect(f.clients.local!.listHostExecutors).not.toHaveBeenCalled()
      expect(f.create).not.toHaveBeenCalled()
    } finally { await f.controller.dispose() }
  })

  it.each(['snapshot', 'recovery', 'event'] as const)('retains and independently clones toolExecution in %s projection', async mode => {
    const controller = await configuredController(), client = runtimeFixture.FakeClient.instances[0]!, status = agentStatusFixture()
    const toolExecution = { bindingId: 'original-binding', resourceHostId: 'remote', resourceRuntimeId: 'resource-runtime', workspacePath: _hygiene_fixturePath('tool-workspace') }
    const original = structuredClone(toolExecution)
    const stored = { ...status.session, toolExecution }
    client.agentSessions.mockReturnValue([stored])
    client.runtimeProjection.mockResolvedValue({ hostId: 'local', subjects: mode === 'recovery' ? [] : [{
      subjectId: 'agent:local:agent-1', kind: 'agent', hostId: 'local', workspacePath: stored.workspacePath,
      providerId: stored.providerId, executorId: stored.executorId, agentSession: mode === 'event' ? status.session : stored, run: status.run
    }] })
    try {
      const snapshot = await controller.snapshot(localConfig)
      const projected = mode === 'event' ? projectRuntimeEvent({ sessions: snapshot.sessions, timelines: {},
        pendingAgentLaunches: {}, tabs: {}, layouts: {}, viewModes: {} }, { hostId: 'local', event: { type: 'agent-session', session: stored } }).state.sessions[0]
        : mode === 'recovery' ? snapshot.recoveryCandidates[0] : snapshot.sessions[0]
      expect(projected?.toolExecution).toEqual(original)
      toolExecution.workspacePath += '-changed'
      expect(projected?.toolExecution).toEqual(original)
      expect(projected?.workspacePath).toBe(status.session.workspacePath)
    } finally { await controller.dispose() }
  })
})

describe('Desktop work placement', () => {
  beforeEach(() => {
    runtimeFixture.FakeClient.instances.length = 0
    runtimeFixture.FakeClient.failNextConnect = false
    runtimeFixture.FakeClient.initializeNext = undefined
    runtimeFixture.createdHosts.length = 0
    vi.clearAllMocks()
  })

  async function placementFixture(input: {
    localRuntimeId?: string; agentHostId?: string; resourceRuntimeId?: string; resourceHostId?: string
    duplicate?: boolean; unavailableResource?: boolean
  } = {}) {
    const localRuntimeId = input.localRuntimeId ?? 'runtime-B'
    const agentHostId = input.agentHostId ?? 'peer'
    const semanticIds: Record<string, string> = { local: localRuntimeId, peer: localRuntimeId === 'runtime-A' ? 'runtime-B' : 'runtime-A', alias: localRuntimeId }
    const availability: Record<string, 'connected' | 'unverified'> = { local: 'connected', peer: 'connected', alias: 'connected' }
    const config: AppConfig = { ...localConfig, hosts: [...localConfig.hosts,
      { ...remoteHost, id: 'peer', runtimeId: semanticIds.peer },
      ...(input.duplicate ? [{ ...remoteHost, id: 'alias', hostname: 'alias.example.test', runtimeId: semanticIds.alias }] : [])] }
    const controller = new RuntimeController(store, async (host, sessionStore) => {
      const client = await localRuntimeConnector(host, sessionStore)
      return Object.assign(client, { runtimeOwnerIdentity: vi.fn(() => ({ runtimeId: semanticIds[host.id]!,
        ownerInstanceId: `instance-${host.id}`, protocolVersion: 1 as const, processId: 42,
        ctxmux: client.runtimeIdentity(), availability: availability[host.id]! })) })
    })
    controller.commit(await controller.prepare(config))
    const clients = Object.fromEntries(config.hosts.map((host, index) => [host.id, runtimeFixture.FakeClient.instances[index]!]))
    await vi.waitFor(() => expect(clients.peer!.connected).toBe(true))
    const status = agentStatusFixture()
    const binding = { bindingId: 'original-coordinator-binding', resourceHostId: input.resourceHostId ?? 'B-as-known-to-A',
      resourceRuntimeId: input.resourceRuntimeId ?? localRuntimeId, workspacePath: status.session.workspacePath }
    const session = { ...status.session, toolExecution: binding }
    const subject = { subjectId: 'agent:local:agent-1', kind: 'agent' as const, hostId: 'local',
      workspacePath: session.workspacePath, providerId: session.providerId, executorId: session.executorId,
      agentSession: session, run: status.run }
    const client = clients[agentHostId]!
    client.agentSessions.mockReturnValue([session])
    client.agentSession.mockReturnValue(session)
    client.runtimeProjection.mockResolvedValue({ hostId: 'local', subjects: [subject] })
    const descriptor: AgentSessionHistoryDescriptor = { agentSessionId: session.agentSessionId, hostId: 'local', state: 'active',
      history: { providerId: session.providerId, executorId: session.executorId, workspacePath: session.workspacePath,
        createdAt: session.createdAt, toolExecution: binding } }
    client.sessionHistorySources.mockResolvedValue([descriptor])
    if (input.unavailableResource) availability.local = 'unverified'
    return { controller, config, clients, client, session, subject, binding, descriptor, availability, semanticIds, agentHostId }
  }

  it('keeps a remote local timeline on its actual SSH route through reads, appends and compact previews', async () => {
    const fixture = await placementFixture(), { controller, client, config, session, agentHostId } = fixture
    const renderer = webContentsFixture(), release = controller.attach(renderer)
    const store = new ActualCoreMemoryStore(), publisher = new AgentMuxClientEventPublisher()
    const stop = publisher.onEvent(event => client.eventListener?.(event))
    try {
      const { agentSessionId, run } = session, hostId = agentHostId
      await store.compareAndSwap(null, { ...session, hookBindingId: 'binding', hookToken: 'token' })
      const append = (name: string, at: number) => store.applyTimelineMutation({ type: 'append', agentSessionId, item: {
        agentSessionId, id: name, kind: 'assistant_message', title: 'Reply', source: 'native-hook', status: 'complete',
        content: name, createdAt: at, updatedAt: at
      } })
      const retained = { ...session, retainedTaskActivityAt: 4, retainedTaskCompletedAt: 3 }
      client.agentSessions.mockReturnValue([retained])
      client.runtimeProjection.mockResolvedValue({ hostId: 'local', subjects: [{ ...fixture.subject, agentSession: retained,
        run: { ...fixture.subject.run, nativeService: null } }] })
      const snapshot = await controller.snapshot(config)
      const original = snapshot.sessions[0]!
      if (original.kind !== 'agent') throw Error('Missing original agent')
      expect(original).toMatchObject({ hostId, retainedTaskActivityAt: 4, retainedTaskCompletedAt: 3 })
      const remote = { ...original, processState: 'running' as const, status: { state: 'done' as const, source: 'native-hook' as const, observedAt: 6 } }
      const local = { ...remote, hostId: 'local', control: { ...remote.control, hostId: 'local' } }
      await append('Remote opening', 7)
      client.sessionTimeline.mockImplementation(async id => ({ ...await store.loadTimeline(id), sourceHostId: 'local' }))
      const timeline = await controller.sessionTimeline(remote.control)
      let state = reduceTimelineSnapshot({ sessions: [remote], timelines: {}, pendingAgentLaunches: {}, tabs: {}, layouts: {}, viewModes: {} },
        timeline, remote.id, remote.control)
      const check = (content: string, at: number) => {
        const observed = state.timelines[remote.id]!
        expect(observed.sourceHostId).toBe('local')
        expect(agentContextForSession(remote, observed, undefined, undefined, null)).toMatchObject({
          bucket: 'results', lastActivityAt: at, lastCompletedAt: 3, recap: { text: content } })
        expect(agentContextForSession(local, observed, undefined, undefined, null)).toMatchObject({
          bucket: 'idle', lastActivityAt: 4, lastCompletedAt: 3, recap: null })
      }
      check('Remote opening', 7)
      const generation = controller.timelineBodyDemand(renderer, null)!
      for (const compact of [false, true]) {
        const at = compact ? 9 : 8, text = compact ? 'Compact append' : 'Full append'
        controller.timelineBodyDemand(renderer, { generation, sources: compact ? [] : [{ hostId, agentSessionId }] })
        publisher.publishTimeline(await append(text, at), { source: 'native-hook', observedAt: at, run }, 'local')
        const frame = vi.mocked(renderer.send).mock.calls.at(-1)![1]
        expect(frame.event.type).toBe(compact ? 'agent-timeline-append-preview' : 'agent-timeline')
        state = projectRuntimeEvent(state, frame, () => !compact).state
        check(text, at)
      }
      client.runtimeProjection.mockResolvedValue({ hostId: 'local', subjects: [] })
      expect((await controller.snapshot(config)).recoveryCandidates).toMatchObject([{ hostId, retainedTaskActivityAt: 4, retainedTaskCompletedAt: 3 }])
      expect(client.sessionTimeline).toHaveBeenCalledTimes(1)
    } finally { stop(); release(); await controller.dispose() }
  })

  it.each([
    { name: 'A sees B project with A Agent', localRuntimeId: 'runtime-A', agentHostId: 'local', resourceRuntimeId: 'runtime-B', resourceHostId: 'B-as-known-to-A', expected: 'peer' },
    { name: 'B sees its own project with A Agent', localRuntimeId: 'runtime-B', agentHostId: 'peer', resourceRuntimeId: 'runtime-B', resourceHostId: 'B-as-known-to-A', expected: 'local' },
    { name: 'A sees its own project with B Agent', localRuntimeId: 'runtime-A', agentHostId: 'peer', resourceRuntimeId: 'runtime-A', resourceHostId: 'local', expected: 'local' },
    { name: 'B never mistakes A coordinator local for B files', localRuntimeId: 'runtime-B', agentHostId: 'local', resourceRuntimeId: 'runtime-A', resourceHostId: 'local', expected: 'peer' }
  ])('projects observer-relative routes in every Main consumer: $name', async row => {
    const f = await placementFixture(row), original = structuredClone(f.binding)
    const placement = { agentHostId: row.agentHostId, resourceHostId: row.expected }
    const renderer = webContentsFixture(), release = f.controller.attach(renderer)
    try {
      const snapshot = await f.controller.snapshot(f.config)
      expect(snapshot.sessions[0]).toMatchObject({ workPlacement: placement, hostId: row.agentHostId,
        control: { hostId: row.agentHostId }, toolExecution: original })
      expect(await f.controller.resolveSession(f.session.agentSessionId, f.config)).toMatchObject({ workPlacement: placement })
      expect(await f.controller.refresh({ kind: 'agent', hostId: row.agentHostId, agentSessionId: f.session.agentSessionId,
        run: f.session.run }, f.config)).toMatchObject({ workPlacement: placement })
      f.client.eventListener?.({ type: 'agent-session', session: f.session })
      const frame = renderer.send.mock.calls.find(call => call[1].event.type === 'agent-session')?.[1]
      expect(frame?.event.session).toMatchObject({ hostId: row.agentHostId, workPlacement: placement, toolExecution: original })
      const reduced = projectRuntimeEvent({ sessions: snapshot.sessions, timelines: {},
        pendingAgentLaunches: {}, tabs: {}, layouts: {}, viewModes: {} }, frame)
      expect(reduced.state.sessions[0]).toMatchObject({ workPlacement: placement, toolExecution: original })
      const sources = await f.controller.sessionHistorySources()
      expect(sources).toEqual([{ ...f.descriptor, hostId: row.agentHostId, workPlacement: placement }])
      expect(await f.controller.sessionHistorySource({ hostId: row.agentHostId, agentSessionId: f.session.agentSessionId }))
        .toMatchObject({ source: { workPlacement: placement, history: { toolExecution: original } }, issue: null })
      f.client.runtimeProjection.mockResolvedValue({ hostId: 'local', subjects: [] })
      expect((await f.controller.snapshot(f.config)).recoveryCandidates).toEqual([expect.objectContaining({
        workPlacement: placement, hostId: row.agentHostId, toolExecution: original })])
      expect(f.binding).toEqual(original)
      for (const client of Object.values(f.clients)) expect(client.stopAgent).not.toHaveBeenCalled()
    } finally { release(); await f.controller.dispose() }
  })

  it.each(['unmapped', 'ambiguous', 'conflicting'] as const)('retains the original Agent control with %s resource identity', async condition => {
    const f = await placementFixture({ resourceHostId: 'local', resourceRuntimeId: condition === 'unmapped' ? 'unmapped-runtime' : 'runtime-B',
      duplicate: condition === 'ambiguous' })
    if (condition === 'conflicting') f.semanticIds.peer = 'runtime-B'
    const renderer = webContentsFixture(), release = f.controller.attach(renderer)
    try {
      expect((await f.controller.snapshot(f.config)).sessions[0]).toMatchObject({ workPlacement: {
        agentHostId: 'peer', resourceHostId: null }, control: { hostId: 'peer', agentSessionId: 'agent-1', run: f.session.run } })
      f.client.eventListener?.({ type: 'agent-session', session: f.session })
      expect(renderer.send.mock.calls.at(-1)?.[1].event.session.workPlacement.resourceHostId).toBeNull()
      await f.controller.write({ kind: 'agent', hostId: 'peer', agentSessionId: f.session.agentSessionId, run: f.session.run }, 'still working', 'user')
      expect(f.client.writeAgent).toHaveBeenCalledWith({ agentSessionId: f.session.agentSessionId, expectedRun: f.session.run, data: 'still working', source: 'user' })
      expect(f.client.stopAgent).not.toHaveBeenCalled(); expect(f.client.dispose).not.toHaveBeenCalled()
    } finally { release(); await f.controller.dispose() }
  })

  it('refreshes unknown and known resource routes through the actual Main wire and Renderer consumer', async () => {
    const f = await placementFixture(), renderer = webContentsFixture(), release = f.controller.attach(renderer)
    f.semanticIds.local = 'not-yet-mapped'
    try {
      const snapshot = await f.controller.snapshot(f.config)
      let state = { sessions: snapshot.sessions, timelines: {}, pendingAgentLaunches: {}, tabs: {}, layouts: {}, viewModes: {} }
      f.client.eventListener?.({ type: 'agent-session', session: f.session })
      state = projectRuntimeEvent(state, renderer.send.mock.calls.at(-1)![1]).state
      expect(state.sessions[0]).toMatchObject({ workPlacement: { agentHostId: 'peer', resourceHostId: null } })
      f.semanticIds.local = 'runtime-B'
      f.client.eventListener?.({ type: 'agent-session', session: f.session })
      state = projectRuntimeEvent(state, renderer.send.mock.calls.at(-1)![1]).state
      expect(state.sessions[0]).toMatchObject({ workPlacement: { agentHostId: 'peer', resourceHostId: 'local' },
        control: { hostId: 'peer', agentSessionId: f.session.agentSessionId, run: f.session.run }, toolExecution: f.binding })
      f.semanticIds.local = 'not-yet-mapped'
      f.client.eventListener?.({ type: 'agent-session', session: f.session })
      state = projectRuntimeEvent(state, renderer.send.mock.calls.at(-1)![1]).state
      expect(state.sessions[0]).toMatchObject({ workPlacement: { agentHostId: 'peer', resourceHostId: null } })
    } finally { release(); await f.controller.dispose() }
  })

  it('keeps a healthy single-Session lookup when another Host presentation fails', async () => {
    const f = await placementFixture()
    f.clients.local!.runtimeProjection.mockResolvedValue({ hostId: 'local', subjects: [{ ...f.subject, providerId: 'unknown-provider' }] })
    try {
      expect(await f.controller.resolveSession(f.session.agentSessionId, f.config)).toMatchObject({ hostId: 'peer', workPlacement: {
        agentHostId: 'peer', resourceHostId: 'local' } })
      expect(f.client.stopAgent).not.toHaveBeenCalled()
    } finally { await f.controller.dispose() }
  })

  it('retains a cached authenticated local identity across observation loss without another probe', async () => {
    const f = await placementFixture({ unavailableResource: true })
    try {
      for (const client of Object.values(f.clients)) client.connect.mockClear()
      expect((await f.controller.sessionHistorySources())[0]?.workPlacement).toEqual({ agentHostId: 'peer', resourceHostId: 'local' })
      for (const client of Object.values(f.clients)) expect(client.connect).not.toHaveBeenCalled()
    } finally { await f.controller.dispose() }
  })

  it('uses the saved authenticated remote Runtime binding while its client identity is unavailable', async () => {
    const f = await placementFixture({ agentHostId: 'local', resourceRuntimeId: 'runtime-A', resourceHostId: 'local' })
    Object.assign(f.clients.peer!, { runtimeOwnerIdentity: vi.fn(() => null) })
    try {
      expect((await f.controller.sessionHistorySource({ hostId: 'local', agentSessionId: f.session.agentSessionId })).source?.workPlacement)
        .toEqual({ agentHostId: 'local', resourceHostId: 'peer' })
    } finally { await f.controller.dispose() }
  })

  it('keeps ordinary same-Host remote work unbound and indexes identity once per snapshot collection', async () => {
    const f = await placementFixture()
    try {
      const ordinary = { ...agentStatusFixture().session }
      const subjects = Array.from({ length: 150 }, (_, index) => ({ ...f.subject, agentSession: { ...ordinary, agentSessionId: `ordinary-${index}` } }))
      f.client.runtimeProjection.mockResolvedValue({ hostId: 'local', subjects })
      f.client.agentSessions.mockReturnValue([])
      const identityReads = Object.values(f.clients).map(client => (client as typeof client & { runtimeOwnerIdentity: ReturnType<typeof vi.fn> }).runtimeOwnerIdentity)
      identityReads.forEach(read => read.mockClear())
      const snapshot = await f.controller.snapshot(f.config)
      expect(snapshot.sessions).toHaveLength(150)
      expect(snapshot.sessions.every(session => session.hostId === 'peer' && !('toolExecution' in session) && !('workPlacement' in session))).toBe(true)
      // Identity reads depend on the two configured Hosts, not the number of unrelated Sessions.
      expect(identityReads.reduce((sum, read) => sum + read.mock.calls.length, 0)).toBeLessThanOrEqual(8)
      identityReads.forEach(read => read.mockClear())
      f.client.eventListener?.({ type: 'agent-session', session: ordinary })
      expect(identityReads.every(read => read.mock.calls.length === 0)).toBe(true)
    } finally { await f.controller.dispose() }
  })
})
