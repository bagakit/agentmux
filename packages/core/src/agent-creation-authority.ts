import { goalTicketSigner } from '@agentmux/demand/goal-ticket-crypto'
import type { GoalTicketSigner } from '@agentmux/demand/types'
import { mintObjectId } from './object-id.js'
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto'
import { link, lstat, mkdir, open, readFile, readdir, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { AuthorityHistory, AuthorityHistoryInput } from './agent-authority-history.js'
import { AuthorityHistoryStore, type AuthorityObservation } from './agent-authority-history-store.js'
import { AgentMuxError } from './errors.js'
import { durableWriteFile } from './durable-write.js'
import { immutableIdentityFile, inspectImmutableIdentity } from './immutable-identity-file.js'
import { parseHostRouteEnvelope, parseHostRouteCall, parseHostRouteExecutionAuthorization, type HostRouteExecutionAuthorization, type HostRouteEnvelope, type HostRouteIdentity, type HostRouteStatement, type HostRouteCall } from './host-route.js'
import { assertExecutionChild, assertExecutionParent } from './host-route-execution.js'
import { parseGoalPlanPeerRequest, parseGoalPlanProof, type GoalPlanPeerRequest, type GoalPlanProof } from './goal-plan-proof.js'
import { parseMoteGroupThreadProof, type MoteGroupThreadProof, type MoteGroupThreadRequest } from './mote/group-thread-call.js'
import { parseMessageTrustInput, type AgentMuxMessageTrustInput, parseMessageProvenance, parseMessageReadAuthority, parseRecipientInboxReceipt, type AgentMuxMessageParticipant, type AgentMuxMessageProvenance, type AgentMuxMessageReadAuthority, type AgentMuxMessageTrust, type AgentMuxRecipientInboxReceipt } from './agent-message-federation.js'
import { parseAgentMuxCreationAdmission, parseAgentMuxCreationOrigin, parseAgentMuxCreationTrust, parseAgentMuxCreationTrustInput,
  type AgentMuxCreationAdmission, type AgentMuxCreationAuthorityIdentity, type AgentMuxCreationOrigin,
  type AgentMuxCreationSource, type AgentMuxCreationTarget, type AgentMuxCreationTrust, type AgentMuxCreationTrustInput, type AgentMuxCreationUserPrincipal } from './agent-creation-admission.js'

const hash = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex')
const failure = (message: string, code: string, cause?: unknown): never => {
  const error = new AgentMuxError(message, code)
  if (cause !== undefined) Object.defineProperty(error, 'cause', { value: cause })
  throw error
}
const absent = (error: unknown): boolean => (error as NodeJS.ErrnoException)?.code === 'ENOENT'

/** Canonical JSON intent hash; text bytes and array order are never normalized. */
export function agentCreationIntentDigest(value: unknown): string {
  const seen = new Set<object>()
  const canonical = (item: unknown): unknown => {
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return item
    if (typeof item === 'number' && Number.isFinite(item)) return item
    if (item && typeof item === 'object' && !seen.has(item) &&
      (Array.isArray(item) || Object.getPrototypeOf(item) === Object.prototype || Object.getPrototypeOf(item) === null)) {
      seen.add(item)
      try {
        if (Array.isArray(item)) {
          if (Array.from({ length: item.length }, (_, index) => Object.hasOwn(item, index)).includes(false)) {
            return failure('Agent creation intent cannot contain sparse arrays.', 'AGENT_CREATION_INTENT_INVALID')
          }
          return item.map(canonical)
        }
        return Object.fromEntries(Object.keys(item).sort().filter(key => (item as Record<string, unknown>)[key] !== undefined)
          .map(key => [key, canonical((item as Record<string, unknown>)[key])]))
      } finally { seen.delete(item) }
    }
    return failure('Agent creation intent must contain finite JSON values.', 'AGENT_CREATION_INTENT_INVALID')
  }
  return hash(JSON.stringify(canonical(value)))
}

function publicKey(value: unknown): { key: KeyObject; encoded: string; fingerprint: string } {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,512}$/u.test(value)) return failure('Invalid Agent creation public key.', 'AGENT_CREATION_AUTHORITY_INVALID')
  try {
    const bytes = Buffer.from(value, 'base64url')
    const key = createPublicKey({ key: bytes, format: 'der', type: 'spki' })
    const encoded = key.export({ format: 'der', type: 'spki' }).toString('base64url')
    if (key.asymmetricKeyType !== 'ed25519' || encoded !== value) throw new Error('Noncanonical key')
    return { key, encoded, fingerprint: hash(bytes) }
  } catch { return failure('Invalid Agent creation public key.', 'AGENT_CREATION_AUTHORITY_INVALID') }
}

export function agentSignerFingerprint(key: string): string { return publicKey(key).fingerprint }

