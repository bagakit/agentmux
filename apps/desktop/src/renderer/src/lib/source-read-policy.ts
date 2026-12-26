/** One original observation, never a deadline for a Session or business action. */
export const sourceOpeningMs = 15_000
export const initialSourceRetryMs = 1_000
export const maximumSourceRetryMs = 60_000

const transient = new Set(['CONTROL_UNAVAILABLE', 'CONTROL_TIMEOUT', 'CONTROL_CONNECTION_FAILED',
  'SPACE_OBSERVATION_UNAVAILABLE', 'SPACE_OBSERVATION_GAP', 'SPACE_SESSION_SOURCE_UNAVAILABLE',
  'MESH_LINK_UNAVAILABLE', 'MESH_ENDPOINT_UNAVAILABLE', 'RUNTIME_UNAVAILABLE', 'RUNTIME_OWNER_CHANGED'])

export function sourceReadCode(error: unknown) {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,95}$/.test(code) ? code : 'UNKNOWN'
}

export function transientSourceRead(code: string) { return transient.has(code) }
