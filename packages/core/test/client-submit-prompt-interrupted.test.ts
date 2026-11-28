/// <reference lib="es2024.promise" />

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixturePath } from './helpers/fixture-values.js'
import { agentPromptCondition } from '../src/agent-prompt-condition.js'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { AgentMuxError } from '../src/errors.js'
import type { AgentPromptSubmissionCoordinator } from '../src/prompt-submission.js'
import type { AgentScreenEvidenceStore } from '../src/screen-evidence.js'
import type { CtxmuxAdapterOutputObservation } from '../src/ctxmux-run-adapter.js'
import type {
  AgentMuxStoredAgentSession
} from '../src/types.js'

// Drive the real client/coordinator/evidence store; only ctxmux I/O is replaced.
const RUN_ID = 'submit-run'
const AGENT_SESSION_ID = 'submit-agent'
const WORKSPACE = fixturePath("tmp/submit-agent")
const bracketed = (text: string): string => `\x1b[200~${text}\x1b[201~`

beforeEach(() => vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', undefined))
afterEach(() => vi.unstubAllEnvs())

// initial-composer readiness normalization requires readyThroughByte to be strictly greater than the
// epoch's outputCursorBytes, so it cannot be 0.
const READY_READINESS = {
  source: 'initial-composer' as const,
  id: 'submit-epoch-1',
  run: { runId: RUN_ID },
  outputCursorBytes: 0,
  readyThroughByte: 7
}

// An epoch present but not yet observed must not disable healthy prompt input.
const UNOBSERVED_READINESS = {
  source: 'initial-composer' as const,
  id: 'submit-epoch-1',
  run: { runId: RUN_ID },
  outputCursorBytes: 0
}

function storedSession(
  readiness: NonNullable<AgentMuxStoredAgentSession['terminalPromptReadiness']>
): AgentMuxStoredAgentSession {
  return {
    kind: 'agent',
    agentSessionId: AGENT_SESSION_ID,
    providerId: 'codex',
    executorId: 'codex',
    hostId: 'local',
    workspacePath: WORKSPACE,
    run: { runId: RUN_ID },
    retiredRuns: [],
    hookBindingId: 'binding-submit',
    hookToken: 'token-submit',
    terminalPromptReadiness: readiness,
    createdAt: 100,
    updatedAt: 100
  }
}

function runProjection(acceptedInputBytes: number) {
  return {
    nativeService: null,
    runId: RUN_ID,
    lifecycleOperationId: null,
    program: 'codex',
    args: [] as string[],
    workspacePath: WORKSPACE,
    pid: 321,
    state: { type: 'running' as const },
    cols: 80,
    rows: 24,
    latestOutputBytes: 0,
    firstAvailableByte: 0,
    acceptedInputBytes
  }
}

type Internals = {
  kernel: Record<string, unknown>
  registry: { load(hostId: string): Promise<void> }
  screenEvidence: AgentScreenEvidenceStore
  promptSubmission: Pick<AgentPromptSubmissionCoordinator, 'observeReadiness'>
}

async function submitClient(
  readiness: NonNullable<AgentMuxStoredAgentSession['terminalPromptReadiness']>,
  output = ''
): Promise<{
  client: AgentMuxClient
  state: Internals
  observeCalls: () => number
  discardEvidence: () => void
  writes: string[]
}> {
  const directory = await mkdtemp(join(tmpdir(), 'agent-prompt-interrupted-'))
  const store = new AgentMuxFileAgentSessionStore(join(directory, 'sessions'))
  const client = new AgentMuxClient({ store })
  onTestFinished(async () => {
    try { await client.dispose() }
    finally { await rm(directory, { recursive: true, force: true }) }
  })
  await store.compareAndSwap(null, storedSession(readiness))
  const state = client as unknown as Internals
  await state.registry.load('local')

  let observeCalls = 0
  state.kernel.isConnected = () => true
  state.kernel.identity = () => ({ daemonInstanceId: 'daemon-1', protocolVersion: 1, buildIdentity: 'test' })
  // serializeAgentInput reads the authoritative Run through kernel.status; keep it running with a byte
  // cursor of 0 so the two-phase claim starts its payload at byte 0.
  let cursor = 0
  const writes: string[] = []
  state.kernel.status = async () => runProjection(cursor)
  state.kernel.input = async (_runId: string, operation: { expectedByte: number; data: string }) => {
    writes.push(operation.data)
    cursor = operation.expectedByte + Buffer.byteLength(operation.data)
    return {
      run: runProjection(cursor),
      appliedByteRange: { startByte: operation.expectedByte, endByte: cursor }
    }
  }
  // An empty stream leaves the real render wait pending until the test discards its observation.
  state.kernel.observeOutput = async (runId: string): Promise<CtxmuxAdapterOutputObservation> => {
    expect(runId).toBe(RUN_ID)
    observeCalls += 1
    const dataBytes = Buffer.from(output)
    return {
      run: { ...runProjection(cursor), latestOutputBytes: dataBytes.length },
      replay: output ? [{ type: 'data', runId, startByte: 0, endByte: dataBytes.length, data: output, dataBytes }] : [],
      gap: null, resizeRevision: 0, terminal: { type: 'not-requested' }, close: async () => {}
    }
  }
  ;(client as unknown as { connected: boolean }).connected = true

  return {
    client,
    state,
    writes,
    observeCalls: () => observeCalls,
    // The production trigger of this exact CANCELLED: discarding the long-lived evidence out from under
    // the parked render wait — precisely what resizeAgent/handleConnectionLost do.
    discardEvidence: () => { state.screenEvidence.discard(AGENT_SESSION_ID) }
  }
}

describe('submitAgentPrompt during screen replacement', () => {
  it('persists original composer readiness from the one late historical frame after rebuilding the same screen', async () => {
    const fixture = await submitClient(UNOBSERVED_READINESS)
    const { client, state } = fixture
    const original = client.agentSession(AGENT_SESSION_ID)
    const { activeComposer, frameStart, frameEnd } = client.providers.get('codex').terminalPromptRender!
    const paint = `\x1b[2;1H${activeComposer} `
    const frame = Buffer.from(frameStart + paint + frameEnd)
    const cut = frame.length
    const size = { cols: 80, rows: 24 }
    const history = Promise.withResolvers<unknown>()
    const replay = vi.fn(() => history.promise)
    const observe = vi.fn(async (): Promise<CtxmuxAdapterOutputObservation> => ({
      run: { ...runProjection(0), latestOutputBytes: cut }, resizeRevision: 0, gap: null, replay: [], close: async () => {},
      terminal: { type: 'basic-vt', resizes: [], restoreBytes: Buffer.from(paint), checkpoint: {
        runId: RUN_ID, throughByte: cut, resizeRevision: 0, size, restoreSize: size,
        restoreScrollbackRows: null, resizeAfterRestoreBytes: 0, historyPolicy: { status: 'observed', scrollbackRows: 100 }
      } }
    }))
    state.kernel.observeOutput = observe
    state.kernel.replay = replay
    state.kernel.openInput = async (runId: string) => {
      expect(runId).toBe(RUN_ID)
      return {
        run: { ...runProjection(0), latestOutputBytes: cut },
        waitWritable: async () => {},
        input: async (data: string) => {
          fixture.writes.push(data)
          return { appliedByteRange: { startByte: 0, endByte: Buffer.byteLength(data) } }
        }
      }
    }
    const waitForGrid = () => state.screenEvidence.wait(original, cut, false,
      screen => screen.composerText(activeComposer) === '',
      { timeoutMs: 1000, timeoutMessage: 'Original grid unavailable', terminalMessage: 'Original Run exited' })

    state.promptSubmission.observeReadiness(original, original.terminalPromptReadiness!)
    await expect(waitForGrid()).resolves.toBe(cut)
    fixture.discardEvidence()
    state.promptSubmission.observeReadiness(original, original.terminalPromptReadiness!)
    await expect(waitForGrid()).resolves.toBe(cut)
    expect(observe).toHaveBeenCalledTimes(2)
    expect(replay).toHaveBeenCalledExactlyOnceWith(RUN_ID, 0, 'raw')
    expect(client.agentSession(AGENT_SESSION_ID).terminalPromptReadiness).toEqual(UNOBSERVED_READINESS)

    await expect(client.writeAgent({ agentSessionId: AGENT_SESSION_ID, expectedRun: original.run, source: 'user', data: ' ' }))
      .resolves.toEqual({ runId: RUN_ID, appliedByteRange: { startByte: 0, endByte: 1 }, acceptedThroughByte: 1 })
    expect(fixture.writes).toEqual([' '])
    history.resolve({ run: { ...runProjection(1), latestOutputBytes: cut }, gap: null,
      replay: [{ startByte: 0, endByte: cut, dataBytes: frame }] })

    await vi.waitFor(() => {
      expect(client.agentSession(AGENT_SESSION_ID)).toMatchObject({
        agentSessionId: original.agentSessionId, run: original.run,
        terminalPromptReadiness: { ...UNOBSERVED_READINESS, readyThroughByte: cut }
      })
    }, { timeout: 1500 })
    expect(replay).toHaveBeenCalledTimes(1)
  })

  it('finishes the original submit when only the history policy observation is unavailable', async () => {
    const fixture = await submitClient(READY_READINESS)
    const size = { cols: 80, rows: 24 }
    fixture.state.kernel.observeOutput = async (): Promise<CtxmuxAdapterOutputObservation> => ({
      run: runProjection(0), gap: null, replay: [], resizeRevision: 0, close: async () => {},
      terminal: { type: 'basic-vt', resizes: [], restoreBytes: Buffer.from('\x1bc'), checkpoint: {
        runId: RUN_ID, throughByte: 0, resizeRevision: 0, size, restoreSize: size, restoreScrollbackRows: null,
        resizeAfterRestoreBytes: 0, historyPolicy: { status: 'unavailable', message: 'Policy lookup failed.' }
      } }
    })
    const replay = vi.fn(async () => ({ run: runProjection(0), gap: null, replay: [] }))
    fixture.state.kernel.replay = replay
    const session = fixture.client.agentSession(AGENT_SESSION_ID)
    const input = { ...agentPromptCondition(session), agentSessionId: AGENT_SESSION_ID, operationId: 'op-history-policy', prompt: 'ship it' }
    await expect(fixture.client.submitAgentPrompt(input)).resolves.toBeUndefined()
    expect(fixture.writes).toHaveLength(2)
    expect(fixture.writes[1]).toBe('\r')
    expect(replay).not.toHaveBeenCalled()
    expect(fixture.client.agentSession(AGENT_SESSION_ID).terminalPromptDelivery).toMatchObject({
      reason: 'screen-evidence-replaced', submissionId: input.operationId, run: { runId: RUN_ID }
    })
    await fixture.client.submitAgentPrompt(input)
    expect(fixture.writes).toHaveLength(2)
  })

  it('keeps the verified grid when optional historical frame replay fails', async () => {
    const fixture = await submitClient(READY_READINESS)
    const size = { cols: 80, rows: 24 }
    fixture.state.kernel.observeOutput = async (): Promise<CtxmuxAdapterOutputObservation> => ({
      run: { ...runProjection(0), latestOutputBytes: 12 }, gap: null, replay: [], resizeRevision: 0, close: async () => {},
      terminal: { type: 'basic-vt', resizes: [], restoreBytes: Buffer.from('\x1bcVERIFIED'), checkpoint: {
        runId: RUN_ID, throughByte: 12, resizeRevision: 0, size, restoreSize: size, restoreScrollbackRows: null,
        resizeAfterRestoreBytes: 0, historyPolicy: { status: 'observed', scrollbackRows: 400 }
      } }
    })
    fixture.state.kernel.replay = vi.fn(async () => { throw new AgentMuxError('Optional frame history unavailable', 'CTXMUX_DISCONNECTED') })
    const options = { timeoutMs: 1000, timeoutMessage: 'timed out', terminalMessage: 'exited' }
    await expect(fixture.state.screenEvidence.wait(fixture.client.agentSession(AGENT_SESSION_ID), 12, false,
      screen => screen.snapshot().lines[0]?.text === 'VERIFIED', options)).resolves.toBe(12)
    expect(fixture.state.kernel.replay).toHaveBeenCalledOnce()
  })

  it('finishes the original accepted prompt and persists a visible degradation instead of leaving it busy', async () => {
    const fixture = await submitClient(READY_READINESS)
    const input = {...agentPromptCondition(fixture.client.agentSession(AGENT_SESSION_ID)), agentSessionId: AGENT_SESSION_ID, operationId: 'op-1', prompt: 'ship it' }
    const submitted = fixture.client.submitAgentPrompt(input)
    await vi.waitFor(() => expect(fixture.observeCalls()).toBe(1))
    fixture.discardEvidence()
    await expect(submitted).resolves.toBeUndefined()
    expect(fixture.writes).toHaveLength(2)
    expect(fixture.writes[1]).toBe('\r')
    const session = fixture.client.agentSessions()[0]!
    expect(session.terminalPromptSubmission).toMatchObject({
      submissionId: 'op-1', payload: { acknowledged: true }, submit: { acknowledged: true }
    })
    expect(session.terminalPromptDelivery).toMatchObject({
      reason: 'screen-evidence-replaced', submissionId: 'op-1', run: { runId: RUN_ID }
    })
    // The same operation can be retried without duplicating either phase.
    await fixture.client.submitAgentPrompt(input)
    expect(fixture.writes).toHaveLength(2)
  })

  it.each(['exited', 'unknown'] as const)('does not send Enter if the authoritative Run becomes %s', async (state) => {
    const fixture = await submitClient(READY_READINESS)
    const submitted = fixture.client.submitAgentPrompt({ ...agentPromptCondition(fixture.client.agentSession(AGENT_SESSION_ID)),
      agentSessionId: AGENT_SESSION_ID, operationId: 'op-dead', prompt: 'ship it'
    }).then(() => null, (error: unknown) => error)
    await vi.waitFor(() => expect(fixture.observeCalls()).toBe(1))
    fixture.state.kernel.status = async () => {
      if (state === 'unknown') throw new AgentMuxError('Connection lost', 'CTXMUX_DISCONNECTED')
      return { ...runProjection(0), state: { type: 'exited', exitCode: 1 } }
    }
    fixture.discardEvidence()
    expect(await submitted).toBeInstanceOf(AgentMuxError)
    expect(fixture.writes).toHaveLength(1)
    expect(fixture.client.agentSessions()[0]!.terminalPromptDelivery).toBeUndefined()
  })

  it('continues explicitly without a Stop, including a fresh client over the persisted Session', async () => {
    const fixture = await submitClient(UNOBSERVED_READINESS)
    vi.spyOn(fixture.state.screenEvidence, 'wait').mockResolvedValue(20)
    const first = {...agentPromptCondition(fixture.client.agentSession(AGENT_SESSION_ID)), agentSessionId: AGENT_SESSION_ID, operationId: 'op-2', prompt: 'first steer' }
    await fixture.client.submitAgentPrompt(first)
    const persisted = fixture.client.agentSessions()[0]!
    expect(persisted.terminalPromptSubmission?.submit.acknowledged).toBe(true)
    expect(persisted.terminalPromptSubmission?.readinessEvidence).toBeUndefined()
    await fixture.client.submitAgentPrompt({ ...first, ...agentPromptCondition(fixture.client.agentSession(AGENT_SESSION_ID)), operationId: 'op-3', prompt: 'second steer', allowUncertainTurn: true })
    expect(fixture.writes).toEqual([bracketed('first steer'), '\r', bracketed('second steer'), '\r'])
    const last = fixture.client.agentSessions()[0]!
    const restored = await submitClient(UNOBSERVED_READINESS)
    const registry = (restored.state.registry as unknown as { put(value: AgentMuxStoredAgentSession): Promise<void> })
    await registry.put({ ...storedSession(UNOBSERVED_READINESS), ...last })
    restored.state.kernel.status = async () => runProjection(Buffer.byteLength(fixture.writes.join('')))
    vi.spyOn(restored.state.screenEvidence, 'wait').mockResolvedValue(30)
    await restored.client.submitAgentPrompt({ ...first, ...agentPromptCondition(restored.client.agentSession(AGENT_SESSION_ID)), operationId: 'op-4', prompt: 'after restart', allowUncertainTurn: true })
    expect(restored.writes).toEqual([bracketed('after restart'), '\r'])
  })
})

it('confirms the exact multiline composer on its original Run before sending Enter', async () => {
  const prompt = 'first\nsecond\nthird'
  const fixture = await submitClient(READY_READINESS, `\x1b[?2026h› older output\r\n› ${prompt.replaceAll('\n', '\r\n')}\x1b[?2026l`)
  await fixture.client.submitAgentPrompt({ ...agentPromptCondition(fixture.client.agentSession(AGENT_SESSION_ID)),
    agentSessionId: AGENT_SESSION_ID, operationId: 'multiline-composer', prompt })
  expect(fixture.writes).toEqual([bracketed(prompt), '\r'])
  const session = fixture.client.agentSessions()[0]!
  expect(session.terminalPromptSubmission).toMatchObject({
    submissionId: 'multiline-composer', payload: { acknowledged: true }, submit: { acknowledged: true }
  })
  expect(session.terminalPromptDelivery).toBeUndefined()
})

it('cancels a prompt queued behind another submission before Core claims new bytes', async () => {
  const fixture = await submitClient(READY_READINESS)
  const first = fixture.client.submitAgentPrompt({ ...agentPromptCondition(fixture.client.agentSession(AGENT_SESSION_ID)), agentSessionId: AGENT_SESSION_ID, operationId: 'first', prompt: 'first' })
  await vi.waitFor(() => expect(fixture.observeCalls()).toBe(1))
  const controller = new AbortController()
  const queued = fixture.client.submitAgentPrompt({ ...agentPromptCondition(fixture.client.agentSession(AGENT_SESSION_ID)), agentSessionId: AGENT_SESSION_ID, operationId: 'queued', prompt: 'cancelled', signal: controller.signal })
    .then(() => null, (error: unknown) => error)
  controller.abort()
  fixture.discardEvidence(); await first
  expect(await queued).toBe(controller.signal.reason)
  expect(fixture.writes).toEqual([bracketed('first'), '\r'])
  expect(fixture.client.agentSessions()[0]?.terminalPromptSubmission?.submissionId).toBe('first')
})
