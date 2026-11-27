import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { AgentMuxError } from './errors.js'
import { inspectImmutableIdentity } from './immutable-identity-file.js'
import { defaultAgentMuxHookPort, defaultCtxmuxSocketPath, defaultCtxmuxStateDirectory } from './runtime-paths.js'

export const semanticRuntimeIdentityName = 'semantic-runtime.json'
// The record contains an ID, an authority digest and at most two short signing keys.
export const semanticRuntimeIdentityMaxBytes = 16 * 1024
export type SemanticRuntimeLocation = { stateDirectory: string; storePath: string }
type CreationIdentity = { runtimeId: string; publicKey: string; privateKey: string }
type SemanticRuntimeIdentity = {
  schema: 'agentmux.semantic-runtime.v1'; runtimeId: string; authority: string; creationIdentity?: CreationIdentity
}

export function semanticRuntimeAuthority(stateDirectory: string, storePath: string | null, environment?: Readonly<Record<string, string | undefined>>): string {
  return createHash('sha256').update(JSON.stringify({ stateDirectory, storePath,
    ctxmuxSocket: defaultCtxmuxSocketPath(environment), ctxmuxState: defaultCtxmuxStateDirectory(environment), hookPort: defaultAgentMuxHookPort(environment) })).digest('hex')
}

export function parseSemanticRuntimeIdentity(bytes: string, authority: string): SemanticRuntimeIdentity {
  let value: Partial<SemanticRuntimeIdentity> | null
  try { value = JSON.parse(bytes) } catch { throw new AgentMuxError('The original semantic identity is unreadable.', 'RUNTIME_AUTHORITY_MISMATCH', 'identity-json') }
  if (value?.schema !== 'agentmux.semantic-runtime.v1' || typeof value.runtimeId !== 'string' || !value.runtimeId || value.authority !== authority)
    throw new AgentMuxError('Durable semantic Runtime authority does not match this Store/Hook/ctxmux binding. Existing Runs were preserved.', 'RUNTIME_AUTHORITY_MISMATCH',
      value?.schema === 'agentmux.semantic-runtime.v1' && typeof value.runtimeId === 'string' && value.runtimeId ? 'identity-binding' : 'identity-record')
  const seed = value.creationIdentity
  if (seed !== undefined && (!seed || seed.runtimeId !== value.runtimeId || typeof seed.publicKey !== 'string' || typeof seed.privateKey !== 'string' ||
    !/^[A-Za-z0-9_-]{1,512}$/u.test(seed.publicKey) || !/^[A-Za-z0-9_-]{1,512}$/u.test(seed.privateKey)))
    throw new AgentMuxError('The original namespace signing preparation is unreadable.', 'RUNTIME_AUTHORITY_MISMATCH', 'identity-signing-record')
  return { schema: value.schema, runtimeId: value.runtimeId, authority,
    ...(seed ? { creationIdentity: { runtimeId: seed.runtimeId, publicKey: seed.publicKey, privateKey: seed.privateKey } } : {}) }
}

export async function readLegacyRuntimeIdentity(location: SemanticRuntimeLocation,
  options: { environment?: Readonly<Record<string, string | undefined>> } = {}) {
  const authority = semanticRuntimeAuthority(location.stateDirectory, location.storePath, options.environment)
  return await inspectImmutableIdentity(join(location.stateDirectory, semanticRuntimeIdentityName),
    bytes => parseSemanticRuntimeIdentity(bytes, authority), { maxBytes: semanticRuntimeIdentityMaxBytes })
}
