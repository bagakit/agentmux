import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'
import type { AgentExecutorConfig, AgentExecutorProfile, AgentExecutorRotation, AgentSessionHistoryPageOptions } from './types.js'

/** Apply the same overrides when launching, checking a fork, reading history or locating a Hook. */
export function applyExecutorProfile<T extends Pick<AgentSessionHistoryPageOptions, 'commandOverride' | 'args' | 'env'>>(
  base: T, profile: AgentExecutorProfile
) {
  return { ...base, ...(profile.command === undefined ? {} : { commandOverride: profile.command }),
    ...(profile.args === undefined ? {} : { args: profile.args }), env: { ...base.env, ...profile.env } }
}

type Source = 'registered' | 'configured'
const code = 'INVALID_EXECUTOR_CONFIGURATION'
const utf8 = new TextEncoder()
const invalid = (message: string): never => { throw new AgentMuxError(message, code) }

function text(value: unknown, field: string, limit = 4096): string {
  if (typeof value !== 'string' || !value.trim() || /[\0\r\n]/u.test(value) || utf8.encode(value).length > limit) {
    return invalid(`${field} is invalid.`)
  }
  return value
}

/** Existing AppConfig base fields require nonempty strings and retain their exact bytes. */
function templateText(value: unknown, field: string): string {
  return typeof value === 'string' && value.length > 0 ? value : invalid(`${field} is invalid.`)
}

function array(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
    Reflect.ownKeys(value).length !== value.length + 1) return invalid(`${field} must be an array.`)
  for (let i = 0; i < value.length; i++) {
    const item = Object.getOwnPropertyDescriptor(value, i)
    if (!item?.enumerable || !('value' in item)) return invalid(`${field} must contain only JSON data.`)
  }
  return value
}

function command(value: unknown, field: string, source: Source): string {
  const result = text(value, field)
  if (source === 'configured') return result
  const name = result.trim()
  if (!name.startsWith('/') && name.includes('/')) {
    return invalid(`${field} must be an absolute path or a command name on the target Host PATH. Register the wrapper with its absolute path.`)
  }
  return name
}

function args(value: unknown, field: string, strict: boolean): string[] {
  const entries = array(value, field)
  if (strict && entries.length > 256) return invalid(`${field} has too many arguments.`)
  return entries.map(arg => {
    if (typeof arg !== 'string' || strict && (arg.includes('\0') || utf8.encode(arg).length > 16 * 1024)) return invalid(`${field} is invalid.`)
    return arg
  })
}

function env(value: unknown, field: string, strict: boolean): Record<string, string> {
  const entries = Object.entries(rpcRecord(value, undefined, code))
  if (strict && entries.length > 256) return invalid(`${field} has too many variables.`)
  return Object.fromEntries(entries.map(([key, item]) => {
    if (typeof item !== 'string' || strict && (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key) ||
      item.includes('\0') || utf8.encode(item).length > 16 * 1024)) return invalid(`${field} is invalid.`)
    return [key, item]
  }))
}

const identityFields = ['id', 'label', 'disabled']
const profileFields = [...identityFields, 'command', 'args', 'env']
const rotationFields = ['strategy', 'fallback', 'profiles']
export type AgentExecutorRotationSummary = Pick<AgentExecutorRotation, 'strategy' | 'fallback'> & {
  profiles: (Pick<AgentExecutorProfile, 'id' | 'label' | 'disabled'> & { active?: number })[]
  nextId?: string
  last?: { id: string; attempted: string[] }
}

/** A descriptor contains only authored public identities, never invocation overrides. */
export function executorRotationSummary(rotation: AgentExecutorRotation): AgentExecutorRotationSummary {
  return { strategy: rotation.strategy, fallback: rotation.fallback,
    profiles: rotation.profiles.map(({ id, label, disabled }) => ({ id, label, ...(disabled ? { disabled } : {}) })) }
}

