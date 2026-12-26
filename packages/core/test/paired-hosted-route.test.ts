import { attachmentOutput } from './helpers/attachment-output.js'
import { afterEach, expect, it, vi } from 'vitest'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { headlessFixture, until } from './helpers/headless-runtime-fixture.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxRpcService } from '../src/public-rpc-service.js'
import { connectSshAgentMux } from '../src/runtime-client.js'
import { pairedHostedRoute } from '../src/paired-hosted-route.js'
import { AgentMuxError } from '../src/errors.js'
import type { AgentMuxClientEvent } from '../src/types.js'

const closes: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close(); vi.unstubAllEnvs() })

// The stdio carrier runs in a real process. The independent paired port uses a
// private Unix socket to exercise the same Hosted protocol without any user keys.
it('reconnects the original consumer after SSH drops without issuing a second Run or replaying an input', async () => {
  const f = await headlessFixture(); closes.push(f.cleanup)
  const entry = pathToFileURL(resolve(import.meta.dirname, '../dist/agentmux-rpc-stdio.js')).href
  const file = join(f.root, 'ssh'), pid = join(f.root, 'pid')
  await writeFile(file, `#!${process.execPath}
import { writeFileSync, existsSync } from 'node:fs'
import { forwardAgentMuxRpcStdio } from ${JSON.stringify(entry)}
if (existsSync(${JSON.stringify(pid)})) process.exit(255)
writeFileSync(${JSON.stringify(pid)}, String(process.pid))
await forwardAgentMuxRpcStdio({endpoint:{transport:'unix',path:${JSON.stringify(f.socketPath)}},input:process.stdin,output:process.stdout})
`, { mode: 0o700 })
  vi.stubEnv('PATH', f.root + ':' + process.env.PATH)
  const routes = vi.fn(async (id: string) => {
    expect(id).toBe(f.owner.runtimeId)
    return [() => connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.socketPath } })]
  })
  const client = await connectSshAgentMux({ target: { hostId: 'bound', hostname: 'private.invalid' },
    expectedRuntimeId: f.owner.runtimeId, pairedRoutes: routes })
  closes.push(() => client.dispose())
  expect(client.remoteTransportObservation()?.transport).toBe('ssh')
  const run = await client.createTerminal({ createOperationId: 'original', workspacePath: f.root, command: process.execPath,
    args: ['-e', "process.stdin.setRawMode(true);process.stdout.write('ready');process.stdin.on('data',b=>process.stdout.write(b));setInterval(()=>{},1000)"] })
  await until(() => client.listRuns(), rows => rows[0]?.latestOutputBytes === 5, 'original Run ready')
  const events: AgentMuxClientEvent[] = []
  client.onEvent(event => events.push(event))
  await client.attachTerminal(run.runId)
  const output = () => attachmentOutput(events)
  const write = (data: string, expectedByte: number) => client.writeTerminal({ runId: run.runId },
    { operationId: 'original-' + data, ownerInstanceId: client.runtimeIdentity().instanceId, expectedByte, data })
  await write('A', 0)
  await until(output, text => text === 'A', 'input before SSH loss')
  expect(routes).not.toHaveBeenCalled()
  process.kill(Number(await readFile(pid, 'utf8')), 'SIGTERM')
  await until(() => client.remoteTransportObservation(), t => t?.transport === 'mesh' && t.state === 'connected', 'paired carrier')
  await until(() => events, rows => rows.some(e => e.type === 'connection-state' && e.state === 'restored'), 'original observations')
  expect(client.runtimeOwnerIdentity()).toMatchObject({ runtimeId: f.owner.runtimeId, ownerInstanceId: f.owner.ownerInstanceId })
  expect(await client.listRuns()).toMatchObject([{ runId: run.runId, pid: run.pid, acceptedInputBytes: 1 }])
  const observed = await client.forwardRpc!('runtime.owner.identity', { expectedRuntimeId: f.owner.runtimeId }, {})
  expect(observed.owner.ownerInstanceId).toBe(f.owner.ownerInstanceId)
  const listener = vi.fn(async () => (await client.forwardRpc!('settings.hosts.inspect', { hostId: 'local' }, {})).tailcat)
  const service = new AgentMuxRpcService({ coreClients: () => [{ hostId: 'bound', client }], hostTailcat: listener })
  closes.push(() => service.dispose())
  const inspection = await service.call('settings.hosts.inspect', { hostId: 'bound' },
    { principal: { kind: 'user', id: 'original-user' }, transport: 'unix' })
  expect(inspection).toMatchObject({ remoteTransport: { state: 'connected', transport: 'mesh' },
    owner: { state: 'available', value: { runtimeId: f.owner.runtimeId } }, tailcat: { state: 'unknown' } })
  expect(listener).not.toHaveBeenCalled()
  await write('B', 1)
  await until(output, text => text === 'AB', 'exact original attachment')
  expect(await client.listRuns()).toMatchObject([{ runId: run.runId, pid: run.pid, acceptedInputBytes: 2 }])
  expect(routes).toHaveBeenCalledTimes(1)
  await client.releaseRunAttachment({ runId: run.runId })
  await client.stopTerminal({ runId: run.runId })
}, 60_000)

