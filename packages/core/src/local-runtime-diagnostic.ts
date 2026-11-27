import { lstat, opendir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { inspectSemanticRuntimeIdentity, priorSemanticNamespace, semanticRuntimeIdentityMembers, type SemanticRuntimeLocation } from './semantic-runtime-identity.js'

/** Copyable support data. Project individual fields; errors may contain paths, URLs or native payloads. */
export function localDiagnosticFailure(error: unknown) {
  const codes: string[] = []
  let identityStage: string | undefined
  let cause = error
  for (let depth = 0; cause && typeof cause === 'object' && depth < 4; depth++) {
    const failure = cause as { code?: unknown; name?: string; cause?: unknown; detail?: unknown }
    const code = failure.name === 'TimeoutError' ? 'ETIMEDOUT' : failure.name === 'AbortError' ? 'ABORTED' : failure.code
    if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/u.test(code) && !codes.includes(code)) codes.push(code)
    if (code === 'RUNTIME_AUTHORITY_MISMATCH' && typeof failure.detail === 'string' &&
      ['identity-json', 'identity-record', 'identity-binding', 'identity-signing-record'].includes(failure.detail)) identityStage = failure.detail
    cause = failure.cause
  }
  return { state: 'unavailable' as const, codes: codes.length ? codes : ['UNCLASSIFIED_READ_FAILURE'], ...(identityStage ? { identityStage } : {}) }
}
export async function observeLocalDiagnostic<T>(read: () => Promise<T>) {
  try { return { state: 'read' as const, value: await read() } }
  catch (error) { return localDiagnosticFailure(error) }
}
export async function inspectLocalFileMetadata(path: string) {
  try {
    const stat = await lstat(path)
    const kind = stat.isFile() ? 'file' : stat.isSymbolicLink() ? 'symlink' : stat.isSocket() ? 'socket' : stat.isDirectory() ? 'directory' : 'other'
    return { state: 'present' as const, kind, ...(stat.isFile() ? { sizeBytes: stat.size } : {}), mode: (stat.mode & 0o777).toString(8), ownedByCurrentUser: stat.uid === process.getuid?.() }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'missing' as const }
    return localDiagnosticFailure(error)
  }
}
async function generationCount(profile: string) {
  try {
    let count = 0
    for await (const item of await opendir(join(profile, 'recovery', 'generations'))) {
      if (item.isFile() && /^[A-Za-z0-9_-]{1,100}\.json$/u.test(item.name)) count++
      if (count >= 100) return { count, atLeast: true }
    }
    return { count, atLeast: false }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { count: 0, atLeast: false }
    throw error
  }
}
export async function inspectLocalRuntimeFiles(scope: SemanticRuntimeLocation, environment?: Record<string, string | undefined>) {
  const names = [...semanticRuntimeIdentityMembers, 'agent-creation-identity.json',
    'agent-creation-identity.json.original', 'mesh-network-peer.json', 'mesh-network-identity.json', 'mesh-network.json']
  const paths = [...names.map(name => join(scope.stateDirectory, name)), scope.storePath]
  const [files, recoveryGenerations, identity] = await Promise.all([
    Promise.all(paths.map(async path => [basename(path), await inspectLocalFileMetadata(path)] as const)),
    observeLocalDiagnostic(() => generationCount(scope.stateDirectory)),
    observeLocalDiagnostic(() => inspectSemanticRuntimeIdentity(scope, environment ? { environment } : {}))
  ])
  const priorNamespaceEvidence = identity.state === 'read' && identity.value === null
    ? await observeLocalDiagnostic(() => priorSemanticNamespace(scope.stateDirectory, scope.storePath)) : null
  return { files: Object.fromEntries(files), recoveryGenerations, durableRuntimeId: identity, priorNamespaceEvidence }
}