export function mintAgentSigner(runtimeId: string): ReturnType<typeof parseOriginalCreationIdentity> {
  const pair = generateKeyPairSync('ed25519')
  return { schema: 'agentmux.agent-creation-authority.v1', runtimeId,
    publicKey: pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'),
    privateKey: pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url') }
}

/** Pure validation of the retained signer. Reading a witness grants no signing authority. */
export function parseOriginalCreationIdentity(bytes: string) {
  const p = JSON.parse(bytes) as Record<string, unknown>
  if (!p || typeof p !== 'object' || Object.keys(p).length !== 4 || p.schema !== 'agentmux.agent-creation-authority.v1' ||
    typeof p.runtimeId !== 'string' || !p.runtimeId || typeof p.privateKey !== 'string' || !/^[A-Za-z0-9_-]{1,512}$/u.test(p.privateKey))
    throw new AgentMuxError('The original Agent creation identity cannot be verified.', 'AGENT_CREATION_AUTHORITY_INVALID')
  const pub = publicKey(p.publicKey)
  const privateKey = createPrivateKey({ key: Buffer.from(p.privateKey, 'base64url'), format: 'der', type: 'pkcs8' })
  if (privateKey.asymmetricKeyType !== 'ed25519' || privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url') !== p.privateKey ||
    createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).toString('base64url') !== pub.encoded)
    throw new AgentMuxError('The original Agent creation key pair does not match.', 'AGENT_CREATION_AUTHORITY_INVALID')
  return { schema: 'agentmux.agent-creation-authority.v1' as const, runtimeId: p.runtimeId, publicKey: pub.encoded, privateKey: p.privateKey }
}

export async function inspectCreationSigner(stateDirectory: string) {
  return await inspectImmutableIdentity(join(stateDirectory, 'agent-creation-identity.json'),
    parseOriginalCreationIdentity, { maxBytes: 16_384 })
}

/** Target-host receipt only; it grants no Agent authorship or source-message trust. */
export function verifyAgentMessageInboxReceipt(value: AgentMuxRecipientInboxReceipt): AgentMuxRecipientInboxReceipt {
  const receipt = parseRecipientInboxReceipt(value), key = publicKey(receipt.publicKey)
  const { signature, ...payload } = receipt, bytes = Buffer.from(signature, 'base64url')
  if (key.fingerprint !== receipt.keyFingerprint || bytes.toString('base64url') !== signature ||
    !verify(null, Buffer.from(JSON.stringify(payload)), key.key, bytes)) failure('The exact recipient Core inbox receipt signature is invalid.', 'AGENT_MESSAGE_RECEIPT_INVALID')
  return receipt
}

/** Authenticates one request only. The receiving Core must confirm the source against its
 * own authorized connection and check the Agent's current role at the original Goal. */
export function verifyGoalPlanProof(value: unknown, request: GoalPlanPeerRequest, target: HostRouteIdentity,
  ownerInstanceId: string): GoalPlanProof {
  const proof = parseGoalPlanProof(value), key = publicKey(proof.source.publicKey)
  const { signature, ...payload } = proof, bytes = Buffer.from(signature, 'base64url')
  const original = parseGoalPlanPeerRequest(request)
  if (proof.method !== original.method || proof.requestDigest !== agentCreationIntentDigest(original) ||
      proof.ownerInstanceId !== ownerInstanceId || agentCreationIntentDigest(proof.target) !== agentCreationIntentDigest(target) ||
      (original.params.expectedOwner && original.params.expectedOwner.runtimeId !== target.runtimeId) ||
      key.fingerprint !== proof.source.fingerprint || bytes.toString('base64url') !== signature ||
      !verify(null, Buffer.from(agentCreationIntentDigest(payload)), key.key, bytes))
    failure('The Agent proof does not match this original Goal owner or operation.', 'GOAL_PLAN_PROOF_INVALID')
  return proof
}

/** The caller must also match the verified signer to its saved Group membership. */
export function verifyMoteGroupThreadProof(value: unknown, request: MoteGroupThreadRequest, target: HostRouteIdentity): MoteGroupThreadProof {
  const proof = parseMoteGroupThreadProof(value), key = publicKey(proof.source.publicKey)
  const { signature, ...payload } = proof, bytes = Buffer.from(signature, 'base64url')
  if (agentCreationIntentDigest(proof.target) !== agentCreationIntentDigest(target) || proof.method !== request.method ||
      proof.member.group.groupId !== request.params.groupId || proof.requestDigest !== agentCreationIntentDigest(request) ||
      request.method === 'space.mote.group.reply' && proof.inputReceipt !== undefined && proof.inputReceipt.key.submissionId !== request.params.inputOperationId ||
      key.fingerprint !== proof.source.fingerprint || bytes.toString('base64url') !== signature ||
      !verify(null, Buffer.from(agentCreationIntentDigest(payload)), key.key, bytes))
    failure('The signed Group Thread request names another actor, input or original Group owner.', 'MOTE_GROUP_THREAD_AUTHORITY_INVALID')
  return proof
}

