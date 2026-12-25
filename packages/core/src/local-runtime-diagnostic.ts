import { inspectSessionRuntimeAddress } from './agent-session-database.js'
import { inspectCreationSigner } from './agent-creation-authority.js'
import { inspectMeshPeerIdentity } from './mesh-network-identity.js'
import { addAbortListener } from 'node:events'
import { lstat, opendir } from 'node:fs/promises'
import { basename, join } from 'node:path'

/** Copyable support data. Project individual fields; errors may contain paths, URLs or native payloads. */
export function localDiagnosticFailure(error: unknown) {
  const codes: string[] = []
  let cause = error
  for (let depth = 0; cause && typeof cause === 'object' && depth < 4; depth++) {
    const failure = cause as { code?: unknown; name?: string; cause?: unknown; detail?: unknown }
    const code = failure.name === 'TimeoutError' ? 'ETIMEDOUT' : failure.name === 'AbortError' ? 'ABORTED' : failure.code
    if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/u.test(code) && !codes.includes(code)) codes.push(code)
    cause = failure.cause
  }
  return { state: 'unavailable' as const, codes: codes.length ? codes : ['UNCLASSIFIED_READ_FAILURE'] }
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
export async function inspectLocalRuntimeFiles(scope: { stateDirectory: string; storePath: string }, signal?: AbortSignal) {
  const names = ['agent-creation-identity.json',
    'agent-creation-identity.json.original', 'mesh-network-peer.json', 'mesh-network-identity.json', 'mesh-network.json', 'node-publication.json']
  const paths = [...names.map(name => join(scope.stateDirectory, name)), scope.storePath]
  const [files, recoveryGenerations, address, signer, peer] = await Promise.all([
    Promise.all(paths.map(async path => [basename(path), await inspectLocalFileMetadata(path, signal)] as const)),
    observeLocalDiagnostic(() => generationCount(scope.stateDirectory, signal), signal),
    observeLocalDiagnostic(() => inspectSessionRuntimeAddress(scope.storePath), signal),
    observeLocalDiagnostic(() => inspectCreationSigner(scope.stateDirectory), signal),
    observeLocalDiagnostic(() => inspectMeshPeerIdentity(scope.stateDirectory, signal), signal)
  ])
  // Project only the comparison. The inputs contain private signer material and binding keys.
  const binding = address.state === 'read' ? address.value : null
  const durableRuntimeId = address.state === 'read' ? { state: 'read' as const, value: binding?.runtimeId ?? null } : address
  const metadata = Object.fromEntries(files)
  const signingIdentity = signer.state === 'unavailable' ? signer : { state: 'read' as const, value:
    !signer.value ? address.state === 'unavailable' ? 'unknown' : binding?.signerPublicKey ? 'missing' : 'absent'
      : !binding ? 'unknown'
      : signer.value.runtimeId !== binding.runtimeId || binding.signerPublicKey && signer.value.publicKey !== binding.signerPublicKey ? 'mismatch'
      : metadata['agent-creation-identity.json']?.state === 'missing' ? 'recovery-copy-only'
      : binding.signerPublicKey ? 'confirmed' : 'unbound' }
  const meshIdentity = peer.state === 'unavailable' ? peer : { state: 'read' as const, value: peer.value && {
    peerId: peer.value.peerId, boundRuntimeId: peer.value.boundRuntimeId,
    binding: !binding ? 'unknown' : !peer.value.boundRuntimeId ? 'unbound'
      : peer.value.boundRuntimeId === binding.runtimeId ? 'confirmed' : 'mismatch' } }
  return { files: metadata, recoveryGenerations, durableRuntimeId, signingIdentity, meshIdentity }
}

type LocalIdentity = Pick<Awaited<ReturnType<typeof inspectLocalRuntimeFiles>>, 'meshIdentity' | 'durableRuntimeId'>

// Only validated peer IDs and durable semantic owners are comparable. A socket, profile name
// or two separate network memberships alone cannot establish two distinct Runtimes.
export function compareLocalRuntimePeers(left?: LocalIdentity, right?: LocalIdentity) {
  const identity = (profile?: LocalIdentity) => profile?.meshIdentity.state === 'read' && profile.meshIdentity.value &&
    profile.durableRuntimeId.state === 'read' && profile.durableRuntimeId.value
    ? { runtimeId: profile.durableRuntimeId.value, peerId: profile.meshIdentity.value.peerId } : null
  const a = identity(left), b = identity(right)
  if (!a || !b) return { state: 'unknown' as const }
  if (a.runtimeId === b.runtimeId) return { state: 'same-runtime' as const }
  if (a.peerId !== b.peerId) return { state: 'distinct' as const }
  return { state: 'conflict' as const, code: 'MESH_PEER_SHARED_BY_RUNTIMES', peerId: a.peerId,
    runtimeIds: [a.runtimeId, b.runtimeId] }
}
