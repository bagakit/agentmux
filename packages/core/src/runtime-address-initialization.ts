import { readSessionWitness, verifySessionDatabase } from './session-continuity.js'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { AgentMuxCreationAuthority, inspectCreationSigner, parseOriginalCreationIdentity } from './agent-creation-authority.js'
import { AgentMuxError } from './errors.js'
import { whileBusy } from './session-lock.js'
import { inspectSessionRuntimeBinding } from './agent-session-database.js'
import type { SessionRuntimeAddress } from './runtime-address.js'
import { parseSemanticRuntimeIdentity, readLegacyRuntimeIdentity, semanticRuntimeAuthority, type SemanticRuntimeLocation } from './legacy-runtime-address.js'
import { NodePublishingOwner } from './node-publishing-owner.js'
import { retainedSessionRecovery, retainedSessionRuntimeAddress } from './storage-recovery-sources.js'
import { AgentMuxStorageRecovery, recoveryDigest } from './storage-recovery.js'
import { readProtectedIdentityFile } from './immutable-identity-file.js'

type RetainedAddress = NonNullable<Awaited<ReturnType<typeof retainedSessionRuntimeAddress>>>

export const retainedSignerFiles = ['agent-creation-identity.json', 'agent-creation-identity.json.original',
  'semantic-runtime.json', 'semantic-runtime.json.original']
const signerSelectors = new Set(retainedSignerFiles.map(name => JSON.stringify(['core.semantic', name])))

export async function readRetainedSigningGeneration(recovery: AgentMuxStorageRecovery, generation: string,
  location: SemanticRuntimeLocation, runtimeId: string, expectedKey: string | null) {
  const { manifest } = await recovery.readManifest(generation, true, signerSelectors)
  if (manifest.namespace !== runtimeId) return null
  const members = manifest.sources.find(source => source.id === 'core.semantic')?.members ?? []
  for (const name of retainedSignerFiles) {
    const member = members.find(member => member.id === name && member.target === join(location.stateDirectory, name))
    if (!member) continue
    const bytes = await readProtectedIdentityFile(recovery.blobPath(member.sha256), 16_384)
    if (!bytes || recoveryDigest(bytes) !== member.sha256) continue
    const seed = name.startsWith('agent-creation-identity.json')
      ? parseOriginalCreationIdentity(bytes)
      : parseSemanticRuntimeIdentity(bytes, semanticRuntimeAuthority(location.stateDirectory, location.storePath)).creationIdentity
    if (seed?.runtimeId === runtimeId && (expectedKey === null || seed.publicKey === expectedKey)) return seed
  }
  return null
}

async function backupSigner(location: SemanticRuntimeLocation, address: RetainedAddress, expectedKey: string | null = null) {
  const recovery = new AgentMuxStorageRecovery(join(location.stateDirectory, 'recovery'), address.runtimeId, [])
  try {
    for (const generation of address.generationIds) {
      try {
        const seed = await readRetainedSigningGeneration(recovery, generation, location, address.runtimeId, expectedKey)
        if (seed) return seed
      } catch { /* This generation supplied no verifiable signer. */ }
    }
    return null
  } finally { await recovery.dispose() }
}

/** Both replacement preflight and startup must confirm a missing Store before accepting a prepared identity. */
export async function prepareRuntimeAddress(location: SemanticRuntimeLocation, environment?: Readonly<Record<string, string | undefined>>) {
  const { stateDirectory, storePath } = location
  // An alias may survive database loss, or an interrupted very first publication.
  try { await stat(storePath); return }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  verifySessionDatabase(storePath, await readSessionWitness(storePath), null)
  if (await retainedSessionRecovery(stateDirectory, storePath)) throw new AgentMuxError('The original Session database is missing and its retained recovery source is available. Use the original storage recovery owner; no empty database was initialized.', 'AGENT_SESSION_STORE_UNAVAILABLE')
  if (storePath !== join(stateDirectory, 'agent-sessions.json')) return
  // The default profile's signer can rule out first use. Only a matching legacy
  // binding can precede publication of this Store and authorize its address.
  const [retained, savedSigner] = await Promise.all([
    readLegacyRuntimeIdentity(location, environment ? { environment } : {}),
    inspectCreationSigner(stateDirectory)
  ])
  if (savedSigner && (retained?.runtimeId !== savedSigner.runtimeId ||
    retained.creationIdentity !== undefined && retained.creationIdentity.publicKey !== savedSigner.publicKey))
    throw new AgentMuxError('The original Session database is missing from this profile. Restore the original file and retry. No empty database was initialized.', 'AGENT_SESSION_STORE_UNAVAILABLE')
  return { retained, savedSigner, fromBackup: null, signerExists: Boolean(savedSigner) }
}

