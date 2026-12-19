import { AgentMuxError } from './errors.js'
import { parseAgentExecutorRotation } from './executor-configuration.js'
import type { AgentExecutorProfile, AgentExecutorRotation, AgentSessionHistoryPageOptions } from './types.js'

type Options = Pick<AgentSessionHistoryPageOptions, 'commandOverride' | 'args' | 'env'>
export type NativeExecutorOptions = Options & { executorRotation?: AgentExecutorRotation }

function profileOptions(base: Options, profile: AgentExecutorProfile) {
  return { commandOverride: profile.command ?? base.commandOverride, args: profile.args ?? base.args,
    env: { ...base.env, ...profile.env } }
}

/** Native directory identity is determined by the Provider. Never infer it from a key or a path prefix. */
export function nativeExecutorSources(input: NativeExecutorOptions) {
  const rotation = parseAgentExecutorRotation(input.executorRotation)
  const seen = new Set<string>()
  const sources = []
  for (const profile of rotation.profiles) {
    if (profile.disabled) continue
    const options = profileOptions(input, profile)
    const key = JSON.stringify(Object.entries(options.env).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
    if (seen.has(key)) continue
    seen.add(key)
    sources.push({ profile, options })
  }
  if (!sources.length) throw new AgentMuxError('All Executor profiles are paused. Enable a profile to use a native source.', 'EXECUTOR_PROFILES_PAUSED')
  return sources
}

/** Preview and import resolve the same exact original. A changed, unreadable or unknown source never authorizes another launch. */
export async function matchNativeExecutor(input: NativeExecutorOptions, assertSource: (env: Record<string, string | undefined>) => Promise<void>) {
  let mismatch: unknown, unavailable: unknown
  for (const source of nativeExecutorSources(input)) {
    try {
      await assertSource(source.options.env)
      return source
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code
      if (code === 'INVALID_AGENT_NATIVE_RESUME_SOURCE') mismatch = error
      else if (code && ['ENOTDIR', 'ENOENT', 'EACCES', 'EPERM'].includes(code)) unavailable ??= error
      else throw error
    }
  }
  throw unavailable ?? mismatch
}
