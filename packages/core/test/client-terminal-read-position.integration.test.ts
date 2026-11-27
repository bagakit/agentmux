import './helpers/raw-input-private-state.js'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { activateRuntime, CtxmuxClient, defineRun, RUNTIME_CAPABILITY_NATIVE_TERMINAL_READ_POSITION } from '@ctxmux/sdk'
import { expect, it, vi } from 'vitest'
import { AgentMuxMemoryAgentSessionStore } from '../src/agent-session-store.js'
import { AgentMuxClient } from '../src/client.js'
import { defaultCtxmuxSocketPath, defaultCtxmuxStateDirectory } from '../src/runtime-paths.js'
import { terminalContinuationSteps } from '../src/terminal-continuation.js'
import { hostedTestClient } from './helpers/hosted-runtime-port.js'
import type { AgentMuxClientEvent, AgentMuxRunAttachment } from '../src/types.js'

const platform = `${process.platform}-${process.arch}`
function position(attachment: AgentMuxRunAttachment) {
  if (attachment.terminal.type !== 'basic-vt' || !attachment.terminal.checkpoint.readPosition)
    throw new Error('Original Native terminal read position was absent')
  return attachment.terminal.checkpoint.readPosition
}

it.skipIf(!['darwin-arm64', 'linux-x64'].includes(platform))(
  'restores the exact Native position through Hosted Core while the original reader and input stay live',
  async () => {
    const runtimeDirectory = await mkdtemp(join(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'amx-read-'))
    vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', runtimeDirectory)
    const socketPath = defaultCtxmuxSocketPath()
    let runtime: Awaited<ReturnType<typeof activateRuntime>> | undefined
    let native: CtxmuxClient | undefined
    const client = new AgentMuxClient({ store: new AgentMuxMemoryAgentSessionStore() })
    let run: Awaited<ReturnType<typeof native.start>> | undefined
    let hosted: Awaited<ReturnType<typeof hostedTestClient>> | undefined
    try {
      const stateDir = defaultCtxmuxStateDirectory()
      await mkdir(stateDir, { recursive: true, mode: 0o700 })
      runtime = await activateRuntime({
        executable: resolve(import.meta.dirname, '../vendor/ctxmux', platform, 'bin/ctxmuxd'),
        socketPath, stateDir,
        requiredCapabilities: { [RUNTIME_CAPABILITY_NATIVE_TERMINAL_READ_POSITION]: 1 }
      })
      const endpoint = native = new CtxmuxClient({ socketPath, expectedRuntimeIdentity: runtime.runtime })
      const original = run = await endpoint.start(defineRun('/bin/sh', { args: [
        '-c', 'stty -echo -opost; exec "$@"', 'private-terminal-read', process.execPath,
        '-e', 'process.stdout.write("ORIGINAL\\r\\n"); process.stdin.on("data", data => process.stdout.write(data))'
      ] }))
      await vi.waitFor(async () => expect((await endpoint.status(original.id)).latest_output_bytes).toBe(10))
      await client.connectRuntime()
      const events: AgentMuxClientEvent[] = []
      client.onEvent(event => events.push(event))
      const first = await client.attachTerminal(original.id, 0, { kind: 'terminal-read' })
      const atStart = position(first)
      expect(atStart.throughByte).toBe(10)

      await endpoint.resize(original.id, { cols: 76, rows: 26 })
      await endpoint.resize(original.id, { cols: 72, rows: 27 })
      const saved = { ...atStart, resizeRevision: atStart.resizeRevision + 1 }
      await endpoint.input(original.id, 'TAIL\n')
      await vi.waitFor(() => expect(events.filter(event => event.type === 'terminal-output').at(-1)?.data).toBe('TAIL\n'))

      hosted = await hostedTestClient(client)
      const reopened = await hosted.sdk.readRunReplay({ runId: original.id }, 0, { kind: 'terminal-read', position: saved })
      expect(position(reopened)).toEqual(saved)
      expect(reopened.run).toMatchObject({ runId: original.id, pid: original.pid, latestOutputBytes: 15 })
      const steps = [...terminalContinuationSteps(reopened)]
      expect(steps.map(step => step.type)).toEqual(['restore', 'resized', 'read-position', 'resized', 'data'])
      expect(steps.filter(step => step.type === 'resized').map(step => [step.throughByte, step.resizeRevision]))
        .toEqual([[10, saved.resizeRevision], [10, saved.resizeRevision + 1]])

      await expect(hosted.sdk.readRunReplay({ runId: original.id }, 0, { kind: 'terminal-read',
        position: { ...saved, seedId: randomUUID() } }))
        .rejects.toMatchObject({ code: 'TERMINAL_READ_POSITION_UNAVAILABLE' })
      const receipt = await endpoint.input(original.id, 'LIVE\n')
      expect(receipt.receipt.range).toEqual({ start_byte: 5, end_byte: 10 })
      await vi.waitFor(() => expect(events.filter(event => event.type === 'terminal-output').at(-1)).toMatchObject({
        run: { runId: original.id }, data: 'LIVE\n', evidence: { outputByteRange: { startByte: 15, endByte: 20 } }
      }))
      expect(await endpoint.status(original.id)).toMatchObject({ pid: original.pid, state: { type: 'running' } })
    } finally {
      try { await hosted?.dispose(); await client.dispose() }
      finally {
        try { if (run && native) await native.stop(await native.prepareStop(run.id)) }
        finally { await runtime?.shutdown(); await rm(runtimeDirectory, { recursive: true, force: true }) }
      }
    }
  }, 15000
)
