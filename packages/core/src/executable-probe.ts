import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import type { AgentMuxExecutorProbeResult } from './control.js'
import { AgentMuxError } from './errors.js'
import { missingExecutableCause } from './executable-diagnostics.js'
import type { AgentCapabilitySnapshot } from './types.js'
import type { AgentProvider } from './agent-provider.js'

/** The executing Host's original invocation context. Omission never selects a workspace. */
export type AgentExecutableProbeContext = {
  workspacePath?: string
  env?: Readonly<Record<string, string>>
}

/** Resolve the Provider's command and observe the filesystem of the process executing this check. */
export async function probeExecutorAvailability(
  provider: AgentProvider, commandOverride?: string, context: AgentExecutableProbeContext = {}
): Promise<AgentMuxExecutorProbeResult> {
  let resolvedCommand: string | undefined
  await provider.probeCapabilities({
    async hasExecutable(command) { resolvedCommand = command; return false }
  }, commandOverride)
  if (resolvedCommand === undefined) throw new AgentMuxError('Executor availability probe did not resolve a command.', 'AGENT_NOT_FOUND')
  return await classifyExecutable(resolvedCommand, context)
}

/** Observe one command without executing it or modifying the Host environment. */
export async function classifyExecutable(executable: string, context: AgentExecutableProbeContext = {}): Promise<AgentMuxExecutorProbeResult> {
  const result = await findHostExecutable(executable, context)
  return { ...result, executable }
}

/** Use the same Host search as discovery, retaining the selected path for launch only. */
export async function resolveHostExecutable(command: string, options: { workspacePath?: string; env: Readonly<Record<string, string | undefined>> }): Promise<string> {
  const result = await findHostExecutable(command, { ...options, env: { PATH: options.env.PATH ?? '' } })
  if (result.availability === 'available') return result.executable
  if (result.cause?.code === 'EXECUTABLE_WORKSPACE_REQUIRED') throw new Error('The exact backend launch directory is required to resolve this native executable')
  throw new Error('The native executable is unavailable on this helper Host')
}

async function findHostExecutable(executable: string, context: AgentExecutableProbeContext): Promise<AgentMuxExecutorProbeResult> {
  const searchPath = context.env?.PATH ?? process.env.PATH ?? ''
  const candidates = isAbsolute(executable) || executable.includes('/')
    ? [executable]
    : searchPath === '' && context.workspacePath === undefined ? []
      : searchPath.split(delimiter).map(directory => join(directory, executable))
  if (candidates.length === 0) return { executable, availability: 'check-failed', cause: {
    code: 'EXECUTABLE_SEARCH_UNAVAILABLE',
    message: `No candidate path was searchable for "${executable}". Check PATH and the shell environment this app was launched from.`
  } }
  let unknown: { code: string; message: string } | undefined
  let relative: { code: string; message: string } | undefined
  let notFile: { code: string; message: string } | undefined
  for (const value of candidates) {
    if (!isAbsolute(value) && context.workspacePath === undefined) {
      relative ??= { code: 'EXECUTABLE_WORKSPACE_REQUIRED', message: 'The executable candidate depends on its execution workspace. Supply that workspace to check the original launch.' }
      continue
    }
    const candidate = isAbsolute(value) ? value : resolve(context.workspacePath!, value)
    try {
      const metadata = await stat(candidate)
      if (!metadata.isFile()) {
        notFile ??= { code: 'EXECUTABLE_NOT_FILE', message: `${candidate} is ${metadata.isDirectory() ? 'a directory' : 'not a regular file'}; expected a regular executable file.` }
        continue
      }
      await access(candidate, constants.X_OK)
      // An earlier workspace-dependent PATH entry may select another executable.
      if (relative) return { executable, availability: 'check-failed', cause: relative }
      return { executable: candidate, availability: 'available' }
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
        ? error.code : 'EXECUTABLE_CHECK_FAILED'
      if (code !== 'ENOENT' && code !== 'ENOTDIR') unknown ??= { code, message: error instanceof Error ? error.message : String(error) }
    }
  }
  if (relative || unknown) return { executable, availability: 'check-failed', cause: (relative ?? unknown)! }
  return { executable, availability: 'missing', cause: notFile ?? missingExecutableCause(executable) }
}

/** Explain the original preflight without replacing it with a second filesystem observation. */
export function executorUnavailableError(label: string, capability: AgentCapabilitySnapshot): AgentMuxError {
  const result = capability.executableObservation
  if (!result || result.executable !== capability.executable) return new AgentMuxError(
    `${label} did not confirm support for this executable. Check the Provider configuration before retrying.`, 'AGENT_NOT_FOUND', 'provider-unavailable')
  if (result.availability === 'check-failed') return new AgentMuxError(
    `Could not verify the ${label} executable on this host: ${result.cause.code}: ${result.cause.message}`,
    'AGENT_NOT_FOUND', 'executor-check-failed')
  if (result.availability === 'available') return new AgentMuxError(
    `${label} did not confirm support for this executable despite its available filesystem observation. Check the Provider configuration before retrying.`, 'AGENT_NOT_FOUND', 'provider-unavailable')
  return new AgentMuxError(result.cause ? `The configured ${label} executable is not available: ${result.cause.message}`
    : missingExecutableCause(capability.executable).message, 'AGENT_NOT_FOUND', 'executor-missing')
}
