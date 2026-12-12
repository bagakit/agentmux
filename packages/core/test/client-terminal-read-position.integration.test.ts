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
    let run: Awaited<ReturnType<CtxmuxClient['start']>> | undefined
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
      const waitForOutput = (expected: string) => vi.waitFor(() => {
        const output = events.filter(event => event.type === 'terminal-output')
        expect(Buffer.concat(output.map(event => event.dataBytes))).toEqual(Buffer.from(expected))
        expect(output.map(event => event.data).join('')).toBe(expected)
        let cursor = 10
        for (const event of output) {
          expect(event.run.runId).toBe(original.id)
          expect(event.evidence.outputByteRange).toEqual({ startByte: cursor, endByte: cursor + event.dataBytes.length })
          cursor += event.dataBytes.length
        }
      })
      const first = await client.attachTerminal(original.id, 0, { kind: 'terminal-read' })
      const atStart = position(first)
      expect(atStart.throughByte).toBe(10)

      await endpoint.resize(original.id, { cols: 76, rows: 26 })
      await endpoint.resize(original.id, { cols: 72, rows: 27 })
      const saved = { ...atStart, resizeRevision: atStart.resizeRevision + 1 }
      const runIdentity = { id: original.id, pid: original.pid }
      expect(await endpoint.input(original.id, 'TAIL\n')).toMatchObject({
        run: runIdentity, receipt: { type: 'input', range: { start_byte: 0, end_byte: 5 } }
      })
      await waitForOutput('TAIL\n')

      hosted = await hostedTestClient(client)
      const { sdk } = hosted
      const reopen = async (requested: typeof saved, latestOutputBytes: number) => {
        const snapshot = await sdk.readRunReplay({ runId: original.id }, 0, { kind: 'terminal-read', position: requested })
        expect(snapshot.run).toMatchObject({ runId: original.id, pid: original.pid, latestOutputBytes })
        expect(position(snapshot)).toEqual(requested)
        expect(snapshot.gap).toBeNull()
        expect(snapshot.replay[0]?.startByte).toBe(10)
        // PTY packet boundaries may vary. Preserve each byte's order relative to resize and read-position.
        const ordered = []
        for (const step of terminalContinuationSteps(snapshot)) {
          if (step.type === 'data') ordered.push(...step.dataBytes)
          else ordered.push(step)
        }
        return ordered
      }
      const restore = { type: 'restore', checkpoint: { throughByte: 10, resizeRevision: atStart.resizeRevision } }
      const firstResize = { type: 'resized', throughByte: 10, resizeRevision: saved.resizeRevision, size: { cols: 76, rows: 26 } }
      const secondResize = { type: 'resized', throughByte: 10, resizeRevision: saved.resizeRevision + 1, size: { cols: 72, rows: 27 } }
      const tail = Buffer.from('TAIL\n')
      expect(await reopen(saved, 15)).toMatchObject([
        restore, firstResize, { type: 'read-position', position: saved }, secondResize, ...tail
      ])

      // A reader at the head still needs the original bytes from its checkpoint to rebuild the screen.
      const advanced = { ...saved, throughByte: 15, resizeRevision: secondResize.resizeRevision }
      const throughPosition = [restore, firstResize, secondResize, ...tail, { type: 'read-position', position: advanced }]
      expect(await reopen(advanced, 15)).toMatchObject(throughPosition)

      await expect(sdk.readRunReplay({ runId: original.id }, 0, { kind: 'terminal-read',
        position: { ...saved, seedId: randomUUID() } }))
        .rejects.toMatchObject({ code: 'TERMINAL_READ_POSITION_UNAVAILABLE' })
      expect(await endpoint.input(original.id, 'LIVE\n')).toMatchObject({
        run: runIdentity, receipt: { type: 'input', range: { start_byte: 5, end_byte: 10 } }
      })
      await waitForOutput('TAIL\nLIVE\n')
      expect(await reopen(advanced, 20)).toMatchObject([...throughPosition, ...Buffer.from('LIVE\n')])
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

