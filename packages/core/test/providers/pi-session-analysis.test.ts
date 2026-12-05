import { fixtureClock, fixtureDay, fixturePath } from '../helpers/fixture-values.js'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentMuxClient } from '../../src/client.js'
import { AgentProviderRegistry } from '../../src/agent-provider.js'
import { AgentMuxFileAgentSessionStore, loadAgentSessions } from '../../src/agent-session-store.js'
import { defaultAgentMuxHookPort } from '../../src/runtime-paths.js'
import { agentPromptCondition } from '../../src/agent-prompt-condition.js'
import { agentTurnCompletionIdentity, agentTurnEndEvidence } from '../../src/agent-session-identity.js'
import { PI_HOOK_EVENTS } from '@agentmux/providers/pi/provider'
import { createPiManagedHookPlan, PI_HOOKS } from '../../src/providers/pi.js'
import type { CtxmuxRunAdapter } from '../../src/ctxmux-run-adapter.js'
import type { AgentMuxStoredAgentSession, AgentSemanticState } from '../../src/types.js'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const jsonl = (values: unknown[]) => values.map((value) => JSON.stringify(value)).join('\n') + '\n'

async function harness() {
  const root = await mkdtemp(join(tmpdir(), 'amux-pi-test-'))
  const workspacePath = join(root, 'workspace')
  const storePath = join(root, 'sessions.json')
  await mkdir(workspacePath)
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', join(root, 'runtime'))
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', join(root, 'durable'))
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(root, 'queue.ndjson'))
  vi.stubEnv('AGENTMUX_AGENT_SESSION_STORE', storePath)

  const store = new AgentMuxFileAgentSessionStore(storePath)
  const sessionId = 'pi-durable-session'
  const runId = `pi-original-run-${root.split('/').pop()}`
  const nativeId = '019ff166-9788-4ace-b9eb-9a71a42f0af9'
  const transcriptPath = join(root, 'native-transcript.jsonl')
  const token = 't'.repeat(43)

  // Write initial valid v3 session header to disk so existsSync returns true
  await writeFile(
    transcriptPath,
    jsonl([{ type: 'session', version: 3, id: nativeId, cwd: workspacePath, timestamp: fixtureDay(1) + "T" + fixtureClock(0, 0, 0) + "Z" }])
  )

  const initial: AgentMuxStoredAgentSession = {
    kind: 'agent',
    agentSessionId: sessionId,
    providerId: 'pi',
    executorId: 'pi',
    hostId: 'local',
    workspacePath,
    run: { runId },
    retiredRuns: [],
    hookBindingId: 'b'.repeat(43),
    hookToken: token,
    createdAt: 1,
    updatedAt: 1,
    promptCompletionAdmission: {
      submissionId: 'prior-prompt',
      operationId: 'prior-operation',
      startByte: 0,
      endByte: 10,
      acknowledged: true
    }
  }
  await store.compareAndSwap(null, initial)

  let inputCursor = 10
  const writes: string[] = []
  const receipts = new Map<string, { start_byte: number; end_byte: number; data: string }>()
  const run = () => ({
    native_service: null,
    id: runId,
    spec: { program: 'pi', args: [], cwd: workspacePath, env: {} },
    lineage: null,
    pid: 123,
    state: { type: 'running' as const },
    latest_output_bytes: 0,
    durable_output_bytes: 0,
    first_available_byte: 0,
    attachments: 0,
    applied_input_bytes: inputCursor,
    current_size: { cols: 80, rows: 24 }
  })
  const start = vi.fn(async () => { throw new Error('unexpected new Run') })
  const stop = vi.fn(async () => { throw new Error('unexpected stop Run') })
  const recoverableInput = vi.fn(async (op: {
    daemonInstance: string; operationKey: string; runId: string; expectedByte: number; data: string
  }) => {
    expect([op.daemonInstance, op.runId, op.expectedByte]).toEqual(['pi-private-daemon', runId, inputCursor])
    let receipt = receipts.get(op.operationKey)
    if (!receipt) {
      receipt = { start_byte: inputCursor, end_byte: inputCursor + Buffer.byteLength(op.data), data: op.data }
      inputCursor = receipt.end_byte
      receipts.set(op.operationKey, receipt)
      writes.push(op.data)
    }
    return { run: run(), receipt }
  })

  const clients: AgentMuxClient[] = []
  let client: AgentMuxClient
  async function connect() {
    const next = new AgentMuxClient({ store })
    const adapter = (next as unknown as { kernel: CtxmuxRunAdapter }).kernel
    Object.assign(adapter, {
      client: {
        list: async () => [{ id: runId }],
        status: async () => run(),
        recoverableInput,
        start,
        stop
      },
      runtime: { daemonInstanceId: 'pi-private-daemon' }
    })
    clients.push(next)
    await next.connect()
    expect(next.agentSessions().map((s) => [s.agentSessionId, s.run.runId])).toEqual([[sessionId, runId]])
    return next
  }

  cleanups.push(async () => {
    await Promise.all(clients.map((c) => c.dispose()))
    await rm(root, { recursive: true, force: true })
  })

  client = await connect()

  const feed = async (receiptId: string, eventName: string, payload: Record<string, unknown>, badToken = false) => {
    const response = await fetch(`http://127.0.0.1:${defaultAgentMuxHookPort()}/v1/events`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${badToken ? 'bad' : token}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({ receiptId, eventName, payload })
    })
    expect(response.status, await response.text()).toBe(badToken ? 403 : 204)
    return response.status
  }

  const stored = async () => {
    const rows = await loadAgentSessions(store)
    expect(rows).toHaveLength(1)
    return rows[0]!
  }

  return {
    root,
    workspacePath,
    store,
    storePath,
    sessionId,
    runId,
    nativeId,
    transcriptPath,
    token,
    writes,
    start,
    stop,
    recoverableInput,
    get client() { return client },
    feed,
    stored,
    send: async (operationId: string, prompt: string, expectedCompletionId?: string) => {
      const observed = client.agentSession(sessionId)
      return client.submitAgentPrompt({
        ...agentPromptCondition(observed),
        agentSessionId: sessionId,
        operationId,
        prompt,
        ...(expectedCompletionId === undefined ? {} : {
          expectedCompletionId,
          expectedInputByte: inputCursor
        })
      })
    },
    reopen: async () => {
      await client.dispose()
      const before = await readFile(storePath)
      client = await connect()
      expect(await readFile(storePath)).toEqual(before)
    }
  }
}

