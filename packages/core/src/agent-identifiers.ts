import { AgentMuxError } from './errors.js'

export function isSafeId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)
}

/** Original Session/prompt operation identifiers, shared by admission and execution. */
export function safeId(value: string, name: string): string {
  if (!isSafeId(value)) throw new AgentMuxError(`${name} must contain only letters, numbers, underscore, or dash.`, 'INVALID_SESSION_ID')
  return value
}
