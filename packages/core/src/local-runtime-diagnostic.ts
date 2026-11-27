import { addAbortListener } from 'node:events'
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
export async function observeLocalDiagnostic<T>(read: () => Promise<T>, signal?: AbortSignal) {
  try {
    signal?.throwIfAborted()
    if (!signal) return { state: 'read' as const, value: await read() }
    let listener: ReturnType<typeof addAbortListener> | undefined
    const cancelled = new Promise<never>((_resolve, reject) => {
      listener = addAbortListener(signal, () => reject(signal.reason))
    })
    try { return { state: 'read' as const, value: await Promise.race([read(), cancelled]) } }
    finally { listener?.[Symbol.dispose]() }
  } catch (error) { return localDiagnosticFailure(error) }
}
export async function inspectLocalFileMetadata(path: string, signal?: AbortSignal) {
  const result = await observeLocalDiagnostic(() => lstat(path), signal)
  if (result.state === 'unavailable') return result.codes.includes('ENOENT') ? { state: 'missing' as const } : result
  const stat = result.value
  const kind = stat.isFile() ? 'file' : stat.isSymbolicLink() ? 'symlink' : stat.isSocket() ? 'socket' : stat.isDirectory() ? 'directory' : 'other'
  return { state: 'present' as const, kind, ...(stat.isFile() ? { sizeBytes: stat.size } : {}),
    mode: (stat.mode & 0o777).toString(8), ownedByCurrentUser: stat.uid === process.getuid?.() }
}
async function generationCount(profile: string, signal?: AbortSignal) {
  try {
    let count = 0
    for await (const item of await opendir(join(profile, 'recovery', 'generations'))) {
      signal?.throwIfAborted()
      if (item.isFile() && /^[A-Za-z0-9_-]{1,100}\.json$/u.test(item.name)) count++
      if (count >= 100) return { count, atLeast: true }
    }
    return { count, atLeast: false }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { count: 0, atLeast: false }
    throw error
  }
}
export async function inspectLocalRuntimeFiles(scope: SemanticRuntimeLocation, environment?: Record<string, string | undefined>, signal?: AbortSignal) {
  const names = [...semanticRuntimeIdentityMembers, 'agent-creation-identity.json',
    'agent-creation-identity.json.original', 'mesh-network-peer.json', 'mesh-network-identity.json', 'mesh-network.json', 'node-publication.json']
  const paths = [...names.map(name => join(scope.stateDirectory, name)), scope.storePath]
  const [files, recoveryGenerations, identity] = await Promise.all([
    Promise.all(paths.map(async path => [basename(path), await inspectLocalFileMetadata(path, signal)] as const)),
    observeLocalDiagnostic(() => generationCount(scope.stateDirectory, signal), signal),
    observeLocalDiagnostic(() => inspectSemanticRuntimeIdentity(scope, environment ? { environment } : {}), signal)
  ])
  const priorNamespaceEvidence = identity.state === 'read' && identity.value === null
    ? await observeLocalDiagnostic(() => priorSemanticNamespace(scope.stateDirectory, scope.storePath), signal) : null
  return { files: Object.fromEntries(files), recoveryGenerations, durableRuntimeId: identity, priorNamespaceEvidence }
}
