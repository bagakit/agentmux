import { fixturePath as _tailFixturePath } from "../../../test/fixture-values.mjs"
import { outputProviders } from '@agentmux/providers/machine-output'
import { fixtureEpoch } from './helpers/fixture-values.js'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { parseTerminalFrontendObservation, type AgentTerminalFrontendObservation } from '../src/agent-terminal-frontend.js'
import { runCodexManaged } from '../src/providers/codex-managed-run.js'

const boundary = vi.hoisted(() => ({ spawn: vi.fn(), listeners: vi.fn(), publish: vi.fn(), timing: vi.fn(), handlers: undefined as any }))
vi.mock('node:child_process', () => ({ spawn: boundary.spawn }))
vi.mock('../src/agent-native-process.js', () => ({ nativeProcessTcpListeners: boundary.listeners, nativeProcessBirth: async () => 'original' }))
vi.mock('../src/decode-timing.js', () => ({ reportDecodeTiming: boundary.timing }))
vi.mock('../src/providers/codex-managed-frontend.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/providers/codex-managed-frontend.js')>(),
  CODEX_NATIVE_TOKEN_ENV: 'AGENTMUX_CODEX_ACTOR_TOKEN',
  CODEX_ACTOR_ID_ENV: 'AGENTMUX_CODEX_ACTOR_ID', CODEX_ACTOR_LIFECYCLE_ENV: 'AGENTMUX_CODEX_ACTOR_LIFECYCLE',
  openCodexFrontendControl: async (_token: string, _identity: unknown, handlers: unknown) => {
    boundary.handlers = handlers
    return { publish: boundary.publish, close: async () => {} }
  }
}))
vi.mock('@agentmux/providers/codex/native-rpc', () => ({ connectCodexNativeActor: async () => ({
  request: async (method: string) => method === 'account/read' ? { account: null, requiresOpenaiAuth: false } : ({ thread: { id: 'original-native', sessionId: 'original-session', canAcceptDirectInput: true }, cwd: process.cwd() }), dispose() {}, isConnected: () => true
}) }))

class Child extends EventEmitter {
  exitCode = null
  signalCode = null
  stderr = new PassThrough()
  kill = vi.fn(() => { this.stderr.end(); return true })
}
let children: Child[], pending: Promise<number> | undefined, originalBytes: Buffer[]
const current = (): AgentTerminalFrontendObservation => boundary.handlers.current()
async function start() {
  pending = runCodexManaged({ command: 'private-provider', create: {}, serverConfig: [], frontendArgs: [] })
  await vi.waitFor(() => expect(current()?.state).toBe('attached'))
  return children[1]!
}
beforeEach(() => {
  boundary.spawn.mockClear(); boundary.timing.mockClear()
  vi.stubEnv('RUST_LOG', undefined); vi.stubEnv('LOG_FORMAT', undefined)
  children = []; originalBytes = []; boundary.publish.mockClear(); boundary.handlers = undefined
  boundary.listeners.mockReset().mockResolvedValue([{ endpoint: 'ws://127.0.0.1:12345' }])
  vi.stubEnv('AGENTMUX_CODEX_ACTOR_TOKEN', 'private-token')
  vi.stubEnv('AGENTMUX_CODEX_ACTOR_ID', 'original-actor')
  vi.stubEnv('AGENTMUX_CODEX_ACTOR_LIFECYCLE', 'original-lifecycle')
  boundary.spawn.mockImplementation(() => {
    const child = new Child(); children.push(child); queueMicrotask(() => child.emit('spawn')); return child
  })
  vi.spyOn(process.stderr, 'write').mockImplementation(((bytes: Buffer | string) => {
    originalBytes.push(Buffer.from(bytes)); return true
  }) as typeof process.stderr.write)
})
afterEach(async () => {
  children[0]?.emit('exit', 0, null)
  await pending; pending = undefined
  for (const child of children) child.stderr.destroy()
  vi.restoreAllMocks(); vi.unstubAllEnvs()
})

