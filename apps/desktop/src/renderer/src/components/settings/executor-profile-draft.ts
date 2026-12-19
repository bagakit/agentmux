import { parseAgentExecutorRotation } from '@agentmux/core/executor-configuration'
import { quote } from 'shlex'
import type { AgentExecutorConfig } from '../../../../shared/contracts'
import { parseExecutorArgs } from '../../lib/executors'

type Rotation = NonNullable<AgentExecutorConfig['rotation']>
type Profile = Rotation['profiles'][number]
export type ProfileDraft = Pick<Profile, 'id' | 'label' | 'disabled'> & {
  command: string
  /** undefined inherits the base argv, an empty string explicitly clears it. */
  args: string | undefined
  env: string
}
export type RotationDraft = Omit<Rotation, 'profiles'> & { profiles: ProfileDraft[] }

// Keep only deleted rows, outside the serializable draft and its conflict checks.
export type RemovedProfile = Pick<RotationDraft, 'strategy' | 'fallback'> & { profile: ProfileDraft; index: number }

/** A save receipt covers only the rows removed before submission. */
export function pendingRemovals(current: RemovedProfile[], submitted: RemovedProfile[]) {
  if (!submitted.length || !current.length) return current
  const accepted = new Set(submitted)
  return current.filter(row => !accepted.has(row))
}

export function rotationDraft(rotation: Rotation | undefined): RotationDraft | undefined {
  return rotation && { ...rotation, profiles: rotation.profiles.map(profile => ({
    ...profile, command: profile.command ?? '', args: profile.args?.map(quote).join('\n'),
    env: profile.env ? JSON.stringify(profile.env, null, 2) : ''
  })) }
}

export function parseEnv(text: string): Record<string, string> {
  let env: unknown
  try { env = JSON.parse(text) } catch { throw new Error('Environment must be a JSON object of string values.') }
  if (!env || typeof env !== 'object' || Array.isArray(env) || Object.values(env).some(value => typeof value !== 'string')) {
    throw new Error('Environment must be a JSON object of string values.')
  }
  return env as Record<string, string>
}

export class ProfileFieldError extends Error {
  constructor(readonly id: string, readonly field: 'label' | 'args' | 'env', index: number, message: string) {
    super(`Launch profile ${index + 1} · ${message}`)
  }
}

export function decodeProfiles(rotation: RotationDraft | undefined, source: 'configured' | 'registered') {
  if (!rotation) return {}
  const profiles: Profile[] = rotation.profiles.map(({ id, label, command, args, env, disabled }, index) => {
    if (!label.trim()) throw new ProfileFieldError(id, 'label', index, 'Enter a profile name.')
    const profile: Profile = { id, label }
    if (disabled) profile.disabled = true
    if (command.trim()) profile.command = command
    if (args !== undefined) {
      try { profile.args = parseExecutorArgs(args) }
      catch { throw new ProfileFieldError(id, 'args', index, 'Complete the argument quoting.') }
    }
    if (env.trim()) {
      try { profile.env = parseEnv(env) }
      catch { throw new ProfileFieldError(id, 'env', index, 'Enter a JSON object with string values.') }
    }
    return profile
  })
  return { rotation: parseAgentExecutorRotation({ ...rotation, profiles }, source) }
}