async function retainedAddress(location: SemanticRuntimeLocation, originalIncarnation: string | null,
  environment?: Readonly<Record<string, string | undefined>>) {
  const [legacy, signer] = await Promise.allSettled([
    readLegacyRuntimeIdentity(location, environment ? { environment } : {}),
    inspectCreationSigner(location.stateDirectory)
  ])
  const retained = legacy.status === 'fulfilled' ? legacy.value : null
  const signerRecord = signer.status === 'fulfilled' ? signer.value : null
  // A signer alone proves possession of a key, not which Session Store it
  // belongs to. Only use it for the established default profile, corroborated
  // by that profile's original Node publication and an already present Store.
  // A rejected legacy binding must never be replaced by weaker evidence.
  const fromBackup = !retained && originalIncarnation ? await retainedSessionRuntimeAddress(
    location.stateDirectory, location.storePath, originalIncarnation).catch(() => null) : null
  const matchedOriginal = Boolean(retained || fromBackup) || legacy.status === 'fulfilled' && originalIncarnation !== null &&
    location.storePath === join(location.stateDirectory, 'agent-sessions.json') && signerRecord !== null &&
    await new NodePublishingOwner({ ...location, runtimeId: signerRecord.runtimeId, ownerInstanceId: 'observation' })
      .hasSavedPublication().catch(() => false)
  return { retained, fromBackup, savedSigner: matchedOriginal ? signerRecord : null, signerExists: Boolean(signerRecord) }
}

export async function retainedRuntimeAddress(location: SemanticRuntimeLocation, environment?: Readonly<Record<string, string | undefined>>): Promise<string | null> {
  const database = await inspectSessionRuntimeBinding(location.storePath).catch(() => null)
  const { retained, fromBackup, savedSigner } = await retainedAddress(location, database?.incarnation ?? null, environment)
  return retained?.runtimeId ?? fromBackup?.runtimeId ?? savedSigner?.runtimeId ?? null
}

/** Read-only installation preflight across the one-time data cutover. */
export async function inspectInstalledRuntimeAddress(location: SemanticRuntimeLocation, environment?: Readonly<Record<string, string | undefined>>): Promise<string | null> {
  return (await inspectInstalledRuntimeBinding(location, environment)).runtimeId
}

// Resolve both the original address and signer binding from one read. A writer can briefly
// refuse admission during commit. Do not retry authorization, grant changes or service operations.
export async function inspectInstalledRuntimeBinding(location: SemanticRuntimeLocation,
  environment?: Readonly<Record<string, string | undefined>>) {
  const database = await whileBusy(() => inspectSessionRuntimeBinding(location.storePath))
  const binding = database?.address ?? null
  if (binding) return { binding, runtimeId: binding.runtimeId }
  const prepared = !database && await prepareRuntimeAddress(location, environment)
  if (prepared) return { binding, runtimeId: prepared.retained?.runtimeId ?? null }
  const { retained, fromBackup, savedSigner } = await retainedAddress(location, database?.incarnation ?? null, environment)
  return { binding, runtimeId: retained?.runtimeId ?? fromBackup?.runtimeId ?? savedSigner?.runtimeId ?? null }
}

/** Transfer an existing address once, in the transaction establishing the Session database's address. */
export async function initializeRuntimeAddress(location: SemanticRuntimeLocation, freshId: string, originalIncarnation: string | null,
  prepared?: Awaited<ReturnType<typeof prepareRuntimeAddress>>): Promise<SessionRuntimeAddress> {
  const { retained, fromBackup, savedSigner, signerExists } = prepared && originalIncarnation === null ? prepared : await retainedAddress(location, originalIncarnation)
  const runtimeId = retained?.runtimeId ?? fromBackup?.runtimeId ?? savedSigner?.runtimeId ?? freshId
  const seed = retained?.creationIdentity ?? (!savedSigner && fromBackup ? await backupSigner(location, fromBackup) : null)
  let signerPublicKey = seed?.publicKey ?? (savedSigner?.runtimeId === runtimeId ? savedSigner.publicKey : null)
  // The existing signer owns its own custody. Materialize a retained key before
  // committing the address, so an interrupted first upgrade can repeat safely.
  if ((runtimeId === freshId && !signerExists) || seed) {
    try {
      const signer = await new AgentMuxCreationAuthority({
        stateDirectory: location.stateDirectory, runtimeId,
        requireOriginalIdentity: runtimeId !== freshId,
        ...(signerPublicKey ? { expectedPublicKey: signerPublicKey } : {}),
        ...(seed ? { recoveryIdentity: async () => seed } : {})
      }).identity()
      signerPublicKey = signer.publicKey
    } catch {
      process.emitWarning('The Runtime address is available, but its signing identity could not be confirmed.', {
        code: 'AGENT_CREATION_AUTHORITY_INVALID'
      })
    }
  }
  return { runtimeId, signerPublicKey }
}

/** A signer recovery may consume a retained original key after an interrupted transfer. */
export function recoverRetainedSigner(location: SemanticRuntimeLocation, address: SessionRuntimeAddress) {
  return async () => {
    const seed = (await readLegacyRuntimeIdentity(location).catch(() => null))?.creationIdentity
    if (seed?.runtimeId === address.runtimeId && seed.publicKey === address.signerPublicKey) return seed
    const database = await inspectSessionRuntimeBinding(location.storePath)
    const backup = database && await retainedSessionRuntimeAddress(location.stateDirectory, location.storePath, database.incarnation)
    return backup?.runtimeId === address.runtimeId && address.signerPublicKey !== null
      ? await backupSigner(location, backup, address.signerPublicKey) : null
  }
}