it.each([
  'Error: account route request timed out\nCaused by: connection deadline exceeded',
  "Configuration could not be loaded:\nPermission denied while reading " + _tailFixturePath("private/example/config")
])('publishes the exact child diagnostic after an authoritative nonzero exit and preserves original PTY bytes: %s', async diagnostic => {
  const child = await start(), id = current().frontendId
  const bytes = Buffer.from('\u001b[31m' + diagnostic + '\u001b[0m\n')
  child.stderr.write(bytes.subarray(0, 7)); child.stderr.write(bytes.subarray(7))
  expect(current()).toMatchObject({ frontendId: id, state: 'attached' })
  expect(current().message).toBeUndefined() // Text is never a lifecycle signal.
  child.emit('exit', 1, null); child.stderr.end(); child.emit('close', 1, null)
  expect(current()).toMatchObject({ frontendId: id, state: 'detached', backendState: 'running', exitCode: 1, message: diagnostic })
  expect(Buffer.concat(originalBytes)).toEqual(bytes)
  expect(children[0]!.kill).not.toHaveBeenCalled()
  expect(boundary.spawn.mock.calls[1]![2].stdio).toEqual(['inherit', 'inherit', 'pipe'])
})

it('bounds the public tail while the complete long diagnostic remains on the original PTY', async () => {
  const child = await start(), diagnostic = 'early diagnostic\n' + '长'.repeat(20_000) + '\nfinal startup failure'
  const bytes = Buffer.from(diagnostic)
  for (let n = 0; n < bytes.length; n += 137) child.stderr.write(bytes.subarray(n, n + 137))
  child.emit('exit', 7, null); child.stderr.end(); child.emit('close', 7, null)
  expect(current().message).toBe(diagnostic.slice(-4096))
  expect(parseTerminalFrontendObservation(current()).message).toHaveLength(4096)
  expect(Buffer.concat(originalBytes)).toEqual(bytes)
})

it('starts a clean generation and refuses to put late original stderr onto its repaired frontend', async () => {
  const child = await start(), originalId = current().frontendId
  child.stderr.write('original failure'); child.emit('exit', 1, null)
  expect(current().message).toBe('original failure')
  await boundary.handlers.reconnect({ operationId: 'original-reconnect', expectedFrontendId: originalId, target: { kind: 'native-session', nativeSessionId: 'original-native' } })
  const repairedId = current().frontendId
  expect(repairedId).not.toBe(originalId)
  expect(current()).toMatchObject({ state: 'attached', backendState: 'running' })
  expect(current().message).toBeUndefined()
  child.stderr.write('\nlate original bytes'); child.stderr.end(); child.emit('close', 1, null)
  expect(current()).toMatchObject({ frontendId: repairedId, state: 'attached' })
  expect(current().message).toBeUndefined()
  children[2]!.emit('exit', 0, null); children[2]!.emit('close', 0, null)
  expect(current()).toMatchObject({ frontendId: repairedId, state: 'detached', exitCode: 0 })
  expect(current().message).toBeUndefined()
})

it('publishes one stable initial generation before slow backend preparation and keeps it through first TUI spawn', async () => {
  const endpoint = Promise.withResolvers<Array<{ endpoint: string }>>()
  boundary.listeners.mockReturnValueOnce(endpoint.promise)
  pending = runCodexManaged({ command: 'private-provider', create: {}, serverConfig: [], frontendArgs: [] })
  try {
    await vi.waitFor(() => expect(boundary.handlers).toBeDefined())
    const originalId = current().frontendId
    expect(current()).toMatchObject({ state: 'starting', backendState: 'running' })
    expect(children).toHaveLength(1)
    endpoint.resolve([{ endpoint: 'ws://127.0.0.1:12345' }])
    await vi.waitFor(() => expect(current().state).toBe('attached'))
    expect(current().frontendId).toBe(originalId)
    expect(boundary.publish.mock.calls.every(call => call[0].frontendId === originalId)).toBe(true)
  } finally { endpoint.resolve([{ endpoint: 'ws://127.0.0.1:12345' }]) }
})