it.skipIf(!['darwin-arm64', 'linux-x64'].includes(platform))(
  'keeps the original Native reply owner across a detached query, split DCS, replay and keyboard input',
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'reply-'))
    vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', directory)
    const stateDir = defaultCtxmuxStateDirectory()
    const socketPath = defaultCtxmuxSocketPath()
    const profile = 'xterm_sixel_with_default_colors'
    const client = new AgentMuxClient({ store: new AgentMuxMemoryAgentSessionStore(),
      terminalReplyProfile: { [profile]: { foreground: [255, 240, 200], background: [0, 10, 12] } } })
    let runtime: Awaited<ReturnType<typeof activateRuntime>> | undefined
    let native: CtxmuxClient | undefined
    let hosted: Awaited<ReturnType<typeof hostedTestClient>> | undefined
    let runId: string | undefined
    try {
      await mkdir(stateDir, { recursive: true, mode: 0o700 })
      runtime = await activateRuntime({ executable: resolve(import.meta.dirname, '../vendor/ctxmux', platform, 'bin/ctxmuxd'),
        socketPath, stateDir })
      const endpoint = native = new CtxmuxClient({ socketPath, expectedRuntimeIdentity: runtime.runtime })
      await client.connectRuntime()
      // The child waits for the exact bytes, not a delay or the presence of a view.
      const child = String.raw`
        process.stdin.setRawMode(true)
        const steps = [['\x1b[?1;1R', 'ok'], ['s', '\x1bP$qm\x1b'], ['t', '\\'], ['\x1bP1$r0m\x1b\\', 'done'],
          ['c', '\x1b]10;?;?\x07'], ['\x1b]10;rgb:ffff/f0f0/c8c8\x1b\\\x1b]11;rgb:0000/0a0a/0c0c\x1b\\', 'colors'], ['k', 'K']]
        let pending = ''
        process.stdin.on('data', bytes => {
          pending += bytes
          while (steps.length && pending.startsWith(steps[0][0])) {
            const [expected, output] = steps.shift()
            pending = pending.slice(expected.length)
            process.stdout.write(output)
          }
        })
        process.stdout.write('\x1b[?6n')
      `
      const run = await client.createTerminal({ command: process.execPath, args: ['-e', child], workspacePath: directory })
      runId = run.runId
      const ref = { runId }
      const head = '\x1b[?6nok'
      await vi.waitFor(async () => expect(await endpoint.status(run.runId)).toMatchObject({
        pid: run.pid, latest_output_bytes: head.length, applied_input_bytes: 7
      }))
      hosted = await hostedTestClient(client)
      const { sdk } = hosted
      const events: Extract<AgentMuxClientEvent, { type: 'terminal-output' }>[] = []
      sdk.onRunEvent(run.runId, event => { if (event.type === 'terminal-output') events.push(event) })
      const initial = await sdk.attachTerminal(run.runId, 0, 'terminal')
      expect(initial.run).toMatchObject({ ...ref, pid: run.pid, terminalReplyProfile: profile })
      const waitFor = (text: string) => vi.waitFor(() =>
        expect(Buffer.concat(events.map(e => e.dataBytes)).toString()).toBe(text))
      const write = async (key: string, startByte: number) => {
        expect(await sdk.writeTerminalBytes(ref, key)).toMatchObject({
          ...ref, appliedByteRange: { startByte, endByte: startByte + 1 }
        })
      }
      await write('s', 7)
      const first = '\x1bP$qm\x1b'
      await waitFor(first)
      await write('t', 8)
      const dcs = first + '\\done'
      await waitFor(dcs)
      await write('c', 18)
      const query = '\x1b]10;?;?\x07'
      const live = dcs + query + 'colors'
      await waitFor(live)
      expect(events.flatMap(e => e.terminalReplies?.cancelBytes ?? [])).toEqual([
        head.length + first.length - 1, head.length + dcs.length + query.length - 1
      ])
      expect(events.every(e => e.terminalReplies?.profile === profile && e.terminalReplies.queryEndBytes?.length === 0)).toBe(true)
      const replay = await sdk.readRunReplay(ref, 0, 'terminal')
      expect(replay.run).toMatchObject({ ...ref, pid: run.pid, latestOutputBytes: head.length + live.length })
      expect(replay.replay.every(chunk => !chunk.terminalReplies)).toBe(true)
      await write('k', 19 + '\x1b]10;rgb:ffff/f0f0/c8c8\x1b\\\x1b]11;rgb:0000/0a0a/0c0c\x1b\\'.length)
      await waitFor(live + 'K')
    } finally {
      try { await hosted?.dispose(); await client.dispose() }
      finally {
        try { if (runId && native) await native.stop(await native.prepareStop(runId)) }
        finally { await runtime?.shutdown(); await rm(directory, { recursive: true, force: true }) }
      }
    }
  }, 15000
)
