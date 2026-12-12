import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { codexLaunchCapabilities, type CodexLaunchCapabilities } from '@agentmux/providers/codex/input-protocol'
import type { AgentProvider } from '../agent-provider.js'
import type { AgentManagedLaunchRelease } from '../types.js'
import { resolveHostExecutable } from '../executable-probe.js'
import { runProcess } from '../process-runner.js'

type LaunchProbe = NonNullable<AgentProvider['readManagedLaunchRelease']>
type Observation = { release: AgentManagedLaunchRelease; capabilities?: CodexLaunchCapabilities }
const unsupported = { create: false, resume: false } as const

async function inspectProtocol(executable: string, env: Parameters<LaunchProbe>[1], cwd: string) {
  const options = { env, cwd, maxOutputBytes: 128 * 1024 }
  const address = 'ws://127.0.0.1:0'
  // Exercise the option parser without connecting a frontend or starting a server.
  const frontend = await runProcess(executable, ['--remote', address, '--remote-auth-token-env', 'AGENTMUX_PROBE', '--cd', cwd, '--help'], { ...options, timeoutMs: 5000 })
  if (frontend.exitCode !== 0) return unsupported
  const directory = await mkdtemp(join(tmpdir(), 'amux-protocol-'))
  // Exporting the bundle writes many files. Check only slow exports and
  // only for forward progress. A partial bundle never qualifies a launch.
  const controller = new AbortController()
  const idleMs = 5000
  let count = 0
  async function checkProgress() {
    const entries = await readdir(directory, { recursive: true, withFileTypes: true }).catch(() => [])
    if (controller.signal.aborted) return
    const next = entries.filter(entry => entry.isFile() && entry.name.endsWith('.json')).length
    if (next <= count) return controller.abort()
    count = next
    timer = setTimeout(checkProgress, idleMs)
  }
  let timer = setTimeout(checkProgress, idleMs)
  try {
    const generated = await runProcess(executable, ['app-server', '--listen', address, '--ws-auth', 'capability-token',
      '--ws-token-sha256', '0'.repeat(64), 'generate-json-schema', '--experimental', '--out', directory], { ...options, signal: controller.signal })
    if (generated.exitCode !== 0) return unsupported
    const file = join(directory, 'codex_app_server_protocol.v2.schemas.json')
    return codexLaunchCapabilities(JSON.parse(await readFile(file, 'utf8')))
  } finally {
    clearTimeout(timer)
    controller.abort()
    await rm(directory, { recursive: true, force: true })
  }
}

// Share only the immutable protocol declaration. No account, workspace, Run,
// listener or live input permission can be inferred from this cache.
const declarations = new Map<string, CodexLaunchCapabilities>()
const active = new Map<string, Promise<Observation>>()

async function identify(command: string, env: Parameters<LaunchProbe>[1], cwd: string) {
  const path = await resolveHostExecutable(command, { workspacePath: cwd, env: { PATH: 'PATH' in env ? env.PATH : process.env.PATH } })
  const file = await stat(path, { bigint: true })
  const key = JSON.stringify([path, String(file.dev), String(file.ino), String(file.size), String(file.ctimeNs)])
  return { path, key }
}

async function discover(command: string, env: Parameters<LaunchProbe>[1], cwd: string,
  executable: Awaited<ReturnType<typeof identify>>): Promise<Observation> {
  // Recheck the label on each new observation, including for launchers whose
  // underlying CLI can change without replacing the launcher itself.
  const version = await runProcess(executable.path, ['--version'], { env, cwd, timeoutMs: 2000, maxOutputBytes: 4096 }).catch(() => undefined)
  const label = version?.exitCode === 0 ? version.stdout.trim() : ''
  const parsed = /^codex-cli (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/u.exec(label)?.[1]
  const release = parsed && parsed.length <= 128 ? parsed : undefined
  const key = JSON.stringify([executable.key, release])
  const known = declarations.get(key)
  const capabilities = known ?? await inspectProtocol(executable.path, env, cwd)
  if ((await identify(command, env, cwd)).key !== executable.key) throw new Error('The original executable changed during protocol discovery.')
  if (!release) return {
    release: { state: 'unconfirmed', reason: version?.exitCode === 0 ? 'unrecognized-output' : 'probe-failed' }, capabilities
  }
  const supported = capabilities.create || capabilities.resume
  if (!known && supported) {
    if (declarations.size >= 16) declarations.delete(declarations.keys().next().value!)
    declarations.set(key, capabilities)
  }
  return { release: { state: supported ? 'supported' : 'unsupported', release }, capabilities }
}

export async function observeCodexLaunch(command: string, env: Parameters<LaunchProbe>[1], cwd: string): Promise<Observation> {
  try {
    const executable = await identify(command, env, cwd)
    const pending = active.get(executable.key)
    if (pending) return await pending
    const observation = discover(command, env, cwd, executable)
    active.set(executable.key, observation)
    try { return await observation }
    finally { active.delete(executable.key) }
  } catch { return { release: { state: 'unconfirmed', reason: 'probe-failed' } } }
}

export const readCodexManagedLaunchRelease: LaunchProbe = async (...args) => (await observeCodexLaunch(...args)).release
