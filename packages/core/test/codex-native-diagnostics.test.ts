import { afterEach, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { nativeDiagnosticSource } from './helpers/native-diagnostic-source.js'
import type { AgentTerminalFrontendObservation } from '../src/agent-terminal-frontend.js'
import { codexFrontendSocketPath, observeCodexTerminalFrontend } from '../src/providers/codex-managed-frontend.js'

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => {
  const errors: unknown[] = []
  for (const close of cleanup.splice(0).reverse()) try { await close() } catch (error) { errors.push(error) }
  if (errors.length) throw new AggregateError(errors, 'Private native diagnostic cleanup failed')
})

it.runIf(process.platform === 'darwin').each(['rpc-rejection', 'transport-close'] as const)(
  'retains original native %s diagnostics and the original backend without starting another TUI', async failure => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'amux-native-diagnostic-')))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const token = randomBytes(32).toString('hex'), capability = 'private-agent-capability-' + failure
    const actorId = 'private-original-actor', lifecycleOperationId = 'private-original-launch'
    const threadId = '00000000-0000-4000-8000-0000000000dc'
    const entry = join(root, 'managed-entry.mjs'), witness = join(root, 'witness.jsonl')
    await build({ entryPoints: [resolve(import.meta.dirname, '../src/providers/codex-managed-run.ts')], outfile: entry,
      bundle: true, alias: { '@agentmux/providers/codex/managed-diagnostics': resolve(import.meta.dirname, '../../providers/src/codex/managed-diagnostics.ts') },
      platform: 'node', format: 'esm', target: 'node24',
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
      plugins: [{ name: 'actual-native-diagnostic-source', setup(b) { b.onLoad({ filter: /\.ts$/ }, async ({ path }) =>
        ({ contents: nativeDiagnosticSource(await readFile(path, 'utf8'), path), loader: 'ts' })) } }]
    })
    const plan = { command: resolve(import.meta.dirname, 'fixtures/native-diagnostic-cli.mjs'), serverConfig: [], frontendArgs: [],
      args: ['resume', threadId], resume: { threadId } }
    const child = spawn(process.execPath, [entry, JSON.stringify(plan)], { cwd: root, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: {
      ...process.env, CODEX_HOME: join(root, 'codex'), AGENTMUX_CODEX_ACTOR_TOKEN: token, AGENTMUX_AGENT_CAPABILITY: capability,
      AGENTMUX_CODEX_ACTOR_ID: actorId, AGENTMUX_CODEX_ACTOR_LIFECYCLE: lifecycleOperationId,
      AGENTMUX_DIAGNOSTIC_WITNESS: witness, AGENTMUX_DIAGNOSTIC_FAILURE: failure
    } })
    const ended = once(child, 'close')
    const stop = async () => {
      if (child.exitCode !== null || child.signalCode !== null) return
      child.kill('SIGTERM')
      const force = setTimeout(() => { try { process.kill(-child.pid!, 'SIGKILL') } catch {} }, 1500)
      try { await ended } finally { clearTimeout(force) }
    }
    cleanup.push(async () => {
      try { await stop() } finally { await rm(codexFrontendSocketPath(token), { force: true }) }
    })
    const chunks: Buffer[] = []; child.stdout.resume(); child.stderr.on('data', chunk => chunks.push(Buffer.from(chunk)))
    const context = { processId: child.pid!, workspacePath: root, signal: new AbortController().signal,
      nativeActor: { protocolId: 'codex-app-server-v2-0.163', actorId, token, lifecycleOperationId,
        frontendControl: true as const, listenerControl: true as const, initializationControl: true as const,
        launch: { command: plan.command, args: [] } },
      nativeHandle: { kind: 'provider' as const, providerId: 'codex', sessionId: threadId },
      assertCurrent: async () => { expect(child.exitCode).toBeNull(); expect(child.signalCode).toBeNull() } }
    let latest: AgentTerminalFrontendObservation | undefined
    let observer: Awaited<ReturnType<typeof observeCodexTerminalFrontend>> | undefined
    await expect.poll(async () => {
      observer = await observeCodexTerminalFrontend({ ...context, onFrontend: value => { latest = value }, onUnavailable() {} }).catch(() => undefined)
      return Boolean(observer)
    }, { timeout: 6000 }).toBe(true)
    cleanup.push(async () => observer?.dispose())
    await expect.poll(() => latest?.initialization?.failure?.step, { timeout: 6000 }).toBe('native-session')
    if (failure === 'rpc-rejection') {
      expect(latest?.initialization).toMatchObject({ phase: 'failed', native: { state: 'unknown' },
        failure: { code: -32602, message: 'Exact original native configuration rejected; actor=[redacted]' } })
    } else {
      expect(latest?.initialization).toMatchObject({ phase: 'unknown', native: { state: 'unknown' },
        failure: { message: 'Original native actor transport closed.' } })
    }
    expect(latest?.backendState).toBe('running')
    const records = (await readFile(witness, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    const original = records.find(row => row.kind === 'diagnostic').diagnostic as string
    const expected = original.replaceAll(token, '[redacted]').replaceAll(capability, '[redacted]')
    await expect.poll(() => Buffer.concat(chunks).toString('utf8').includes('actor=[redacted]'), { timeout: 3000 }).toBe(true)
    expect(child.exitCode).toBeNull(); expect(child.signalCode).toBeNull()
    // The redactor retains a bounded suffix until the stream can no longer contain a split credential.
    await stop()
    const stderr = Buffer.concat(chunks).toString('utf8')
    expect(stderr.includes(expected)).toBe(true)
    expect(stderr).not.toContain(token); expect(stderr).not.toContain(capability)
    expect(records.filter(row => row.kind === 'backend')).toHaveLength(1)
    expect(records.filter(row => row.kind === 'frontend')).toHaveLength(0)
    expect(records.filter(row => row.kind === 'rpc').map(row => row.method)).toEqual(['initialize', 'account/read', 'thread/resume'])
    expect(records.find(row => row.method === 'thread/resume').params.threadId).toBe(threadId)
  }, 30_000)
