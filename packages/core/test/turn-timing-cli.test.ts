import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { codexTimingKey } from '../../providers/src/codex/decode-timing.js'
import { AgentMuxRpcService } from '../src/public-rpc-service.js'
import { reportDecodeTiming } from '../src/decode-timing.js'
import { core, historyReaderFixture } from './fixtures/session-history-reader.js'
import { fixtureEpoch } from './helpers/fixture-values.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

it('reads only the original Codex response clocks through the compiled history CLI and Unix RPC', async () => {
  const f = await historyReaderFixture(true, false, 'private-captured', false, 'codex')
  const server = new core.AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'),
    coreClients: () => [{ hostId: 'local', client: f.client }] })
  try {
    vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', f.root)
    vi.stubEnv('CODEX_HOME', f.root)
    const turnStartedAt = fixtureEpoch(1), thread = 'original-native', session = 'private-shared'
    const turn = 'private-turn', call = 'private-call', response = 'private-response'
    const row = (offset: number, type: string, payload: object) => ({
      timestamp: new Date(turnStartedAt + offset).toISOString(), type, payload
    })
    const usage = (offset: number, response_id: string, output_tokens: number) => row(offset, 'token_usage_record', {
      thread_id: thread, session_id: session, turn_id: turn, response_id, usage: { output_tokens }
    })
    const transcript = [
      row(-100, 'session_meta', { id: thread, session_id: session, cwd: f.root, subagent_history_start_ordinal: 3 }),
      // Inherited rows may be stamped with the same native thread and session.
      row(-80, 'event_msg', { type: 'task_started', turn_id: turn }),
      usage(-10, 'private-inherited', 99),
      row(0, 'event_msg', { type: 'task_started', turn_id: turn }),
      row(120, 'response_item', { type: 'function_call', call_id: call, name: 'lookup',
        arguments: JSON.stringify({ query: 'private-input' }) }),
      usage(130, response, 17),
      row(180, 'response_item', { type: 'function_call_output', call_id: call, output: 'private-result' }),
      row(330, 'response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'private-body' }] }),
      usage(340, 'private-unmeasured', 23),
      row(350, 'event_msg', { type: 'task_complete', turn_id: turn, time_to_first_token_ms: 40, duration_ms: 350 })
    ].map((record, ordinal) => JSON.stringify({ ...record, ordinal }) + '\n').join('')
    await writeFile(f.transcript, transcript)
    const store = await readFile(f.storePath)
    const key = codexTimingKey(thread, turn, response)!
    reportDecodeTiming(key, 45, 68)
    await server.start()
    const run = (source: string, ...options: string[]) => runCompiledObjectCli([
      '--endpoint', `unix:${server.path}`, 'agent', 'history', '--host', 'local', '--session', f.session.agentSessionId,
      '--source', source, '--kind', 'turn-timing', ...options
    ], objectCliEnvironment(f.root, { NODE_NO_WARNINGS: '1' }))
    const full = await run('native', '--timing-details')
    expect(full.code, full.stderr).toBe(0)
    expect(full.stderr).toBe('')
    const page = JSON.parse(full.stdout)
    expect(page).toMatchObject({ ok: true, operation: 'agent.history', result: { ...f.reference, source: 'native',
      nativeSource: { providerId: 'codex', nativeSessionId: thread }, kind: 'turn-timing', items: [], nextCursor: null } })
    const latest = { turnStartedAt, ordinal: 2, reportedAt: turnStartedAt + 340, outputTokens: 23, toolCalls: 0 }
    expect(page.result.turnTiming).toEqual({ truncated: false, responses: [
      { turnStartedAt, ordinal: 1, reportedAt: turnStartedAt + 130, outputTokens: 17, toolCalls: 1, repeatedToolCalls: 0,
        firstTokenMs: 40, toolWallMs: 60, generationMs: 45, engineMs: 68 }, latest
    ] })
    expect(full.stdout).not.toContain('private-')
    expect(full.stdout).not.toContain(key)
    const original = await run('native')
    expect(original.code, original.stderr).toBe(0)
    const basic = JSON.parse(original.stdout).result.turnTiming
    expect(basic.responses[0]).not.toHaveProperty('repeatedToolCalls')
    expect(basic.responses[0]).toMatchObject({ ordinal: 1, generationMs: 45, engineMs: 68 })
    const tail = await run('native', '--limit', '1')
    expect(tail.code, tail.stderr).toBe(0)
    expect(JSON.parse(tail.stdout).result.turnTiming).toEqual({ truncated: true, responses: [latest] })
    for (const invalid of [await run('captured'), await run('native', '--cursor', 'older')]) {
      expect(invalid.code).toBe(1)
      expect(JSON.parse(invalid.stderr)).toMatchObject({ ok: false, error: { code: 'INVALID_AGENT_SESSION_HISTORY_OPTIONS' } })
    }
    const forwardRpc = vi.fn(async (_method: string, _input: unknown) => page.result)
    const remote = new AgentMuxRpcService({ coreClients: () => [
      { hostId: 'remote', client: Object.assign(Object.create(f.client), { forwardRpc }) }
    ] })
    const request = { ...f.reference, hostId: 'remote', source: 'native', kind: 'turn-timing', timingDetails: true } as const
    expect(await remote.call('agent.history', request)).toEqual({ ...page.result, hostId: 'remote' })
    expect(forwardRpc.mock.calls[0]?.[1]).toMatchObject({ ...request, hostId: 'local' })
    const { timingDetails: _details, ...legacy } = request
    await expect(remote.call('agent.history', legacy)).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
    for (const wrong of [{ hostId: 'foreign' }, { agentSessionId: 'different' }, { turnTiming: { ...page.result.turnTiming, raw: 'private' } }]) {
      forwardRpc.mockResolvedValueOnce({ ...page.result, ...wrong })
      await expect(remote.call('agent.history', request)).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
    }
    expect(await readFile(f.storePath)).toEqual(store)
    expect(await readFile(f.transcript, 'utf8')).toBe(transcript)
  } finally {
    try { await server.stop() } finally { await f.close() }
  }
})
