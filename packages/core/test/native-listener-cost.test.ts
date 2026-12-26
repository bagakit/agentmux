import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import * as runner from '../src/process-runner.js'
import { nativeProcessBirth } from '../src/agent-native-process.js'
import { openCodexFrontendControl, originalCodexListener } from '../src/providers/codex-managed-frontend.js'
import { prepareCodexNativeInput } from '../src/providers/codex-native-input.js'

const execute = runner.runProcess
let dir: string
beforeAll(async () => {
  if (process.platform !== 'darwin') return
  dir = await mkdtemp(join(tmpdir(), 'amux-listener-'))
  const source = fileURLToPath(new URL('../native/native-socket-peer.c', import.meta.url))
  const result = await execute('cc', ['-std=c11', '-Wall', '-Wextra', '-Werror', source, '-o', join(dir, 'peer')], { timeoutMs: 15000 })
  expect(result).toMatchObject({ exitCode: 0, stderr: '' })
})
afterAll(async () => { if (dir) await rm(dir, { recursive: true, force: true }) })

// A real Run group. Only the child owns the selected port. The leader holds
// unrelated listeners which must not participate in a named actor's proof.
const worker = `
  const { WebSocketServer } = require(${JSON.stringify(createRequire(import.meta.url).resolve('ws'))})
  const server = new WebSocketServer({host: '127.0.0.1', port: 0}, () => process.send(server.address().port))
  let received = 0
  server.on('connection', peer => peer.on('message', data => {
    const {id, method, params} = JSON.parse(String(data))
    if (id === undefined) return
    const result = method === 'initialize' ? {} : method === 'thread/read'
      ? {thread: {id: 'original', status: {type: 'active', activeFlags: ['waitingOnApproval']}, canAcceptDirectInput: true}}
      : method === 'turn/start' && params.threadId === 'original' && params.input[0].text === 'hello'
        ? {turn: {id: 'accepted-' + (++received)}} : null
    peer.send(JSON.stringify({jsonrpc:'2.0', id, result}))
  }))
  process.on('message', () => server.close(() => process.send('closed')))
`
const leader = `
  const net = require('net')
  const child = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(worker)}], {stdio:['ignore','ignore','inherit','ipc']})
  const extra = Array.from({length:Number(process.argv[1])}, () => net.createServer().listen(0, '127.0.0.1'))
  child.on('message', port => process.send({ pid: child.pid, port, other: extra[0].address().port }))
  process.on('message', () => child.send('close'))
`

it.skipIf(process.platform !== 'darwin').each([1, 128])('rechecks the original listener at constant process cost with %i sibling sockets', async count => {
  const calls: string[] = []
  const probe = vi.spyOn(runner, 'runProcess').mockImplementation((command, args, options) => {
    const native = command.endsWith('/native-socket-peer-darwin')
    calls.push(native ? args[0]! : command)
    return execute(native ? join(dir, 'peer') : command, args, options)
  })
  const child = spawn(process.execPath, ['-e', leader, String(count)], { detached: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  const signal = AbortSignal.timeout(12000)
  let control: Awaited<ReturnType<typeof openCodexFrontendControl>> | undefined
  try {
    const [{ pid, port, other }] = await once(child, 'message', { signal })
    const identity = { processId: child.pid!, actorId: randomUUID(), lifecycleOperationId: randomUUID() }
    const nativeActor = { ...identity, token: randomUUID(), protocolId: 'codex-app-server-v2-0.163', listenerControl: true as const,
      launch: { command: process.execPath, args: [] } }
    const context = { nativeActor, processId: child.pid!, signal }
    const birth = await nativeProcessBirth(pid, signal)
    const endpoint = 'ws://127.0.0.1:' + port
    let receipt = { processId: pid, endpoint, birth }
    control = await openCodexFrontendControl(nativeActor.token, identity, {
      listener: async () => receipt, current() { throw Error('unexpected read') }, async reconnect() { throw Error('unexpected reconnect') }
    })
    calls.length = 0
    const original = await originalCodexListener(context)
    expect(original).toMatchObject(receipt)
    const opening = calls.splice(0)
    await original.assertCurrent()
    const check = calls.splice(0)
    calls.length = 0
    const prepared = await prepareCodexNativeInput({ ...context, workspacePath: dir }, { providerId: 'codex', nativeSessionId: 'original' })
    try {
      expect(prepared.plan).toMatchObject({ operation: 'start-or-steer', interactionQueue: true, threadId: 'original' })
      await prepared.assertCurrent()
      await prepared.assertCurrent()
      expect(await prepared.send('hello', { ...prepared.plan, clientCorrelation: 'original-input' }))
        .toEqual({ outcome: 'admitted', turnId: 'accepted-1' })
    } finally { await prepared.dispose() }
    expect(opening).toHaveLength(2)
    expect(check).toHaveLength(1)
    expect(calls).toHaveLength(5)
    receipt = { processId: pid, endpoint, birth: birth + 'changed' }
    await expect(originalCodexListener(context)).rejects.toMatchObject({ code: 'AGENT_TERMINAL_FRONTEND_UNCONFIRMED' })
    receipt = { processId: pid, endpoint: 'ws://127.0.0.1:' + other, birth }
    await expect(originalCodexListener(context)).rejects.toMatchObject({ code: 'AGENT_TERMINAL_FRONTEND_UNCONFIRMED' })
    const foreign = createServer().listen(0, '127.0.0.1')
    try {
      await once(foreign, 'listening', { signal })
      const address = foreign.address()
      if (!address || typeof address === 'string') throw Error('missing test listener')
      receipt = { processId: process.pid, endpoint: 'ws://127.0.0.1:' + address.port, birth: await nativeProcessBirth(process.pid, signal) }
      await expect(originalCodexListener(context)).rejects.toMatchObject({ code: 'AGENT_TERMINAL_FRONTEND_UNCONFIRMED' })
    } finally { foreign.close() }
    const closed = once(child, 'message', { signal })
    child.send('close')
    expect((await closed)[0].port).toBe('closed')
    await expect(original.assertCurrent()).rejects.toMatchObject({ code: 'AGENT_TERMINAL_FRONTEND_UNCONFIRMED' })
  } finally {
    await control?.close()
    probe.mockRestore()
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      process.kill(-child.pid!, 'SIGTERM')
      await exited
    }
  }
})