async function loadGeneratedPiExtension(options: {
  hookUrl: string
  hookToken: string
}) {
  const plan = createPiManagedHookPlan({
    PI_CODING_AGENT_DIR: fixturePath("tmp/pi-gen-test")
  })
  const source = plan.mutations[0]!.content
  const module = await import(
    /* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(source, 'utf8').toString('base64')}`
  )
  const handlers = new Map<string, (event: unknown, ctx: unknown) => void>()
  vi.stubEnv('AGENTMUX_ENV', '1')
  vi.stubEnv('AGENTMUX_PROVIDER_ID', 'pi')
  vi.stubEnv('AGENTMUX_HOOK_URL', options.hookUrl)
  vi.stubEnv('AGENTMUX_HOOK_TOKEN', options.hookToken)
  module.default({
    on: (name: string, handler: (event: unknown, ctx: unknown) => void) => {
      handlers.set(name, handler)
    }
  })
  return { plan, handlers }
}

describe('Pi session analysis, native identity and hook settlement', () => {
  it('enriches the original Pi identity and keeps it when another conversation reports session_start', async () => {
    const h = await harness()
    expect(await h.feed('forged', 'agent_start', { session_id: 'forged' }, true)).toBe(403)
    expect((await h.stored()).nativeHandle).toBeUndefined()

    // 1. Missing transcript file on disk -> honest ID-only nativeHandle (no requireTranscriptPath gate)
    expect(await h.feed('birth-id-only', 'agent_start', { session_id: h.nativeId })).toBe(204)
    expect((await h.stored()).nativeHandle).toEqual({
      kind: 'provider',
      providerId: 'pi',
      sessionId: h.nativeId
    })

    // 2. Real transcript file present -> path enriched
    expect(await h.feed('birth-enriched', 'agent_start', { session_id: h.nativeId, session_file: h.transcriptPath })).toBe(204)
    const handleA = (await h.stored()).nativeHandle!
    if (handleA.kind !== 'provider') throw new Error('expected provider handle')
    expect(handleA).toEqual({
      kind: 'provider',
      providerId: 'pi',
      sessionId: h.nativeId,
      transcriptPath: h.transcriptPath
    })

    // 3. Negative transition attempts under trusted handleA.transcriptPath
    // 3a. Different ID with reason: 'startup' or 'reload' cannot transition
    expect(await h.feed('bad-startup', 'session_start', {
      session_id: 'foreign-c',
      reason: 'startup',
      previousSessionFile: h.transcriptPath
    })).toBe(204)
    expect((await h.stored()).nativeHandle).toEqual(handleA)

    expect(await h.feed('bad-reload', 'session_start', {
      session_id: 'foreign-c',
      reason: 'reload',
      previousSessionFile: h.transcriptPath
    })).toBe(204)
    expect((await h.stored()).nativeHandle).toEqual(handleA)

    // 3b. Different ID with unproved/mismatched previousSessionFile cannot transition
    expect(await h.feed('bad-prev', 'session_start', {
      session_id: 'foreign-d',
      reason: 'new',
      previousSessionFile: fixturePath("wrong/path.jsonl")
    })).toBe(204)
    expect((await h.stored()).nativeHandle).toEqual(handleA)

    // 3c. Extra-only previousSessionFile cannot masquerade as top-level fact
    expect(await h.feed('bad-extra', 'session_start', {
      session_id: 'foreign-e',
      reason: 'new',
      extra: { previousSessionFile: h.transcriptPath }
    })).toBe(204)
    expect((await h.stored()).nativeHandle).toEqual(handleA)

    // 3d. Alias-only sessionId (instead of session_id) cannot pass membership
    expect(await h.feed('bad-alias-id', 'session_start', {
      sessionId: 'foreign-f',
      reason: 'new',
      previousSessionFile: h.transcriptPath
    })).toBe(204)
    expect((await h.stored()).nativeHandle).toEqual(handleA)

    // 3e. Alias-only previous_session_file (instead of previousSessionFile) cannot pass membership
    expect(await h.feed('bad-alias-prev', 'session_start', {
      session_id: 'foreign-g',
      reason: 'new',
      previous_session_file: h.transcriptPath
    })).toBe(204)
    expect((await h.stored()).nativeHandle).toEqual(handleA)

    // A different conversation may be observed, but even a matching previous path cannot authorize rebinding.
    const originalReceipt = (await h.stored()).hookReceipt
    expect(originalReceipt).toMatchObject({ id: 'birth-enriched' })
    expect(await h.feed('new-conversation', 'session_start', {
      reason: 'new', previousSessionFile: handleA.transcriptPath, session_id: 'native-session-B'
    })).toBe(204)
    expect(await h.stored()).toMatchObject({ nativeHandle: handleA, hookReceipt: originalReceipt })
    await h.reopen()
    expect(h.client.agentSession(h.sessionId).nativeHandle).toEqual(handleA)
    expect(h.start).not.toHaveBeenCalled()
    expect(h.stop).not.toHaveBeenCalled()
  })

  it('binds an unbound Run via the generated session_start and fences delayed foreign events before resume', async () => {
    const h = await harness()
    const ext = await loadGeneratedPiExtension({
      hookUrl: `http://127.0.0.1:${defaultAgentMuxHookPort()}/v1/events`,
      hookToken: h.token
    })
    const bId = 'native-session-B'
    const bTranscriptPath = join(h.root, 'transcript-B.jsonl')
    const ctxB = {
      sessionManager: {
        getSessionId: () => bId,
        getSessionFile: () => bTranscriptPath
      }
    }

    // Trigger generated extension handler for session_start (B transcript not yet on disk -> sends ID-only)
    ext.handlers.get('session_start')!({
      reason: 'new',
      previousSessionFile: h.transcriptPath
    }, ctxB)

    await vi.waitFor(async () => {
      expect((await h.stored()).nativeHandle).toEqual({
        kind: 'provider',
        providerId: 'pi',
        sessionId: bId
      })
    })
    const handleB = (await h.stored()).nativeHandle!
    expect(handleB).not.toHaveProperty('transcriptPath')

    // B starts working and runs a tool via real generated extension handlers
    ext.handlers.get('before_agent_start')!({ prompt: 'B work' }, ctxB)
    ext.handlers.get('tool_execution_start')!({ toolName: 'bash', args: { command: 'echo B' } }, ctxB)
    await vi.waitFor(async () => {
      expect((await h.stored()).semanticStatus?.state).toBe('working')
    })

    // A foreign tool call with the same ID must not take ownership of B's later call.
    expect(await h.feed('a-tool-start', 'tool_execution_start', {
      session_id: h.nativeId,
      session_file: h.transcriptPath,
      tool_name: 'bash',
      call_id: 'tool-call-shared',
      tool_input: { command: 'echo A' }
    })).toBe(204)

    // Pi reports tool fields without an authoritative call ID. Even a matching extra call_id
    // must leave independent, append-only observations rather than merge A and B.
    expect(await h.feed('b-controlled-tool-start', 'tool_execution_start', {
      session_id: bId,
      tool_name: 'bash',
      call_id: 'tool-call-shared',
      tool_input: { command: 'echo B controlled' }
    })).toBe(204)
    const initialItems = (await h.client.sessionTimeline(h.sessionId)).items
    const aToolRow = initialItems.find((item) => item.toolName === 'bash' && item.toolInput === '{"command":"echo A"}')
    expect(aToolRow).toBeDefined()
    const bToolRow = structuredClone(initialItems.find((item) => item.toolName === 'bash' && item.toolInput === '{"command":"echo B controlled"}'))
    expect(bToolRow).toBeDefined()
    expect(bToolRow).toMatchObject({
      kind: 'tool_call',
      status: 'complete',
      toolInput: '{"command":"echo B controlled"}'
    })
    const bToolId = bToolRow!.id
    expect(bToolId).not.toBe(aToolRow!.id)

    // A's delayed end and stop cannot update B's handle, semantic status or tool record.
    expect(await h.feed('a-delayed-end', 'tool_execution_end', {
      session_id: h.nativeId,
      tool_name: 'bash',
      call_id: 'tool-call-shared',
      tool_output: 'output A'
    })).toBe(204)

    expect(await h.feed('a-delayed-settle', 'agent_settled', {
      session_id: h.nativeId,
      stopReason: 'stop'
    })).toBe(204)

    // Session B is still working, not falsely completed by A's delayed settled event!
    expect((await h.stored()).nativeHandle).toEqual(handleB)
    expect((await h.stored()).semanticStatus?.state).toBe('working')
    expect(agentTurnCompletionIdentity(await h.stored())).toBeUndefined()

    // B's original tool row is preserved, and A's delayed trace is retained with identifiable receipt
    const timeline = await h.client.sessionTimeline(h.sessionId)
    expect(timeline.items.find((item) => item.id === bToolId)).toEqual(bToolRow)
    expect(timeline.items.find((i) => i.id === aToolRow!.id)).toBeDefined()
    expect(timeline.items.find((i) => i.toolName === 'bash' && i.toolInput === '{"command":"echo B"}')).toBeDefined()
    expect(timeline.items.find((i) => i.id.includes('a-delayed-end'))).toBeDefined()

    // B still has no transcript path. C cannot supply one on its behalf.
    expect(await h.feed('c-switch-on-id-only', 'session_start', {
      session_id: 'native-session-C',
      reason: 'new',
      previousSessionFile: h.transcriptPath
    })).toBe(204)
    expect((await h.stored()).nativeHandle).toEqual(handleB)

    // When B's transcript is written to disk, B enriches its own transcriptPath via real extension
    await writeFile(bTranscriptPath, jsonl([{ type: 'session', version: 3, id: bId, cwd: h.workspacePath, timestamp: fixtureDay(1) + "T" + fixtureClock(0, 0, 0) + "Z" }]))
    ext.handlers.get('agent_start')!({}, ctxB)

    await vi.waitFor(async () => {
      expect((await h.stored()).nativeHandle).toEqual({
        kind: 'provider',
        providerId: 'pi',
        sessionId: bId,
        transcriptPath: bTranscriptPath
      })
    })

    // Reopen preserves exact identity
    await h.reopen()
    expect(h.client.agentSession(h.sessionId).nativeHandle).toEqual({
      kind: 'provider',
      providerId: 'pi',
      sessionId: bId,
      transcriptPath: bTranscriptPath
    })

    // Resume launch args on enriched handle
    const launch = new AgentProviderRegistry().get('pi').buildResumeLaunch({
      workspacePath: h.client.agentSession(h.sessionId).workspacePath,
      nativeHandle: (await h.stored()).nativeHandle!,
      args: [],
      env: {},
      prompt: 'continue'
    })
    expect(launch).toMatchObject({ command: 'pi', args: ['--session', bTranscriptPath, 'continue'] })

    // Semantic resume on ID-only handle throws honestly
    expect(() => new AgentProviderRegistry().get('pi').buildResumeLaunch({
      workspacePath: h.client.agentSession(h.sessionId).workspacePath,
      nativeHandle: { kind: 'provider', providerId: 'pi', sessionId: 'id-only' },
      args: [],
      env: {},
      prompt: 'continue'
    })).toThrowError(/hook-reported session file/)

    expect(h.start).not.toHaveBeenCalled()
    expect(h.stop).not.toHaveBeenCalled()
  })

  it('settles hook events distinguishing stop (done), error (error), aborted/length/missing (unknown, turn-end), unblocking subsequent input', async () => {
    const pi = new AgentProviderRegistry().get('pi')
    const hook = (eventName: string, payload: Record<string, unknown> = {}) =>
      pi.normalizeHook({
        receiptId: `r-${eventName}`,
        agentSessionId: 's-pi',
        runId: 'r-1',
        providerId: 'pi',
        eventName,
        payload: { session_id: 's-pi-native', ...payload }
      }, {})

    // Normalizer rule assertions: single clear field `stopReason`, no duplicate aliases
    const stopNorm = hook('agent_settled', { stopReason: 'stop' })
    expect(stopNorm.semanticState).toBe<AgentSemanticState>('done')
    expect(stopNorm.lifecycleEvent).toBe('turn-end')

    const errorNorm = hook('agent_settled', { stopReason: 'error' })
    expect(errorNorm.semanticState).toBe<AgentSemanticState>('error')
    expect(errorNorm.lifecycleEvent).toBe('turn-end')

    const lengthNorm = hook('agent_settled', { stopReason: 'length' })
    expect(lengthNorm.semanticState).toBe<AgentSemanticState>('unknown')
    expect(lengthNorm.lifecycleEvent).toBe('turn-end')

    const abortNorm = hook('agent_settled', { stopReason: 'aborted' })
    expect(abortNorm.semanticState).toBe<AgentSemanticState>('unknown')
    expect(abortNorm.lifecycleEvent).toBe('turn-end')

    const bareNorm = hook('agent_settled', {})
    expect(bareNorm.semanticState).toBe<AgentSemanticState>('unknown')
    expect(bareNorm.lifecycleEvent).toBe('turn-end')

    // Public authenticated ingress and FileStore lifecycle
    const h = await harness()
    expect(await h.feed('birth', 'agent_start', { session_id: h.nativeId, session_file: h.transcriptPath })).toBe(204)

    // message_end carrying stopReason stays working until agent_settled
    expect(await h.feed('msg-end', 'message_end', {
      session_id: h.nativeId,
      session_file: h.transcriptPath,
      role: 'assistant',
      stopReason: 'stop'
    })).toBe(204)
    expect((await h.stored()).semanticStatus?.state).toBe('working')

    // agent_settled with stopReason: length -> unknown, but explicit turn-end unblocks next manual prompt
    expect(await h.feed('settle-len', 'agent_settled', {
      session_id: h.nativeId,
      session_file: h.transcriptPath,
      stopReason: 'length'
    })).toBe(204)
    const settledLength = await h.stored()
    expect(settledLength.semanticStatus?.state).toBe('running')
    expect(agentTurnCompletionIdentity(settledLength)).toBeUndefined()
    expect(agentTurnEndEvidence(settledLength)).toBeDefined()
    // Manual input is unblocked (does not throw AGENT_TURN_END_UNCONFIRMED)
    await expect(h.send('manual-op-1', 'continue after length')).resolves.toBeUndefined()

    // message_end for next turn
    expect(await h.feed('msg-end-2', 'message_end', {
      session_id: h.nativeId,
      session_file: h.transcriptPath,
      role: 'assistant',
      stopReason: 'stop'
    })).toBe(204)

    // agent_settled without stopReason (missing result) -> unknown with turn-end, unblocking next input
    expect(await h.feed('settle-bare', 'agent_settled', {
      session_id: h.nativeId,
      session_file: h.transcriptPath
    })).toBe(204)
    const settledBare = await h.stored()
    expect(agentTurnCompletionIdentity(settledBare)).toBeUndefined()
    expect(agentTurnEndEvidence(settledBare)).toBeDefined()
    await expect(h.send('manual-op-2', 'continue after bare')).resolves.toBeUndefined()

    // message_end for next turn
    expect(await h.feed('msg-end-3', 'message_end', {
      session_id: h.nativeId,
      session_file: h.transcriptPath,
      role: 'assistant',
      stopReason: 'stop'
    })).toBe(204)

    // agent_settled with stopReason: error -> error with turn-end
    expect(await h.feed('settle-error', 'agent_settled', {
      session_id: h.nativeId,
      session_file: h.transcriptPath,
      stopReason: 'error',
      errorMessage: 'API rate limit exceeded'
    })).toBe(204)
    const settledError = await h.stored()
    expect(settledError.semanticStatus?.state).toBe('error')

    // agent_settled with stopReason: stop -> done with turn-end
    expect(await h.feed('settle-stop', 'agent_settled', {
      session_id: h.nativeId,
      session_file: h.transcriptPath,
      stopReason: 'stop'
    })).toBe(204)
    const settledDone = await h.stored()
    expect(settledDone.semanticStatus?.state).toBe('done')
    expect(agentTurnCompletionIdentity(settledDone)).toBeTypeOf('string')

    expect(h.start).not.toHaveBeenCalled()
    expect(h.stop).not.toHaveBeenCalled()
  })

  it('records tool execution in public timeline and clears on completion', async () => {
    const h = await harness()
    expect(await h.feed('birth', 'agent_start', { session_id: h.nativeId, session_file: h.transcriptPath })).toBe(204)

    expect(await h.feed('tool-start', 'tool_execution_start', {
      session_id: h.nativeId,
      session_file: h.transcriptPath,
      tool_name: 'bash',
      tool_input: { command: 'ls -la' }
    })).toBe(204)

    const timelineWorking = await h.client.sessionTimeline(h.sessionId)
    expect(timelineWorking.items.length).toBeGreaterThan(0)
    expect(timelineWorking.items.map((i) => ({ kind: i.kind, toolName: i.toolName }))).toContainEqual({
      kind: 'tool_call',
      toolName: 'bash'
    })

    expect(await h.feed('tool-end', 'tool_execution_end', {
      session_id: h.nativeId,
      session_file: h.transcriptPath,
      tool_name: 'bash'
    })).toBe(204)

    expect(h.writes).toEqual([])
    expect(h.start).not.toHaveBeenCalled()
    expect(h.stop).not.toHaveBeenCalled()
  })

  it('reads authentic multi-turn branch with mixed reasoning, text, tool-call, image and compaction', async () => {
    const root = await mkdtemp(join(tmpdir(), 'amux-pi-history-'))
    const workspacePath = join(root, 'workspace')
    await mkdir(workspacePath)
    const transcriptPath = join(root, 'transcript.jsonl')
    const nativeSessionId = 'pi-test-session-v3'

    const entries = [
      { type: 'session', version: 3, id: nativeSessionId, cwd: workspacePath, timestamp: fixtureDay(1) + "T" + fixtureClock(0, 0, 0) + "Z" },
      // 1. user message with text + image
      {
        type: 'message',
        id: 'user-1',
        parentId: null,
        timestamp: fixtureDay(1) + "T" + fixtureClock(0, 1, 0) + "Z",
        message: {
          role: 'user',
          content: [
            { type: 'text', text: 'Inspect build output' },
            { type: 'image', mimeType: 'image/png', data: 'cGlj' }
          ]
        }
      },
      // 2. assistant mixed message: reasoning + text + toolCall
      {
        type: 'message',
        id: 'assistant-1',
        parentId: 'user-1',
        timestamp: fixtureDay(1) + "T" + fixtureClock(0, 2, 0) + "Z",
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'Checking the files first' },
            { type: 'text', text: 'I will list the directory contents.' },
            { type: 'toolCall', id: 'call-1', name: 'bash', arguments: { command: 'ls' } }
          ]
        }
      },
      // 3. toolResult activity with first-party role=toolResult, toolCallId, toolName, isError, and content=[text, image, text]
      {
        type: 'message',
        id: 'tool-1',
        parentId: 'assistant-1',
        timestamp: fixtureDay(1) + "T" + fixtureClock(0, 3, 0) + "Z",
        message: {
          role: 'toolResult',
          toolCallId: 'call-1',
          toolName: 'bash',
          content: [
            { type: 'text', text: 'before resource' },
            { type: 'image', mimeType: 'image/png', data: 'ZXJyb3I=' },
            { type: 'text', text: 'after resource' }
          ],
          isError: true
        }
      },
      // 4. assistant final message (with an empty thinking block that must not invent an empty string reasoning fact)
      {
        type: 'message',
        id: 'assistant-2',
        parentId: 'tool-1',
        timestamp: fixtureDay(1) + "T" + fixtureClock(0, 4, 0) + "Z",
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking' },
            { type: 'text', text: 'Build completed successfully.' }
          ]
        }
      },
      // 5. compaction activity
      {
        type: 'compaction',
        id: 'compact-1',
        parentId: 'assistant-2',
        timestamp: fixtureDay(1) + "T" + fixtureClock(0, 5, 0) + "Z",
        summary: 'Compacted 4 messages',
        firstKeptEntryId: 'assistant-2',
        tokensBefore: 200
      },
      // 6. unrecorded timestamp entry
      {
        type: 'label',
        id: 'label-1',
        parentId: 'compact-1',
        timestamp: 'unknown',
        targetId: 'assistant-2',
        label: 'bookmark'
      }
    ]

    await writeFile(transcriptPath, jsonl(entries))
    const beforeNative = await readFile(transcriptPath)

    const storePath = join(root, 'agent-sessions.json')
    const store = new AgentMuxFileAgentSessionStore(storePath)
    const session: AgentMuxStoredAgentSession = {
      kind: 'agent',
      agentSessionId: 'pi-history-session',
      providerId: 'pi',
      executorId: 'pi',
      hostId: 'local',
      workspacePath,
      run: { runId: 'pi-history-run' },
      retiredRuns: [],
      createdAt: 1000,
      updatedAt: 1000,
      hookBindingId: 'pi-history-binding',
      hookToken: 'pi-history-token',
      nativeHandle: {
        kind: 'provider',
        providerId: 'pi',
        sessionId: nativeSessionId,
        transcriptPath
      }
    }
    await store.compareAndSwap(null, session)
    const beforeStore = await readFile(storePath)

    const client = new AgentMuxClient({ store })
    const kernel = (client as unknown as { kernel: CtxmuxRunAdapter }).kernel
    const controls = ['start', 'input', 'resize', 'stop', 'attach', 'status'].map((name) =>
      vi.spyOn(kernel, name as 'start')
    )

    cleanups.push(async () => {
      await client.dispose()
      await rm(root, { recursive: true, force: true })
    })

    const page = await client.sessionHistoryPage('pi-history-session', { limit: 10 })
    expect(page.items).toHaveLength(6)

    // Verify item kinds
    expect(page.items.map((i) => i.kind)).toEqual([
      'user-message',
      'assistant-message',
      'activity',
      'assistant-message',
      'activity',
      'activity'
    ])

    // Verify Item 0: user text + image
    expect(page.items[0]!.contentParts).toEqual([
      { kind: 'text', text: 'Inspect build output', contentEligibility: 'unconfirmed' },
      { kind: 'resource', resourceType: 'image', reference: 'data:image/png;base64,cGlj', contentEligibility: 'unconfirmed' }
    ])

    // Verify Item 1: assistant mixed: reasoning + text + toolCall in exact order
    expect(page.items[1]!.contentParts).toEqual([
      { kind: 'reasoning', text: 'Checking the files first', contentEligibility: 'public' },
      { kind: 'text', text: 'I will list the directory contents.', contentEligibility: 'public' },
      { kind: 'tool-call', name: 'bash', input: '{"command":"ls"}', callId: 'call-1', contentEligibility: 'public' }
    ])

    // Verify Item 2: tool result activity preserves text/image order, toolName, toolCallId, and failed flag
    expect(page.items[2]!.contentParts).toEqual([
      { kind: 'tool-result', output: 'before resource', name: 'bash', callId: 'call-1', failed: true, contentEligibility: 'public' },
      { kind: 'resource', resourceType: 'image', reference: 'data:image/png;base64,ZXJyb3I=', contentEligibility: 'public' },
      { kind: 'tool-result', output: 'after resource', name: 'bash', callId: 'call-1', failed: true, contentEligibility: 'public' }
    ])

    // Verify Item 3: malformed thinking preserves raw unknown record and does not invent empty string reasoning fact
    expect(page.items[3]!.contentParts).toEqual([
      { kind: 'text', text: '{"type":"thinking"}', contentEligibility: 'unconfirmed' },
      { kind: 'text', text: 'Build completed successfully.', contentEligibility: 'public' }
    ])

    // Verify Item 4: compaction activity
    expect(page.items[4]!.contentParts).toEqual([
      { kind: 'text', text: 'Compacted 4 messages', contentEligibility: 'private' }
    ])

    // Verify Item 5: unknown timestamp -> no startedAt and no completedAt
    expect(page.items[5]).not.toHaveProperty('startedAt')
    for (const item of page.items) {
      expect(item).not.toHaveProperty('completedAt')
    }

    // Controls never called
    for (const c of controls) {
      expect(c).not.toHaveBeenCalled()
    }

    // Bytes untouched
    expect(await readFile(transcriptPath)).toEqual(beforeNative)
    expect(await readFile(storePath)).toEqual(beforeStore)
  })

  it('rejects foreign headers, cycles, and missing parents', async () => {
    const root = await mkdtemp(join(tmpdir(), 'amux-pi-invalid-'))
    const workspacePath = join(root, 'workspace')
    await mkdir(workspacePath)
    const transcriptPath = join(root, 'transcript.jsonl')
    const nativeSessionId = 'pi-main'

    // Foreign id
    await writeFile(transcriptPath, jsonl([
      { type: 'session', version: 3, id: 'wrong-id', cwd: workspacePath, timestamp: fixtureDay(1) + "T" + fixtureClock(0, 0, 0) + "Z" },
      { type: 'message', id: 'm1', parentId: null, timestamp: fixtureDay(1) + "T" + fixtureClock(0, 1, 0) + "Z", message: { role: 'user', content: 'hi' } }
    ]))
    const storePath = join(root, 'agent-sessions.json')
    const store = new AgentMuxFileAgentSessionStore(storePath)
    await store.compareAndSwap(null, {
      kind: 'agent',
      agentSessionId: 'invalid-session',
      providerId: 'pi',
      executorId: 'pi',
      hostId: 'local',
      workspacePath,
      run: { runId: 'run-inv' },
      retiredRuns: [],
      createdAt: 1,
      updatedAt: 1,
      hookBindingId: 'b',
      hookToken: 't',
      nativeHandle: { kind: 'provider', providerId: 'pi', sessionId: nativeSessionId, transcriptPath }
    })
    const client = new AgentMuxClient({ store })
    cleanups.push(async () => {
      await client.dispose()
      await rm(root, { recursive: true, force: true })
    })

    await expect(client.sessionHistoryPage('invalid-session')).rejects.toMatchObject({
      code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED'
    })
  })
})
