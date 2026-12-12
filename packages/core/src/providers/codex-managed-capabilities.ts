import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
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

// These two older contracts predate selectable history. Their different empty
// thread behaviour cannot be inferred from a thread/start declaration.
function historicalContract(release: string | undefined): CodexLaunchCapabilities | undefined {
  if (release === '0.163.0') return { create: 'direct', resume: true }
  if (release === '0.165.0') return { create: false, resume: true }
}

async function inspectProtocol(executable: string, env: Parameters<LaunchProbe>[1], cwd: string) {
  const options = { env, cwd, timeoutMs: 5000, maxOutputBytes: 128 * 1024 }
  const address = 'ws://127.0.0.1:0'
  // Exercise the option parser without connecting a frontend or starting a server.
  const frontend = await runProcess(executable, ['--remote', address, '--remote-auth-token-env', 'AGENTMUX_PROBE', '--cd', cwd, '--help'], options)
  if (frontend.exitCode !== 0) return unsupported
  const directory = await mkdtemp(join(tmpdir(), 'amux-protocol-'))
  try {
    const generated = await runProcess(executable, ['app-server', '--listen', address, '--ws-auth', 'capability-token',
      '--ws-token-sha256', '0'.repeat(64), 'generate-json-schema', '--experimental', '--out', directory], options)
    if (generated.exitCode !== 0) return unsupported
    const file = join(directory, 'codex_app_server_protocol.v2.schemas.json')
    return codexLaunchCapabilities(JSON.parse(await readFile(file, 'utf8')))
  } finally { await rm(directory, { recursive: true, force: true }) }
}

// Share only the immutable protocol declaration. No account, workspace, Run,
// listener or live input permission can be inferred from this cache.
const probes = new Map<string, Promise<CodexLaunchCapabilities>>()
async function identity(path: string, release: string | undefined) {
  const file = await stat(path, { bigint: true })
  return JSON.stringify([path, release, String(file.dev), String(file.ino), String(file.size), String(file.ctimeNs)])
}

async function protocol(command: string, env: Parameters<LaunchProbe>[1], cwd: string, release: string | undefined) {
  const locate = () => resolveHostExecutable(command, { workspacePath: cwd, env: { PATH: env.PATH ?? process.env.PATH } })
  const executable = await locate()
  const key = await identity(executable, release)
  const existing = probes.get(key)
  if (existing) return await existing
  const pending = inspectProtocol(executable, env, cwd).then(async capabilities => {
    if (await identity(await locate(), release) !== key) throw new Error('The original executable changed during protocol discovery.')
    return capabilities
  })
  if (probes.size >= 16) probes.delete(probes.keys().next().value!)
  probes.set(key, pending)
  let result: CodexLaunchCapabilities | undefined
  try { result = await pending; return result }
  finally {
    if (!result?.resume && !result?.create && probes.get(key) === pending) probes.delete(key)
  }
}

export async function observeCodexLaunch(command: string, env: Parameters<LaunchProbe>[1], cwd: string): Promise<Observation> {
  // Release text is diagnostic metadata. An unfamiliar label cannot revoke a
  // working protocol, and only a recognized historical contract can opt out.
  const version = await runProcess(command, ['--version'], { env, cwd, timeoutMs: 2000, maxOutputBytes: 4096 }).catch(() => undefined)
  const label = version?.exitCode === 0 ? version.stdout.trim() : ''
  const parsed = /^codex-cli (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/u.exec(label)?.[1]
  const release = parsed && parsed.length <= 128 ? parsed : undefined
  try {
    const capabilities = historicalContract(release) ?? await protocol(command, env, cwd, release)
    if (!release) return {
      release: { state: 'unconfirmed', reason: version?.exitCode === 0 ? 'unrecognized-output' : 'probe-failed' }, capabilities
    }
    return { release: { state: capabilities.create || capabilities.resume ? 'supported' : 'unsupported', release }, capabilities }
  } catch { return { release: { state: 'unconfirmed', reason: 'probe-failed' } } }
}

export const readCodexManagedLaunchRelease: LaunchProbe = async (...args) => (await observeCodexLaunch(...args)).release
