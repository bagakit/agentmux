import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { runScopedHookCommand } from '../src/providers/shared.js'

const runner = fileURLToPath(new URL('../bin/agentmux-hook.js', import.meta.url))

async function invoke(program: string, args: string[], env: NodeJS.ProcessEnv, input: string) {
  const child = spawn(program, args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
  let stdout = '', stderr = ''
  child.stdout.on('data', chunk => { stdout += String(chunk) })
  child.stderr.on('data', chunk => { stderr += String(chunk) })
  const result = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve({ code, signal }))
  })
  child.stdin.on('error', error => { if ((error as NodeJS.ErrnoException).code !== 'EPIPE') throw error })
  child.stdin.end(input)
  const exit = await result
  return { ...exit, stdout, stderr }
}

/** The actual packaged Hook entry sends to a private HTTP observer; no Provider config is installed. */
async function withCapture(use: (env: NodeJS.ProcessEnv, bodies: Record<string, unknown>[]) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'amux-launch-hook-'))
  const bodies: Record<string, unknown>[] = []
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    bodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>)
    response.writeHead(204, { 'x-agentmux-hook-mode': 'observer' })
    response.end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Private Hook observer has no endpoint.')
  // The path exercises expansion and quoting; Node resolves the original module behind the symlink.
  const relocated = join(directory, `runner with spaces ' " \\ hook.js`)
  await symlink(runner, relocated)
  const env = { PATH: process.env.PATH, HOME: directory, AGENTMUX_STATE_DIRECTORY: directory,
    AGENTMUX_ENV: '1', AGENTMUX_PROVIDER_ID: 'claude', AGENTMUX_HOOK_PROVIDER: 'claude',
    AGENTMUX_HOOK_PAYLOAD_KEY: 'hook_event_name', AGENTMUX_HOOK_URL: `http://127.0.0.1:${address.port}/hook`,
    AGENTMUX_HOOK_TOKEN: 'private-launch-hook-token', AGENTMUX_HOOK_NODE: process.execPath,
    AGENTMUX_HOOK_RUNNER: relocated }
  try { await use(env, bodies) }
  finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await rm(directory, { recursive: true, force: true })
  }
}

const payload = JSON.stringify({ hook_event_name: 'Stop', session_id: 'private-original-native' })