/** Publish a complete immutable identity/pin without replacing a concurrent winner. */
async function publishFirst(path: string, value: unknown): Promise<boolean> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${mintObjectId()}.pending`
  try {
    await durableWriteFile(temporary, JSON.stringify(value) + '\n', { mode: 0o600, requireDirectorySync: true })
    let published = false
    try { await link(temporary, path); published = true }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    const directory = await open(dirname(path), 'r')
    try { await directory.sync() } finally { await directory.close() }
    return published
  } finally { await unlink(temporary).catch(error => { if (!absent(error)) throw error }) }
}

function hostRouteEndorsementPayload(envelope: HostRouteEnvelope, index: number) {
  return { schema: 'agentmux.host-route-endorsement.v1', purpose: 'host-route',
    statementDigest: agentCreationIntentDigest(envelope.statement),
    previousDigest: agentCreationIntentDigest({ statement: envelope.statement, signature: envelope.signature, endorsements: envelope.endorsements.slice(0, index) }),
    index, from: index === 0 ? envelope.statement.route.source : envelope.statement.route.hops[index - 1]!.target,
    target: envelope.statement.route.hops[index]!.target }
}
/** Verify the complete original statement and every narrowing hop before owner dispatch. */
export function verifyHostRouteSignatures(value: HostRouteEnvelope, receiver: HostRouteIdentity): HostRouteEnvelope {
  const envelope = parseHostRouteEnvelope(value), { statement } = envelope
  const nodes = [statement.route.source, ...statement.route.hops.map(hop => hop.target)]
  const keys = nodes.map(node => {
    const key = publicKey(node.publicKey)
    if (key.fingerprint !== node.fingerprint) failure('The adopted Runtime key fingerprint changed.', 'HOST_ROUTE_KEY_MISMATCH')
    return key
  })
  const signature = (payload: unknown, text: string, index: number) => {
    const bytes = Buffer.from(text, 'base64url')
    if (bytes.toString('base64url') !== text || !verify(null, Buffer.from(agentCreationIntentDigest(payload)), keys[index]!.key, bytes))
      failure('The exact original route signature is invalid.', 'HOST_ROUTE_SIGNATURE_INVALID')
  }
  const length = envelope.endorsements.length
  if (!length || length >= nodes.length || agentCreationIntentDigest(nodes[length]) !== agentCreationIntentDigest(receiver) ||
    (!statement.authorization && agentCreationIntentDigest(statement.actor.source) !== agentCreationIntentDigest(statement.route.source)))
    failure('This route statement names another original actor, target or request.', 'HOST_ROUTE_TARGET_MISMATCH')
  if (statement.authorization) verifyHostRouteExecutionAuthorization(statement.authorization)
  signature(statement, envelope.signature, 0)
  for (let index = 0; index < length; index++) {
    const item = envelope.endorsements[index]!, payload = hostRouteEndorsementPayload(envelope, index)
    if (item.index !== index || item.previousDigest !== payload.previousDigest)
      failure('The original route endorsement chain changed.', 'HOST_ROUTE_SIGNATURE_INVALID')
    signature(payload, item.signature, index)
  }
  return envelope
}

export function verifyHostRouteEnvelope(value: HostRouteEnvelope, call: HostRouteCall, receiver: HostRouteIdentity, stream: boolean): HostRouteEnvelope {
  const envelope = verifyHostRouteSignatures(value, receiver)
  const original = parseHostRouteCall(call, stream)
  const { statement } = envelope
  if (statement.method !== original.method || statement.paramsDigest !== agentCreationIntentDigest(original.params) ||
    statement.runtimeFence?.runtimeId !== original.runtimeFence?.runtimeId || statement.runtimeFence?.ownerInstanceId !== original.runtimeFence?.ownerInstanceId ||
    statement.workfaceAccess !== original.workfaceAccess)
    failure('This route statement names another original request.', 'HOST_ROUTE_TARGET_MISMATCH')
  assertExecutionChild(envelope.statement, call, stream)
  return envelope
}
export function verifyHostRouteExecutionAuthorization(value: HostRouteExecutionAuthorization): HostRouteExecutionAuthorization {
  const authorization = parseHostRouteExecutionAuthorization(value)
  const { signature, ...payload } = authorization, key = publicKey(authorization.coordinator.publicKey), bytes = Buffer.from(signature, 'base64url')
  if (key.fingerprint !== authorization.coordinator.fingerprint || bytes.toString('base64url') !== signature ||
    !verify(null, Buffer.from(agentCreationIntentDigest(payload)), key.key, bytes))
    failure('The original execution admission signature is invalid.', 'HOST_ROUTE_SIGNATURE_INVALID')
  if (authorization.parent) verifyHostRouteSignatures(authorization.parent, authorization.coordinator)
  assertExecutionParent(authorization)
  return authorization
}

/** One Runtime's lazy signing identity and explicit immutable source pins; no message queue lives here. */
export class AgentMuxCreationAuthority {
  /** An empty profile has no Runtime against which an existing pin could be validated. */
  static async assertNoUnboundSources(stateDirectory: string): Promise<void> {
    for (const directory of ['agent-creation-trusted-sources', 'agent-message-trusted-sources']) {
      const names = await readdir(join(stateDirectory, directory)).catch(error => { if (absent(error)) return []; throw error })
      if (names.some(name => name.endsWith('.json')))
        failure('Existing source approvals need their original Runtime.', 'UPGRADE_AUTHORITY_UNCONFIRMED')
    }
  }

  private readonly identityPath: string
  private readonly trustDirectory: string
  private readonly messageTrustDirectory: string
  private readonly pinWrites = new Map<string, Promise<unknown>>()
  private readonly history: AuthorityHistoryStore
  /** Original Runtime address, available independently of lazy signing material. */
  readonly runtimeId: string
  private readonly expectedPublicKey: () => string | undefined
  private readonly recoveryIdentity: (() => Promise<{ runtimeId: string; publicKey: string; privateKey: string } | null>) | undefined
  private readonly requireOriginalIdentity: boolean
  constructor(options: { stateDirectory: string; runtimeId: string;
    /** Original namespace bootstrap custody; never a public signer/import port. */
    recoveryIdentity?: () => Promise<{ runtimeId: string; publicKey: string; privateKey: string } | null>
    requireOriginalIdentity?: boolean; expectedPublicKey?: string | (() => string | undefined) }) {
    this.identityPath = join(options.stateDirectory, 'agent-creation-identity.json')
    this.trustDirectory = join(options.stateDirectory, 'agent-creation-trusted-sources')
    this.messageTrustDirectory = join(options.stateDirectory, 'agent-message-trusted-sources')
    this.runtimeId = options.runtimeId
    this.history = new AuthorityHistoryStore(options.stateDirectory, options.runtimeId)
    const expected = options.expectedPublicKey
    this.expectedPublicKey = typeof expected === 'function' ? expected : () => expected
    this.recoveryIdentity = options.recoveryIdentity
    this.requireOriginalIdentity = options.requireOriginalIdentity ?? false
    if (!options.runtimeId || options.runtimeId.length > 256 || options.runtimeId.trim() !== options.runtimeId || /[\u0000-\u001f\u007f]/u.test(options.runtimeId)) {
      failure('Agent creation authority needs its original Runtime identity.', 'AGENT_CREATION_AUTHORITY_INVALID')
    }
  }
  private async loadIdentity(observationOnly = false): Promise<{ identity: AgentMuxCreationAuthorityIdentity; privateKey: KeyObject }> {
    try {
      const parse = (bytes: string) => {
        const value = parseOriginalCreationIdentity(bytes)
        const expected = this.expectedPublicKey()
        if (value.runtimeId !== this.runtimeId || expected !== undefined && value.publicKey !== expected)
          throw new Error('Original namespace signing binding changed')
        return value
      }
      const value = observationOnly ? await inspectImmutableIdentity(this.identityPath, parse, { maxBytes: 16 * 1024 }) : await immutableIdentityFile(this.identityPath, {
        parse,
        recover: async () => {
          const expected = await this.recoveryIdentity?.()
          return expected ? parse(JSON.stringify({ schema: 'agentmux.agent-creation-authority.v1', ...expected })) : null
        },
        create: () => mintAgentSigner(this.runtimeId),
        encode: value => JSON.stringify(value) + '\n',
        priorIdentity: async () => {
          if (this.requireOriginalIdentity) return true
          // Durable adopted source pins cannot be reassigned to a newly minted
          // signer just because one private file disappeared.
          for (const directory of [this.trustDirectory, this.messageTrustDirectory]) {
            try { if ((await readdir(directory)).length) return true }
            catch (error) { if (!absent(error)) throw error }
          }
          return false
        },
        onRecoveryIssue: issue => process.emitWarning('The original signing identity remains usable, but its recovery copy is unavailable. Retry this owner recovery without replacing the key.', { code: issue.code })
      })
      if (!value) throw new AgentMuxError('No retained original signing identity was observed.', 'IDENTITY_SOURCE_MISSING')
      const pub = publicKey(value.publicKey)
      const privateKey = createPrivateKey({ key: Buffer.from(value.privateKey, 'base64url'), format: 'der', type: 'pkcs8' })
      return { identity: { runtimeId: this.runtimeId, publicKey: pub.encoded, fingerprint: pub.fingerprint }, privateKey }
    } catch (error) {
      if (observationOnly) return failure('The saved original route signing identity is unavailable for this observation.', 'HOST_ROUTE_IDENTITY_UNAVAILABLE', error)
      return failure('The original Agent creation identity cannot be verified. Its file was retained; restore that identity before creating a new attestation.', 'AGENT_CREATION_AUTHORITY_INVALID', error)
    }
  }
  async identity(observationOnly = false): Promise<AgentMuxCreationAuthorityIdentity> { return (await this.loadIdentity(observationOnly)).identity }
  async prepareGoalTicketSigner(owner: { runtimeId: string; namespace: string }): Promise<GoalTicketSigner> {
    const { identity, privateKey } = await this.loadIdentity()
    if (identity.runtimeId !== owner.runtimeId) return failure('The requested Goal namespace belongs to another Runtime.', 'GOAL_TICKET_OWNER_MISMATCH')
    return goalTicketSigner(owner, identity.publicKey, identity.fingerprint, privateKey)
  }
  /** Private composition locations; no source bytes or signing grants cross RPC. */
  recoveryPaths(): readonly string[] { return [this.identityPath, this.identityPath + '.original', this.trustDirectory, this.messageTrustDirectory] }
  async attestGoalPlanProof(input: Omit<GoalPlanProof, 'schema' | 'purpose' | 'source' | 'signature'>): Promise<GoalPlanProof> {
    const { identity, privateKey } = await this.loadIdentity()
    const proof = parseGoalPlanProof({ ...input, schema: 'agentmux.goal-plan-call.v1', purpose: 'goal-plan-call',
      source: identity, signature: 'A'.repeat(86) })
    const { signature: _unsigned, ...payload } = proof
    return { ...payload, signature: sign(null, Buffer.from(agentCreationIntentDigest(payload)), privateKey).toString('base64url') }
  }
  /** Sign only this exact request after the source Core has authenticated its Group Thread. */
  async attestMoteGroupThreadProof(input: Omit<MoteGroupThreadProof, 'schema' | 'purpose' | 'source' | 'signature'>): Promise<MoteGroupThreadProof> {
    const { identity, privateKey } = await this.loadIdentity()
    const proof = parseMoteGroupThreadProof({ ...input, schema: 'agentmux.mote-group-thread-call.v1', purpose: 'mote-group-thread-call',
      source: identity, signature: 'A'.repeat(86) })
    const { signature: _unsigned, ...payload } = proof
    return { ...payload, signature: sign(null, Buffer.from(agentCreationIntentDigest(payload)), privateKey).toString('base64url') }
  }
  /** One exact routed call purpose, independent from creation/message trust. */
  async attestHostRoute(statement: HostRouteStatement): Promise<HostRouteEnvelope> {
    const { identity, privateKey } = await this.loadIdentity()
    const envelope = parseHostRouteEnvelope({ statement, signature: 'unsigned', endorsements: [] })
    if (agentCreationIntentDigest(identity) !== agentCreationIntentDigest(envelope.statement.route.source) ||
      (!envelope.statement.authorization && agentCreationIntentDigest(identity) !== agentCreationIntentDigest(envelope.statement.actor.source)))
      return failure('A route source must be this actual ingress Core identity.', 'HOST_ROUTE_SOURCE_MISMATCH')
    if (envelope.statement.authorization) {
      const authorization = verifyHostRouteExecutionAuthorization(envelope.statement.authorization)
      if (agentCreationIntentDigest(authorization.coordinator) !== agentCreationIntentDigest(identity)) return failure('Only the original admission owner can sign this child.', 'HOST_ROUTE_SOURCE_MISMATCH')
    }
    envelope.signature = sign(null, Buffer.from(agentCreationIntentDigest(envelope.statement)), privateKey).toString('base64url')
    return envelope
  }
  /** Fixed-purpose assertion from the original admission, not a public signer. */
  async attestHostRouteExecution(value: Omit<HostRouteExecutionAuthorization, 'signature' | 'coordinator'>): Promise<HostRouteExecutionAuthorization> {
    const { identity, privateKey } = await this.loadIdentity()
    const authorization = parseHostRouteExecutionAuthorization({ ...value, coordinator: identity, signature: 'unsigned' })
    if (authorization.parent) verifyHostRouteSignatures(authorization.parent, identity)
    assertExecutionParent(authorization)
    const { signature: _unsigned, ...payload } = authorization
    return { ...authorization, signature: sign(null, Buffer.from(agentCreationIntentDigest(payload)), privateKey).toString('base64url') }
  }
  /** Append only this Core's next exact configured hop; never sign arbitrary bytes. */
  async endorseHostRoute(value: HostRouteEnvelope): Promise<HostRouteEnvelope> {
    const { identity, privateKey } = await this.loadIdentity(), envelope = parseHostRouteEnvelope(value)
    const index = envelope.endorsements.length, from = index === 0 ? envelope.statement.route.source : envelope.statement.route.hops[index - 1]?.target
    if (!from || agentCreationIntentDigest(from) !== agentCreationIntentDigest(identity) || !envelope.statement.route.hops[index])
      return failure('This Core is not the next adopted delegator.', 'HOST_ROUTE_SOURCE_MISMATCH')
    const payload = hostRouteEndorsementPayload(envelope, index)
    return { ...envelope, endorsements: [...envelope.endorsements, { index, previousDigest: payload.previousDigest,
      signature: sign(null, Buffer.from(agentCreationIntentDigest(payload)), privateKey).toString('base64url') }] }
  }
  private trustPath(sourceRuntimeId: string): string { return join(this.trustDirectory, hash(sourceRuntimeId) + '.json') }
  private async observeAuthority(): Promise<AuthorityObservation> {
    const directory = dirname(this.identityPath)
    const identity = (fingerprint: string | null) => fingerprint ? [{ sourceRuntimeId: null, fingerprint, registeredAt: null }] : []
    const signer = async () => {
      const value = await inspectCreationSigner(directory)
      const expected = this.expectedPublicKey()
      if (value && (value.runtimeId !== this.runtimeId || expected !== undefined && value.publicKey !== expected)) return null
      return identity(value && agentSignerFingerprint(value.publicKey))
    }
    const mesh = async () => {
      const { inspectMeshPeerIdentity } = await import('./mesh-network-identity.js')
      const peer = await inspectMeshPeerIdentity(directory)
      if (peer?.boundRuntimeId && peer.boundRuntimeId !== this.runtimeId) return null
      return identity(peer?.peerId ?? null)
    }
    const pins = async (path: string, read: () => Promise<AgentMuxCreationTrust[]>) => {
      const info = await lstat(path).catch(error => { if (absent(error)) return null; throw error })
      if (info && !info.isDirectory()) return null
      const sources = await read()
      return sources.map(({ sourceRuntimeId, fingerprint, registeredAt }) => ({ sourceRuntimeId, fingerprint, registeredAt }))
    }
    const [signing, peer, creation, messages] = await Promise.all([
      signer().catch(() => null), mesh().catch(() => null),
      pins(this.trustDirectory, () => this.listTrusted()).catch(() => null),
      pins(this.messageTrustDirectory, () => this.listTrustedMessageSources()).catch(() => null)
    ])
    return { signer: signing, 'mesh-peer': peer, 'agent-creation': creation, 'agent-message': messages }
  }
  /** Cold owner observation only. A read, attestation or upgrade check never writes evidence. */
  async recordAuthorityObservation(): Promise<void> {
    await this.history.observe(() => this.observeAuthority())
  }
  async authorityHistory(input: AuthorityHistoryInput = {}): Promise<AuthorityHistory> {
    return this.history.read(input, () => this.observeAuthority())
  }
  private async savePin<T extends AgentMuxCreationTrust>(path: string, requested: T, read: (path: string) => Promise<T>,
    expectedFingerprint: string | undefined, conflictCode: string, disabled?: boolean): Promise<T> {
    const preceding = this.pinWrites.get(path) ?? Promise.resolve()
    const operation = preceding.catch(() => {}).then(async () => {
      const record = async (saved: T, previousFingerprint: string | null, wasDisabled = false) => {
        if (!isDeepStrictEqual(saved, requested)) return
        await this.history.record({ purpose: 'purpose' in requested ? 'agent-message' : 'agent-creation',
          kind: disabled ? 'disabled' : wasDisabled ? 'enabled' : previousFingerprint ? 'updated' : 'approved',
          sourceRuntimeId: saved.sourceRuntimeId,
          previousFingerprint, fingerprint: saved.fingerprint, registeredAt: saved.registeredAt })
      }
      let retained = await read(path).catch(error => { if (absent(error)) return null; throw error })
      if (!retained && expectedFingerprint === undefined) {
        const published = await publishFirst(path, requested)
        retained = await read(path)
        if (published) await record(retained, null)
      }
      const wasDisabled = !!retained && 'disabled' in retained && retained.disabled === true
      if (wasDisabled && disabled === undefined) return failure('This source was turned off. Review the current setting before enabling it.', conflictCode)
      if (retained?.publicKey === requested.publicKey && wasDisabled === (disabled === true)) {
        if (expectedFingerprint !== undefined) for (const target of [path, dirname(path)]) {
          const handle = await open(target, 'r')
          try { await handle.sync() } finally { await handle.close() }
        }
        return retained
      }
      if (!retained || expectedFingerprint === undefined || retained.fingerprint !== expectedFingerprint)
        return failure('The approved source fingerprint changed. Review the saved and current fingerprints.', conflictCode)
      await durableWriteFile(path, JSON.stringify(requested) + '\n', { mode: 0o600, requireDirectorySync: true })
      const saved = await read(path)
      await record(saved, retained.fingerprint, wasDisabled)
      return saved
    })
    this.pinWrites.set(path, operation)
    try { return await operation }
    finally { if (this.pinWrites.get(path) === operation) this.pinWrites.delete(path) }
  }
  private async readTrust(path: string): Promise<AgentMuxCreationTrust> {
    try {
      const trust = parseAgentMuxCreationTrust(JSON.parse(await readFile(path, 'utf8')))
      const pub = publicKey(trust.publicKey)
      if (trust.targetRuntimeId !== this.runtimeId || trust.fingerprint !== pub.fingerprint || path !== this.trustPath(trust.sourceRuntimeId)) throw new Error('Wrong trust scope')
      return trust
    } catch (error) {
      if (absent(error)) throw error
      return failure('The original Agent creation source pin cannot be verified. Its file was retained.', 'AGENT_CREATION_TRUST_INVALID', error)
    }
  }
  async trust(input: AgentMuxCreationTrustInput, principal: AgentMuxCreationUserPrincipal): Promise<AgentMuxCreationTrust> {
    if (!principal || principal.kind !== 'user') failure('Only the authenticated user can pin an Agent creation source.', 'AGENT_CREATION_TRUST_PERMISSION_REQUIRED')
    input = parseAgentMuxCreationTrustInput(input)
    const pub = publicKey(input.publicKey)
    const target = await this.identity()
    if (input.targetRuntimeId !== target.runtimeId || input.targetKeyFingerprint !== target.fingerprint) {
      failure('The target identity changed since approval. Review its current identity before trusting a source.', 'AGENT_CREATION_TARGET_MISMATCH')
    }
    const requested = parseAgentMuxCreationTrust({ sourceRuntimeId: input.sourceRuntimeId, publicKey: pub.encoded,
      fingerprint: pub.fingerprint, targetRuntimeId: this.runtimeId, registeredAt: Date.now(), registeredBy: principal })
    const path = this.trustPath(requested.sourceRuntimeId)
    return await this.savePin(path, requested, value => this.readTrust(value), input.expectedSourceKeyFingerprint, 'AGENT_CREATION_SOURCE_KEY_CONFLICT')
  }
  async listTrusted(): Promise<AgentMuxCreationTrust[]> {
    let names: string[]
    try { names = await readdir(this.trustDirectory) } catch (error) { if (absent(error)) return []; throw error }
    return await Promise.all(names.filter(name => name.endsWith('.json')).sort().map(name => this.readTrust(join(this.trustDirectory, name))))
  }
  private messageTrustPath(sourceRuntimeId: string): string { return join(this.messageTrustDirectory, hash(sourceRuntimeId) + '.json') }
  private async readMessageTrust(path: string): Promise<AgentMuxMessageTrust> {
    try {
      const raw = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
      if (raw.purpose !== 'agent-message') throw new Error('Wrong authority purpose')
      const { purpose: _, disabled, ...fields } = raw
      if (disabled !== undefined && disabled !== true) throw new Error('Invalid message permission')
      const trust = parseAgentMuxCreationTrust(fields), pub = publicKey(trust.publicKey)
      if (trust.targetRuntimeId !== this.runtimeId || trust.fingerprint !== pub.fingerprint || path !== this.messageTrustPath(trust.sourceRuntimeId)) throw new Error('Wrong message trust scope')
      return { ...trust, purpose: 'agent-message', ...(disabled ? { disabled } : {}) }
    } catch (error) {
      if (absent(error)) throw error
      return failure('The original message source pin cannot be verified. Its file is retained.', 'AGENT_MESSAGE_TRUST_INVALID', error)
    }
  }
  async trustMessageSource(value: AgentMuxMessageTrustInput, principal: AgentMuxCreationUserPrincipal): Promise<AgentMuxMessageTrust> {
    if (!principal || principal.kind !== 'user') failure('Only the authenticated user can pin a message source.', 'AGENT_MESSAGE_TRUST_PERMISSION_REQUIRED')
    const input = parseMessageTrustInput(value), pub = publicKey(input.publicKey), target = await this.identity()
    if (input.targetRuntimeId !== target.runtimeId || input.targetKeyFingerprint !== target.fingerprint) failure('The target message authority changed since approval. Inspect its exact identity.', 'AGENT_MESSAGE_TARGET_MISMATCH')
    const requested: AgentMuxMessageTrust = { ...parseAgentMuxCreationTrust({ sourceRuntimeId: input.sourceRuntimeId, publicKey: pub.encoded,
      fingerprint: pub.fingerprint, targetRuntimeId: this.runtimeId, registeredAt: Date.now(), registeredBy: principal }), purpose: 'agent-message', ...(input.disabled ? { disabled: true } : {}) }
    const path = this.messageTrustPath(requested.sourceRuntimeId)
    return await this.savePin(path, requested, value => this.readMessageTrust(value), input.expectedSourceKeyFingerprint, 'AGENT_MESSAGE_SOURCE_KEY_CONFLICT', input.disabled)
  }
  async listTrustedMessageSources(): Promise<AgentMuxMessageTrust[]> {
    let names: string[]
    try { names = await readdir(this.messageTrustDirectory) } catch (error) { if (absent(error)) return []; throw error }
    return Promise.all(names.filter(name => name.endsWith('.json')).sort().map(name => this.readMessageTrust(join(this.messageTrustDirectory, name))))
  }
  async attestMessageInboxReceipt(input: Omit<AgentMuxRecipientInboxReceipt, 'runtimeId' | 'keyFingerprint' | 'publicKey' | 'signature'>): Promise<AgentMuxRecipientInboxReceipt> {
    const { identity, privateKey } = await this.loadIdentity()
    const { signature: _, ...payload } = parseRecipientInboxReceipt({ ...input, runtimeId: identity.runtimeId, keyFingerprint: identity.fingerprint, publicKey: identity.publicKey, signature: 'A'.repeat(86) })
    return { ...payload, signature: sign(null, Buffer.from(JSON.stringify(payload)), privateKey).toString('base64url') }
  }
  async attestMessage(source: Omit<AgentMuxMessageParticipant, 'runtimeId'>, target: AgentMuxMessageParticipant, intentDigest: string, targetKeyFingerprint: string): Promise<AgentMuxMessageProvenance> {
    const { identity, privateKey } = await this.loadIdentity()
    const { signature: _, ...payload } = parseMessageProvenance({ schema: 'agentmux.agent-message-admission.v1', purpose: 'agent-message',
      source: { runtimeId: identity.runtimeId, ...source }, target, sourceKeyFingerprint: identity.fingerprint, targetKeyFingerprint, intentDigest, signature: 'A'.repeat(86) })
    return { ...payload, signature: sign(null, Buffer.from(JSON.stringify(payload)), privateKey).toString('base64url') }
  }
  async attestMessageRead(source: Omit<AgentMuxMessageParticipant, 'runtimeId'>, targetRuntimeId: string, sourceMessageId: string, sourceIntentDigest: string,
    reader: AgentMuxMessageReadAuthority['reader'], targetKeyFingerprint: string): Promise<AgentMuxMessageReadAuthority> {
    const { identity, privateKey } = await this.loadIdentity()
    const { signature: _, ...payload } = parseMessageReadAuthority({ schema: 'agentmux.agent-message-read.v1', purpose: 'agent-message',
      source: { runtimeId: identity.runtimeId, ...source }, reader, sourceKeyFingerprint: identity.fingerprint, targetKeyFingerprint, targetRuntimeId, sourceMessageId, sourceIntentDigest, signature: 'A'.repeat(86) })
    return { ...payload, signature: sign(null, Buffer.from(JSON.stringify(payload)), privateKey).toString('base64url') }
  }
  async messagePermission(runtimeId: string): Promise<AgentMuxMessageTrust | undefined> {
    const pin = await this.readMessageTrust(this.messageTrustPath(runtimeId)).catch(error => {
      if (absent(error)) return undefined
      throw error
    })
    if (pin?.disabled) failure('Messages from this Runtime are off. Review Access & Permissions on the receiving Host.', 'AGENT_MESSAGE_SOURCE_DISABLED')
    return pin
  }
  async verifyMessageProof(value: AgentMuxMessageProvenance | AgentMuxMessageReadAuthority, replyKey?: string) {
    const proof = value.schema === 'agentmux.agent-message-admission.v1' ? parseMessageProvenance(value) : parseMessageReadAuthority(value)
    const targetRuntimeId = proof.schema === 'agentmux.agent-message-admission.v1' ? proof.target.runtimeId : proof.targetRuntimeId
    const identity = await this.identity()
    if (targetRuntimeId !== this.runtimeId || proof.targetKeyFingerprint !== identity.fingerprint) failure('This signed message belongs to another target Runtime or key. Original records are retained.', 'AGENT_MESSAGE_TARGET_MISMATCH')
    // A direction-specific decision takes precedence, including key changes. A
    // verified Host identity supplies only the key, never a new approval record.
    const explicit = await this.messagePermission(proof.source.runtimeId)
    if (!explicit && replyKey && proof.schema === 'agentmux.agent-message-admission.v1') {
      await this.verifySingleMessageProof(proof, replyKey)
      return
    }
    const trust = explicit ?? await this.readTrust(this.trustPath(proof.source.runtimeId)).catch(error => {
      if (absent(error)) return failure('Unknown sending Host. Verify the source in Access & Permissions or approve this exact Inbox item.', 'AGENT_MESSAGE_SOURCE_UNTRUSTED')
      throw error
    })
    if (proof.sourceKeyFingerprint !== trust.fingerprint) failure('The signed message source key differs from the original approved pin.', 'AGENT_MESSAGE_AUTHORITY_INVALID')
    const { signature, ...payload } = proof, bytes = Buffer.from(signature, 'base64url')
    if (bytes.toString('base64url') !== signature || !verify(null, Buffer.from(JSON.stringify(payload)), publicKey(trust.publicKey).key, bytes)) failure('The original message source signature is invalid.', 'AGENT_MESSAGE_AUTHORITY_INVALID')
    return trust
  }
  /** Exact inbox approval uses a supplied, independently reviewed key, without registering trust. */
  async verifySingleMessageProof(value: AgentMuxMessageProvenance, sourcePublicKey: string): Promise<void> {
    const proof = parseMessageProvenance(value), identity = await this.identity()
    if (proof.target.runtimeId !== identity.runtimeId || proof.targetKeyFingerprint !== identity.fingerprint) failure(
      'This signed message belongs to another target Runtime or key. Original records are retained.', 'AGENT_MESSAGE_TARGET_MISMATCH')
    const source = publicKey(sourcePublicKey), { signature, ...payload } = proof, bytes = Buffer.from(signature, 'base64url')
    if (proof.sourceKeyFingerprint !== source.fingerprint || bytes.toString('base64url') !== signature || !verify(null, Buffer.from(JSON.stringify(payload)), source.key, bytes)) failure(
      'The original message signature does not match its approved source key.', 'AGENT_MESSAGE_AUTHORITY_INVALID')
  }
  /** The caller's Core must authenticate source Session/Run before invoking this signing primitive. */
  async attest(source: Omit<AgentMuxCreationSource, 'runtimeId'>, target: AgentMuxCreationTarget): Promise<AgentMuxCreationAdmission> {
    const { identity, privateKey } = await this.loadIdentity()
    const admission = parseAgentMuxCreationAdmission({ schema: 'agentmux.agent-creation-admission.v1',
      source: { runtimeId: identity.runtimeId, agentSessionId: source.agentSessionId, runId: source.runId }, target, signature: 'A'.repeat(86) })
    const { signature: _, ...payload } = admission
    return { ...payload, signature: sign(null, Buffer.from(JSON.stringify(payload)), privateKey).toString('base64url') }
  }
  async verify(value: AgentMuxCreationAdmission, target: AgentMuxCreationTarget): Promise<AgentMuxCreationOrigin> {
    const admission = parseAgentMuxCreationAdmission(value)
    if (target.runtimeId !== this.runtimeId || admission.target.runtimeId !== target.runtimeId || admission.target.intentDigest !== target.intentDigest) {
      failure('The signed creation intent belongs to another target or configuration.', 'AGENT_CREATION_TARGET_MISMATCH')
    }
    let trust: AgentMuxCreationTrust
    try { trust = await this.readTrust(this.trustPath(admission.source.runtimeId)) }
    catch (error) { if (absent(error)) failure('This Agent creation source has not been explicitly trusted by the target user.', 'AGENT_CREATION_SOURCE_UNTRUSTED'); throw error }
    const { signature, ...payload } = admission
    const bytes = Buffer.from(signature, 'base64url')
    if (bytes.toString('base64url') !== signature || !verify(null, Buffer.from(JSON.stringify(payload)), publicKey(trust.publicKey).key, bytes)) {
      failure('The Agent creation source signature could not be verified.', 'AGENT_CREATION_ADMISSION_INVALID')
    }
    return parseAgentMuxCreationOrigin({ source: admission.source, proofFingerprint: agentCreationIntentDigest(admission),
      verifiedBy: { runtimeId: admission.source.runtimeId, keyFingerprint: trust.fingerprint }, delegatedBy: trust })
  }
}
