import { lstat, open, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { agentSignerFingerprint, mintAgentSigner, parseOriginalCreationIdentity, type AgentMuxCreationAuthority } from './agent-creation-authority.js'
import type { SessionRuntimeAddress, SessionSignerReplacement } from './runtime-address.js'
import type { AgentMuxFileAgentSessionStore } from './agent-session-store.js'
import { durableWriteFile } from './durable-write.js'
import { AgentMuxError } from './errors.js'
import { AuthorityHistoryStore } from './agent-authority-history-store.js'
import { readProtectedIdentityFile } from './immutable-identity-file.js'
import { readLegacyRuntimeIdentity, type SemanticRuntimeLocation } from './legacy-runtime-address.js'
import { readRetainedSigningGeneration, retainedSignerFiles } from './runtime-address-initialization.js'
import type { AgentMuxStorageRecovery } from './storage-recovery.js'

export type SigningReplacementRequest = { operationId: string; runtimeId: string; expectedFingerprint: string | null }
export type SigningRecoveryView = {
  runtimeId: string
  state: 'available' | 'missing' | 'recoverable' | 'unconfirmed' | 'replacing'
  fingerprint: string | null
  recoveryGenerationIds: string[]
  operation: { operationId: string; state: 'pending' | 'complete'; previousFingerprint: string | null; fingerprint: string | null } | null
}
export type SigningRecoveryPort = Pick<AgentMuxSigningRecovery, 'inspect' | 'replace'>

type Signer = ReturnType<typeof parseOriginalCreationIdentity>
type StagedSigner = { operationId: string; previousKey: string | null; signer: Signer }
const fingerprint = (key: string | null) => key === null ? null : agentSignerFingerprint(key)
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'
const identityIssue = () => new AgentMuxError('The original signing recovery evidence is unconfirmed. Its files were retained.', 'SIGNING_RECOVERY_UNCONFIRMED')

async function syncPaths(...paths: string[]) {
  for (const path of paths) {
    const handle = await open(path, 'r')
    try { await handle.sync() } finally { await handle.close() }
  }
}

/** One protected candidate crosses the SQLite binding and immutable signer custody. */
export class AgentMuxSigningRecovery {
  private readonly stagePath: string
  private readonly signerPath: string
  constructor(private readonly location: SemanticRuntimeLocation, private readonly store: AgentMuxFileAgentSessionStore,
    private readonly address: () => SessionRuntimeAddress, private readonly adopt: (address: SessionRuntimeAddress) => void,
    private readonly recovery: () => AgentMuxStorageRecovery, private readonly authority: () => AgentMuxCreationAuthority) {
    this.signerPath = join(location.stateDirectory, 'agent-creation-identity.json')
    this.stagePath = this.signerPath + '.replacement'
  }

  private async readStage(): Promise<StagedSigner | null> {
    const bytes = await readProtectedIdentityFile(this.stagePath, 16_384)
    if (bytes === null) return null
    const value = JSON.parse(bytes) as StagedSigner
    if (!value || typeof value.operationId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/u.test(value.operationId) ||
      (value.previousKey !== null && typeof value.previousKey !== 'string')) throw identityIssue()
    const signer = parseOriginalCreationIdentity(JSON.stringify(value.signer))
    if (signer.runtimeId !== this.address().runtimeId) throw identityIssue()
    return { operationId: value.operationId, previousKey: value.previousKey, signer }
  }

  /** Core signing can consume the candidate only after the same public key is bound. */
  async boundSigner(): Promise<Signer | null> {
    const expected = this.address().signerPublicKey
    if (expected === null) return null
    const candidate = await this.readStage()
    return candidate?.signer.publicKey === expected ? candidate.signer : null
  }

  private async originalPresent(): Promise<boolean> {
    const entries = await Promise.all([this.signerPath, this.signerPath + '.original'].map(path =>
      lstat(path).then(() => true, error => { if (missing(error)) return false; throw error })))
    return entries.some(Boolean)
  }

  private async retainedSources(address: SessionRuntimeAddress) {
    const matches = (signer: { runtimeId: string; publicKey: string } | undefined) =>
      signer?.runtimeId === address.runtimeId && (!address.signerPublicKey || signer.publicKey === address.signerPublicKey)
    const legacy = await readLegacyRuntimeIdentity(this.location)
    const legacyMatches = matches(legacy?.creationIdentity)
    const inventory = await this.recovery().inventory()
    if (!inventory.complete) throw identityIssue()
    const generations = []
    for (const generation of inventory.generations) {
      if (generation.namespace !== address.runtimeId) continue
      const coversSigner = generation.coverage?.some(member => member.sourceId === 'core.semantic' && retainedSignerFiles.includes(member.memberId))
      if (coversSigner && await readRetainedSigningGeneration(this.recovery(), generation.generationId, this.location,
        address.runtimeId, address.signerPublicKey)) generations.push(generation.generationId)
    }
    return { recoverable: legacyMatches || generations.length > 0, generations }
  }

  inspect(operationId?: string): Promise<SigningRecoveryView> {
    return this.recovery().withSigningRecovery(() => this.readView(operationId))
  }

  private async readView(operationId?: string): Promise<SigningRecoveryView> {
    const address = this.address()
    const view: SigningRecoveryView = { runtimeId: address.runtimeId, state: 'unconfirmed', fingerprint: fingerprint(address.signerPublicKey),
      recoveryGenerationIds: [], operation: null }
    try {
      const stage = await this.readStage()
      const operation = operationId ?? stage?.operationId
      const receipt = operation ? await this.store.signerReplacement(operation) : null
      const identity = await this.authority().identity(true).catch(() => null)
      if (receipt) {
        const pending = receipt.publicKey === address.signerPublicKey &&
          (identity?.publicKey !== receipt.publicKey || stage?.operationId === receipt.operationId)
        view.operation = { operationId: receipt.operationId, state: pending ? 'pending' : 'complete',
          previousFingerprint: fingerprint(receipt.previousKey), fingerprint: pending ? null : fingerprint(receipt.publicKey) }
      } else if (stage && (!operationId || stage.operationId === operationId)) {
        view.operation = { operationId: stage.operationId, state: 'pending', previousFingerprint: fingerprint(stage.previousKey), fingerprint: null }
      }
      if (stage) return { ...view, state: 'replacing' }
      if (identity) return { ...view, state: 'available', fingerprint: identity.fingerprint }
      if (await this.originalPresent()) return view
      const sources = await this.retainedSources(address)
      return { ...view, state: sources.recoverable ? 'recoverable' : 'missing', recoveryGenerationIds: sources.generations }
    } catch {
      return view
    }
  }

  replace(input: SigningReplacementRequest): Promise<SigningRecoveryView> {
    return this.recovery().withSigningRecovery(async () => {
      const address = this.address()
      if (input.runtimeId !== address.runtimeId) throw identityIssue()
      let stage = await this.readStage()
      const retained = await this.store.signerReplacement(input.operationId)
      if (retained) {
        if (retained.runtimeId !== input.runtimeId || fingerprint(retained.previousKey) !== input.expectedFingerprint)
          throw new AgentMuxError('This signing recovery operation has a different original request.', 'STALE_SIGNING_RECOVERY')
        if (!stage || stage.operationId !== input.operationId) return this.readView(input.operationId)
      }
      if (!stage) {
        if (fingerprint(address.signerPublicKey) !== input.expectedFingerprint || await this.originalPresent() ||
          (await this.retainedSources(address)).recoverable) throw new AgentMuxError('The original signer, binding or recovery sources changed. Check this Runtime again.', 'STALE_SIGNING_RECOVERY')
        stage = { operationId: input.operationId, previousKey: address.signerPublicKey, signer: mintAgentSigner(address.runtimeId) }
        await durableWriteFile(this.stagePath, JSON.stringify(stage) + '\n', { mode: 0o600, requireDirectorySync: true })
      }
      if (stage.operationId !== input.operationId || fingerprint(stage.previousKey) !== input.expectedFingerprint ||
        (!retained && (address.signerPublicKey !== stage.previousKey || await this.originalPresent())))
        throw new AgentMuxError('Continue the original signing recovery operation after checking its receipt.', 'STALE_SIGNING_RECOVERY')
      const change: SessionSignerReplacement = { operationId: stage.operationId, runtimeId: address.runtimeId,
        previousKey: stage.previousKey, publicKey: stage.signer.publicKey }
      await syncPaths(this.stagePath, this.location.stateDirectory)
      await this.store.commitSignerReplacement(change)
      this.adopt({ runtimeId: address.runtimeId, signerPublicKey: change.publicKey })
      const identity = await this.authority().identity()
      if (identity.publicKey !== change.publicKey) throw identityIssue()
      await syncPaths(this.signerPath, this.signerPath + '.original', dirname(this.signerPath))
      await unlink(this.stagePath)
      await new AuthorityHistoryStore(this.location.stateDirectory, address.runtimeId).record({
        purpose: 'signer', sourceRuntimeId: null, kind: change.previousKey ? 'updated' : 'observed',
        previousFingerprint: fingerprint(change.previousKey), fingerprint: identity.fingerprint, registeredAt: null
      })
      return this.readView(input.operationId)
    })
  }
}