describe('launch-scoped Hooks through the real Hook entry', () => {
  it('runs the generated launch command through its env-located runner, including paths with shell characters', async () => {
    await withCapture(async (env, bodies) => {
      const result = await invoke('/bin/sh', ['-c', runScopedHookCommand('claude')],
        { ...env, AGENTMUX_HOOK_LAUNCH_SCOPED: '1' }, payload)
      expect(result).toEqual({ code: 0, signal: null, stdout: '{}\n', stderr: '' })
      expect(bodies).toHaveLength(1)
      expect(bodies[0]).toMatchObject({ eventName: 'Stop', payload: { session_id: 'private-original-native' } })
    })
  })

  it('answers an unmarked leftover before stdin and never sends its event in a launch-scoped Run', async () => {
    await withCapture(async (env, bodies) => {
      const result = await invoke(process.execPath, [runner], { ...env, AGENTMUX_HOOK_LAUNCH_SCOPED: '1' },
        'x'.repeat(200 * 1024))
      expect(result).toEqual({ code: 0, signal: null, stdout: '{}\n', stderr: '' })
      expect(bodies).toEqual([])
    })
  })

  it.each(['0', undefined])('preserves ordinary unmarked Hook delivery when launch scope is %s', async scope => {
    await withCapture(async (env, bodies) => {
      const result = await invoke(process.execPath, [runner], { ...env, AGENTMUX_HOOK_LAUNCH_SCOPED: scope }, payload)
      expect(result).toEqual({ code: 0, signal: null, stdout: '{}\n', stderr: '' })
      expect(bodies).toHaveLength(1)
      expect(bodies[0]).toMatchObject({ eventName: 'Stop', payload: { session_id: 'private-original-native' } })
    })
  })

  it('loads the delivery dependencies only for an actual delivery through the absolute entry', async () => {
    // Observe the real Node loader in a fresh process for every invocation.
    const monitor = `import { registerHooks } from 'node:module'
      const loaded = { files: [], bytes: 0 }
      registerHooks({ load(url, context, next) {
        const result = next(url, context)
        if (url.startsWith('file:')) {
          loaded.files.push(url.split('/').pop())
          loaded.bytes += Buffer.byteLength(result.source ?? '')
        }
        return result
      } })
      process.on('exit', () => process.stderr.write(JSON.stringify(loaded)))`
    const args = ['--import', 'data:text/javascript,' + encodeURIComponent(monitor), runner, '--event', 'PreToolUse']
    const delivery = ['object-id.js', 'agent-hook-delivery.js', 'agent-usage-transcript.js', 'provider-usage.js']
    await withCapture(async (env, bodies) => {
      let passiveBytes = 0
      for (const [settings, stdout] of [
        [{ AGENTMUX_HOOK_LAUNCH_SCOPED: '1' }, '{}\n'],
        [{ AGENTMUX_ENV: '', AGENTMUX_HOOK_PROVIDER: 'antigravity' }, '{"decision":"ask"}\n']
      ] as const) {
        const result = await invoke(process.execPath, args, { ...env, ...settings }, payload)
        expect(result).toMatchObject({ code: 0, signal: null, stdout })
        const loaded: { files: string[]; bytes: number } = JSON.parse(result.stderr)
        expect(loaded.bytes).toBeGreaterThan(0)
        passiveBytes = Math.max(passiveBytes, loaded.bytes)
        expect(loaded.files).toContain('agent-hook-command.js')
        expect(loaded.files.filter(name => delivery.includes(name))).toEqual([])
        expect(bodies).toEqual([])
      }
      const active = await invoke(process.execPath, args, env, payload)
      expect(active).toMatchObject({ code: 0, signal: null, stdout: '{}\n' })
      const loaded = JSON.parse(active.stderr)
      expect(loaded.bytes).toBeGreaterThan(passiveBytes)
      expect(loaded.files).toEqual(expect.arrayContaining(['object-id.js', 'agent-hook-delivery.js']))
      expect(bodies).toHaveLength(1)
      expect(bodies[0]).toMatchObject({ eventName: 'PreToolUse', decision: true })

      const gated = await invoke(process.execPath, args, { ...env, AGENTMUX_HOOK_PROVIDER: 'antigravity' }, payload)
      expect(gated).toMatchObject({ code: 0, signal: null, stdout: '{"decision":"ask"}\n' })
      expect(bodies).toHaveLength(2)
      expect(bodies[1]).toMatchObject({ eventName: 'PreToolUse' })
      expect(bodies[1]).not.toHaveProperty('decision')
    })
  })

  it('preserves diagnostics for an unavailable tool context even on a leftover', async () => {
    await withCapture(async (env, bodies) => {
      const result = await invoke(process.execPath, [runner],
        { ...env, AGENTMUX_HOOK_LAUNCH_SCOPED: '1', AGENTMUX_TOOL_CONTEXT: 'unconfigured' }, payload)
      expect(result).toMatchObject({ code: 1, signal: null, stdout: '{}\n', stderr: expect.stringContaining('Agent control is unavailable') })
      expect(bodies).toEqual([])
    })
  })

  it('keeps a launch declaration passive outside a Run whose Core provides its runner', async () => {
    await withCapture(async (env, bodies) => {
      const result = await invoke('/bin/sh', ['-c', runScopedHookCommand('claude')], {
        PATH: env.PATH, HOME: env.HOME, AGENTMUX_STATE_DIRECTORY: env.AGENTMUX_STATE_DIRECTORY
      }, payload)
      expect(result).toEqual({ code: 0, signal: null, stdout: '{}\n', stderr: '' })
      expect(bodies).toEqual([])
    })
  })
})