it.each(['CONTROL_PERMISSION_DENIED', 'RUNTIME_OWNER_MISMATCH', 'CONTROL_PROTOCOL_ERROR'])('keeps an authoritative %s refusal on the primary', async code => {
  const f = await headlessFixture(); closes.push(f.cleanup)
  const primary = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.socketPath } })
  closes.push(() => primary.dispose())
  const error = Object.assign(new Error('primary refusal'), { code })
  vi.spyOn(primary, 'call').mockRejectedValue(error)
  const routes = vi.fn(async () => [])
  const port = pairedHostedRoute(primary, f.owner.runtimeId, routes)
  closes.push(() => port.dispose())
  await expect(port.call('runtime.owner.identity', { expectedRuntimeId: f.owner.runtimeId })).rejects.toBe(error)
  expect(routes).not.toHaveBeenCalled()
})

it('rejects another Runtime and drops cancelled discovery without opening a device', async () => {
  const f = await headlessFixture(); closes.push(f.cleanup)
  const open = () => connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.socketPath } })
  const primary = await open(), other = await open()
  closes.push(() => primary.dispose(), () => other.dispose())
  const refused = vi.spyOn(other, 'dispose')
  vi.spyOn(primary, 'call').mockRejectedValue(new AgentMuxError('offline', 'CONTROL_TIMEOUT'))
  const port = pairedHostedRoute(primary, 'different', async () => [async () => other])
  closes.push(() => port.dispose())
  await expect(port.call('runtime.owner.identity', { expectedRuntimeId: 'different' })).rejects.toThrow()
  expect(refused).toHaveBeenCalledOnce()
  const attempt = vi.fn(open)
  const stop = new AbortController()
  const reason = new Error('cancelled')
  const pending = pairedHostedRoute(primary, f.owner.runtimeId, async () => { stop.abort(reason); return [attempt] })
  closes.push(() => pending.dispose())
  await expect(pending.call('runtime.owner.identity', { expectedRuntimeId: f.owner.runtimeId }, { signal: stop.signal })).rejects.toBe(reason)
  expect(attempt).not.toHaveBeenCalled()
})

it('ends a stalled owner read on takeover and never redispatches an effect after a lost reply', async () => {
  const f = await headlessFixture(); closes.push(f.cleanup)
  const open = () => connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.socketPath } })
  const primary = await open(), paired = await open()
  closes.push(() => primary.dispose())
  let reading: AbortSignal | undefined
  const original = vi.spyOn(primary, 'call').mockImplementation((_method, _params, options) => new Promise<never>((_, reject) => {
    reading = options?.signal
    reading?.addEventListener('abort', () => reject(reading?.reason), { once: true })
  }))
  const routes = vi.fn(async () => [async () => paired])
  const port = pairedHostedRoute(primary, f.owner.runtimeId, routes)
  closes.push(() => port.dispose())
  const { owner } = await port.call('runtime.owner.identity', { expectedRuntimeId: f.owner.runtimeId })
  expect(reading?.aborted).toBe(true)
  const lost = new AgentMuxError('reply lost', 'CONTROL_TIMEOUT')
  const effect = vi.spyOn(paired, 'call').mockRejectedValue(lost)
  const fence = { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }
  await expect(port.call('runtime.release-consumer', { consumerId: 'original', fence })).rejects.toBe(lost)
  expect(effect).toHaveBeenCalledOnce()
  expect(original).toHaveBeenCalledOnce()
  expect(routes).toHaveBeenCalledOnce()
}, 30_000)
