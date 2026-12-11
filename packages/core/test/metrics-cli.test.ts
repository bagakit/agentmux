import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm, appendFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentMuxControlServer, connectAgentMuxRpc } from '../src/control-host.js'
import { objectCliEnvironment } from './helpers/object-cli-rpc.js'
import { parseRpcResponse, rpcResponseError } from '../src/public-rpc-frame.js'

const children: ChildProcess[] = [], dirs: string[] = []
afterEach(async () => {
  for (const child of children.splice(0)) if (child.exitCode === null) child.kill('SIGKILL')
  for (const path of dirs.splice(0)) await rm(path, { recursive: true, force: true })
})
async function cli(directory: string, args: string[], help = false) {
  const sourceEntry = process.env.AGENTMUX_METRICS_CLI
  expect(sourceEntry, 'Owning verifier must compile the actual CLI to its private evidence directory').toBeTruthy()
  const child = spawn(process.execPath, [sourceEntry!, '--endpoint', 'unix://' + join(directory, 'control.sock'), ...args], {
    env: objectCliEnvironment(directory), stdio: ['ignore', 'pipe', 'pipe'] })
  children.push(child)
  let stdout = '', stderr = ''
  child.stdout!.on('data', chunk => { stdout += chunk.toString() }); child.stderr!.on('data', chunk => { stderr += chunk.toString() })
  const code = await new Promise<number | null>(resolve => child.once('close', resolve))
  if (process.env.AGENTMUX_METRICS_EVIDENCE) await appendFile(join(process.env.AGENTMUX_METRICS_EVIDENCE, help ? 'cli.help.raw.jsonl' : 'cli.raw.ndjson'),
    help ? JSON.stringify({ args, code, stdout, stderr }) + '\n' : stdout + stderr)
  return { code, stdout, stderr, frames: help ? [] : (stdout + stderr).trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) }
}
describe('actual product metrics CLI', () => {
  it.each(['get','watch'])('supports actual system metrics %s help without an endpoint connection', async verb => {
    const dir = await mkdtemp(join(tmpdir(), 'agentmux-metrics-help-')); dirs.push(dir)
    const connected = vi.fn()
    const listener = createServer(socket => { connected(); socket.destroy() })
    await new Promise<void>((resolve, reject) => {
      listener.once('error', reject)
      listener.listen(join(dir, 'control.sock'), resolve)
    })
    try {
      for (const flag of ['--help','-h']) {
        const result = await cli(dir, ['system', 'metrics', verb, flag], true)
        expect(result.code).toBe(0)
        expect(result.stderr).toBe('')
        expect(result.stdout.trim().length).toBeGreaterThan(0)
        expect(result.stdout).toContain(`Usage: amux system metrics ${verb}`)
      }
      expect(connected).not.toHaveBeenCalled()
    } finally { await new Promise<void>(resolve => listener.close(() => resolve())) }
  })
  it('get/watch use the existing Unix endpoint and preserve typed unsupported without Runtime startup', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentmux-metrics-cli-')); dirs.push(dir)
    const execute = vi.fn()
    const owner = new AgentMuxControlServer({ execute }, join(dir, 'control.sock'))
    await owner.start()
    try {
      for (const verb of ['get','watch']) {
        const result = await cli(dir, ['system', 'metrics', verb])
        expect(result.code).toBe(1)
        const failures = result.stderr.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
        expect(failures).toHaveLength(1)
        expect(failures[0]).toMatchObject({ ok: false, operation: `system.metrics.${verb}`, error: { code: 'METRICS_UNSUPPORTED' } })
        expect(result.stdout).toBe('')
      }
      // The failed opening belongs to the RPC reader. The CLI emits a single typed error on stderr.
      const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: owner.path } })
      try {
        const frames: unknown[] = [], onInitial = vi.fn(), onEvent = vi.fn()
        await expect(client.subscribe('system.metrics.watch', {}, { onInitial, onEvent, onFrame: frame => frames.push(frame) }))
          .rejects.toMatchObject({ code: 'METRICS_UNSUPPORTED' })
        expect(frames).toHaveLength(1)
        const opening = parseRpcResponse(frames[0])
        expect(typeof opening.id).toBe('string')
        expect(rpcResponseError(opening)).toMatchObject({ code: 'METRICS_UNSUPPORTED' })
        expect(onInitial).not.toHaveBeenCalled()
        expect(onEvent).not.toHaveBeenCalled()
      } finally { await client.dispose() }
      expect(execute).not.toHaveBeenCalled()
    } finally { await owner.stop() }
  })
  it('offline get is unavailable and bad arguments are rejected as complete NDJSON', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentmux-metrics-cli-offline-')); dirs.push(dir)
    const result = await cli(dir, ['system','metrics','get'])
    expect(result.code).toBe(1); expect(result.frames).toHaveLength(1)
    expect(result.frames[0]).toMatchObject({ ok: false, error: { code: 'CONTROL_UNAVAILABLE' } })
    const invalid = await cli(dir, ['system','metrics','get','--host','remote'])
    expect(invalid.frames).toHaveLength(1)
    expect(invalid.frames[0]).toMatchObject({ ok: false, error: { code: 'INVALID_CLI_ARGUMENT' } })
  })
})