it('keeps complete preparation diagnostics before TUI start and drains later background logs without changing its screen or lifecycle', async () => {
  const endpoint = Promise.withResolvers<Array<{ endpoint: string }>>()
  boundary.listeners.mockReturnValueOnce(endpoint.promise)
  pending = runCodexManaged({ command: 'private-provider', create: {}, serverConfig: [], frontendArgs: [] })
  try {
    await vi.waitFor(() => expect(boundary.handlers).toBeDefined())
    children[0]!.stderr.write('native preparation diagnostic\n')
    endpoint.resolve([{ endpoint: 'ws://127.0.0.1:12345' }])
    await vi.waitFor(() => expect(current().state).toBe('attached'))
    const bytes = Buffer.concat(originalBytes)
    children[0]!.stderr.write('late background server log\n'.repeat(128))
    expect(Buffer.concat(originalBytes)).toEqual(bytes)
    expect(bytes.toString()).toBe('native preparation diagnostic\n')
    expect(current()).toMatchObject({ state: 'attached', backendState: 'running' })
    expect(current().message).toBeUndefined()
    expect(children[0]!.kill).not.toHaveBeenCalled()
  } finally { endpoint.resolve([{ endpoint: 'ws://127.0.0.1:12345' }]) }
})

it('keeps server timing out of preparation and observes it on the original backend while the TUI is detached', async () => {
  const endpoint = Promise.withResolvers<Array<{ endpoint: string }>>()
  boundary.listeners.mockReturnValueOnce(endpoint.promise)
  const line = (warmup: boolean, thread = 'original-native', ms = 51.5) => JSON.stringify({
    level: 'TRACE', target: 'codex_api::responses_websocket_timing',
    fields: { message: 'responses websocket timing', thread_id: thread, turn_id: 'turn', warmup,
      payload: JSON.stringify({ type: 'responsesapi.websocket_timing', timing_metrics: { response_id: 'response', critical_path: {
        scope: 'response', num_engine_calls: 1, engine_iapi_total_ms: 76, sampling_and_stream_total_ms: ms
      } } }) }
  }) + '\n'
  pending = runCodexManaged({ command: 'private-provider', create: {}, serverConfig: [], frontendArgs: [], timing: true })
  try {
    await vi.waitFor(() => expect(boundary.handlers).toBeDefined())
    children[0]!.stderr.write(line(true) + 'prepare private-token\n{partial')
    endpoint.resolve([{ endpoint: 'ws://127.0.0.1:12345' }])
    await vi.waitFor(() => expect(current().state).toBe('attached'))
    expect(boundary.spawn.mock.calls[0]![2].env.LOG_FORMAT).toBe('json')
    expect(boundary.spawn.mock.calls[1]![2].env.LOG_FORMAT).toBeUndefined()
    expect(boundary.timing).not.toHaveBeenCalled()
    children[1]!.emit('exit', 0, null)
    children[0]!.stderr.write(line(false))
    expect(current().state).toBe('detached')
    expect(boundary.timing).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^[a-f0-9]{64}$/u), 51.5, 76)
    // A spawned thread shares its parent's backend and Session but owns its engine clock.
    const child = await outputProviders.find(provider => provider.id === 'codex')!.open('rollout.jsonl', async () => ({
      type: 'session_meta', payload: { id: 'child', session_id: 'original-session', subagent_history_start_ordinal: 1 }
    }))
    const receipt = child!.project({
      type: 'token_usage_record', ordinal: 1, timestamp: new Date(fixtureEpoch(0, 0, 1)).toISOString(),
      payload: { thread_id: 'child', session_id: 'original-session', turn_id: 'turn', response_id: 'response', usage: { output_tokens: 11 } }
    })
    expect(receipt?.outputTokens).toBe(11)
    expect(receipt?.timingKey).toBeTruthy()
    expect(boundary.timing.mock.calls[0]![0]).not.toBe(receipt!.timingKey)
    children[0]!.stderr.write(line(false, 'child', 36))
    expect(boundary.timing).toHaveBeenNthCalledWith(2, receipt!.timingKey, 36, 76)
    expect(Buffer.concat(originalBytes).toString()).toBe('prepare [redacted]\n{partial')
  } finally { endpoint.resolve([{ endpoint: 'ws://127.0.0.1:12345' }]) }
})
