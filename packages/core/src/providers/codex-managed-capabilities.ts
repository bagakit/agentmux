import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { codexLaunchCapabilities, type CodexLaunchCapabilities, type CodexManagedRunPlan } from '@agentmux/providers/codex/input-protocol'
import type { AgentProvider } from '../agent-provider.js'
import type { AgentManagedLaunchRelease } from '../types.js'
import { resolveHostExecutable } from '../executable-probe.js'
import { runProcess } from '../process-runner.js'

type LaunchProbe = NonNullable<AgentProvider['readManagedLaunchRelease']>
type Observation = { release: AgentManagedLaunchRelease; capabilities?: CodexLaunchCapabilities }
type Declaration = { label: string | undefined; schema: unknown }

export async function readCodexLaunchProtocol(executable: string, env: Parameters<LaunchProbe>[1], cwd: string) {
  const options = { env, cwd, maxOutputBytes: 128 * 1024 }
  const address = 'ws://127.0.0.1:0'
  // Exercise the option parser without connecting a frontend or starting a server.
  const frontend = await runProcess(executable, ['--remote', address, '--remote-auth-token-env', 'AGENTMUX_PROBE', '--cd', cwd, '--help'], { ...options, timeoutMs: 5000 })
  if (frontend.exitCode !== 0) return undefined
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
    if (generated.exitCode !== 0) return undefined
    const file = join(directory, 'codex_app_server_protocol.v2.schemas.json')
    return JSON.parse(await readFile(file, 'utf8')) as unknown
  } finally {
    clearTimeout(timer)
    controller.abort()
    await rm(directory, { recursive: true, force: true })
  }
}

// A launcher can select another implementation without changing its file
// or label. Share only a concurrent read in the same execution context.
const active = new Map<string, Promise<Declaration>>()

async function identify(command: string, env: Parameters<LaunchProbe>[1], cwd: string) {
  const path = await resolveHostExecutable(command, { workspacePath: cwd, env: { PATH: 'PATH' in env ? env.PATH : process.env.PATH } })
  const file = await stat(path, { bigint: true })
  const key = JSON.stringify([path, String(file.dev), String(file.ino), String(file.size), String(file.ctimeNs)])
  return { path, key }
}

async function discover(executable: string, env: Parameters<LaunchProbe>[1], cwd: string): Promise<Declaration> {
  const version = await runProcess(executable, ['--version'], { env, cwd, timeoutMs: 2000, maxOutputBytes: 4096 }).catch(() => undefined)
  const label = version?.exitCode === 0 ? version.stdout.trim() : undefined
  const schema = await readCodexLaunchProtocol(executable, env, cwd)
  return { label, schema }
}

export async function observeCodexLaunch(command: string, env: Parameters<LaunchProbe>[1], cwd: string,
  plan?: CodexManagedRunPlan): Promise<Observation> {
  try {
    const executable = await identify(command, env, cwd)
    const environment = { ...process.env, ...env }
    const entries = Object.keys(environment).sort().map(name => [name, environment[name]])
    const key = createHash('sha256').update(JSON.stringify([executable.key, cwd, entries])).digest('hex')
    let pending = active.get(key)
    if (!pending) {
      pending = discover(executable.path, environment, cwd).finally(() => { active.delete(key) })
      active.set(key, pending)
    }
    const { label, schema } = await pending
    if ((await identify(command, env, cwd)).key !== executable.key) throw new Error('The original executable changed during protocol discovery.')
    const capabilities = codexLaunchCapabilities(schema, plan)
    const parsed = /^codex-cli (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/u.exec(label ?? '')?.[1]
    if (!parsed || parsed.length > 128) return {
      release: { state: 'unconfirmed', reason: label === undefined ? 'probe-failed' : 'unrecognized-output' }, capabilities
    }
    const supported = plan ? (plan.resume ? capabilities.resume : capabilities.create) : capabilities.create || capabilities.resume
    return { release: { state: supported ? 'supported' : 'unsupported', release: parsed }, capabilities }
  } catch { return { release: { state: 'unconfirmed', reason: 'probe-failed' } } }
}

export const readCodexManagedLaunchRelease: LaunchProbe = async (...args) => (await observeCodexLaunch(...args)).release