function rotation(value: unknown, source: Source | 'summary'): AgentExecutorRotation {
  const { strategy, fallback, profiles } = rpcRecord(value, source === 'summary' ? [...rotationFields, 'nextId', 'last'] : rotationFields, code)
  if (strategy !== 'round-robin' && strategy !== 'least-active' && strategy !== 'priority') return invalid('Select a valid rotation strategy.')
  if (typeof fallback !== 'boolean') return invalid('Rotation fallback must be a boolean.')
  const list = array(profiles, 'Rotation profiles')
  if (!list.length) return invalid('Rotation requires at least one profile.')
  const ids = new Set<string>()
  return { strategy, fallback, profiles: list.map((entry, index) => {
    const name = `Profile ${index + 1}`
    const input = rpcRecord(entry, source === 'summary' ? [...identityFields, 'active'] : profileFields, code)
    const id = text(input.id, `${name} ID`, 512)
    if (id !== id.trim() || ids.has(id)) return invalid(`${name} needs a unique ID without leading or trailing spaces.`)
    ids.add(id)
    const profile: AgentExecutorProfile = { id, label: text(input.label, `${name} label`) }
    if (Object.hasOwn(input, 'disabled')) {
      if (input.disabled !== true) return invalid(`${name} disabled must be true or absent.`)
      profile.disabled = true
    }
    if (source === 'summary') {
      if (Object.hasOwn(input, 'active') && (typeof input.active !== 'number' || !Number.isSafeInteger(input.active) || input.active < 0)) {
        return invalid('Invalid active profile count.')
      }
    } else {
      if (Object.hasOwn(input, 'command')) profile.command = command(input.command, `${name} command`, source)
      if (Object.hasOwn(input, 'args')) profile.args = args(input.args, `${name} arguments`, true)
      if (Object.hasOwn(input, 'env')) profile.env = env(input.env, `${name} environment`, true)
    }
    return profile
  }) }
}

export function parseAgentExecutorRotation(value: unknown, source: Source = 'configured'): AgentExecutorRotation {
  return rotation(value, source)
}

export function parseExecutorSelection(value: unknown) {
  const last = rpcRecord(value, ['id', 'attempted'], code)
  const attempted = array(last.attempted, 'Attempted profiles').map(id => text(id, 'Profile ID', 512))
  const id = attempted.at(-1)
  if (!id || last.id !== id || attempted.length !== new Set(attempted).size) {
    return invalid('Invalid profile selection receipt.')
  }
  return { id, attempted }
}

export function parseAgentExecutorRotationSummary(value: unknown): AgentExecutorRotationSummary {
  const { profiles } = rotation(value, 'summary')
  const summary = value as AgentExecutorRotationSummary
  if (Object.hasOwn(summary, 'nextId') && !profiles.some(profile => !profile.disabled && profile.id === summary.nextId)) {
    return invalid('Invalid next profile.')
  }
  if (Object.hasOwn(summary, 'last')) parseExecutorSelection(summary.last)
  return summary
}

/** Freeze the same private launch fields for local SDK creation across all first-party callers. */
export function executorLaunchConfiguration(config: AgentExecutorConfig) {
  return { commandOverride: config.command, args: [...config.args], env: { ...config.env },
    injectAgentMuxGuide: config.injectAgentMuxGuide, ...(config.terminalOnly ? { terminalOnly: true as const } : {}),
    ...(config.rotation ? { executorRotation: structuredClone(config.rotation) } : {}) }
}

/** AppConfig can contain presentation metadata, literal environment keys and workspace-relative commands. */
export function parseAgentExecutorConfig(value: unknown, source: Source = 'registered'): AgentExecutorConfig {
  const strict = source === 'registered'
  const input = rpcRecord(value, strict ? ['label', 'providerId', 'command', 'args', 'env', 'injectAgentMuxGuide', 'terminalOnly', 'rotation'] : undefined, code)
  if (typeof input.injectAgentMuxGuide !== 'boolean') return invalid('Executor guide setting is invalid.')
  if (input.terminalOnly !== undefined && input.terminalOnly !== true) return invalid('The Executor Terminal-only restriction must be true or absent.')
  const baseText = strict ? text : templateText
  return { label: baseText(input.label, 'Executor label'), providerId: baseText(input.providerId, 'Executor Provider'),
    command: strict ? command(input.command, 'Executor command', source) : templateText(input.command, 'Executor command'),
    args: args(input.args, 'Executor arguments', strict),
    env: env(input.env, 'Executor environment', strict), injectAgentMuxGuide: input.injectAgentMuxGuide,
    ...(input.terminalOnly ? { terminalOnly: true } : {}),
    ...(Object.hasOwn(input, 'rotation') ? { rotation: parseAgentExecutorRotation(input.rotation, source) } : {}) }
}
