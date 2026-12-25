import { dirname } from 'node:path'
import { AgentMuxCreationAuthority, agentCreationIntentDigest, agentSignerFingerprint, inspectCreationSigner, parseOriginalCreationIdentity } from './agent-creation-authority.js'
import { inspectSessionRuntimeAddress } from './agent-session-database.js'
import { inspectUpgradeDeviceAuthority } from './device-authority.js'
import { AgentMuxError } from './errors.js'
import { readLegacyRuntimeIdentity, type SemanticRuntimeLocation } from './legacy-runtime-address.js'
import { inspectInstalledRuntimeAddress } from './runtime-address-initialization.js'

/** Only opaque, purpose-specific comparisons leave the original Core. */
export type UpgradeAuthoritySnapshot = {
  runtimeId: string | null
  signer: string | null
  creation: string
  messages: string
  devices: string
  relay: string | null
}

function unavailable(): never {
  throw new AgentMuxError('Original upgrade authorization is unconfirmed. Preserve the original Store and review its identities and approvals before retrying.', 'UPGRADE_AUTHORITY_UNCONFIRMED')
}

function grants(pins: readonly { sourceRuntimeId: string; fingerprint: string }[]) {
  return agentCreationIntentDigest(pins.map(pin => JSON.stringify([pin.sourceRuntimeId, pin.fingerprint])).sort())
}

/** Read only. Opening the normal lazy signer could repair or mint the very evidence under review. */
export async function inspectUpgradeAuthority(location: SemanticRuntimeLocation,
  environment?: Readonly<Record<string, string | undefined>>): Promise<UpgradeAuthoritySnapshot> {
  try {
    const { storePath, stateDirectory } = location
    const binding = await inspectSessionRuntimeAddress(storePath)
    const runtimeId = binding?.runtimeId ?? await inspectInstalledRuntimeAddress(location, environment)
    const legacy = binding ? null : await readLegacyRuntimeIdentity(location, environment ? { environment } : {})
    const saved = await inspectCreationSigner(stateDirectory)
    const seed = legacy?.creationIdentity
    const key = saved ?? (seed && parseOriginalCreationIdentity(JSON.stringify({ schema: 'agentmux.agent-creation-authority.v1', ...seed })))
    const expected = binding?.signerPublicKey ?? legacy?.creationIdentity?.publicKey
    if (key && key.runtimeId !== runtimeId || expected && key?.publicKey !== expected) unavailable()
    const signer = key ? agentSignerFingerprint(key.publicKey) : null
    const access = await inspectUpgradeDeviceAuthority(dirname(storePath), stateDirectory, runtimeId)
    if (!runtimeId) {
      await AgentMuxCreationAuthority.assertNoUnboundSources(stateDirectory)
      return { runtimeId: null, signer: null, creation: grants([]), messages: grants([]), ...access }
    }
    const owner = new AgentMuxCreationAuthority({ runtimeId, stateDirectory })
    const creation = await owner.listTrusted()
    const messages = await owner.listTrustedMessageSources()
    if (!signer && (creation.length || messages.length)) unavailable()
    return { runtimeId, signer, creation: grants(creation), messages: grants(messages), ...access }
  } catch {
    // No parser details, keys or original paths in an installer or remote receipt.
    return unavailable()
  }
}

const fields = ['runtimeId', 'signer', 'creation', 'messages', 'devices', 'relay'] as const

export function parseUpgradeAuthoritySnapshot(value: unknown): UpgradeAuthoritySnapshot {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== fields.length) unavailable()
  const snapshot = value as UpgradeAuthoritySnapshot
  for (const field of fields) {
    if (!Object.hasOwn(snapshot, field)) unavailable()
    const item = snapshot[field]
    if (item === null && (field === 'runtimeId' || field === 'signer' || field === 'relay')) continue
    if (typeof item !== 'string' || (field === 'runtimeId' ? !item.trim() || item !== item.trim() || item.length > 256 : !/^[a-f0-9]{64}$/.test(item))) unavailable()
  }
  if (snapshot.runtimeId === null && snapshot.signer !== null) unavailable()
  return snapshot
}

export function assertUpgradeAuthority(before: UpgradeAuthoritySnapshot, after: UpgradeAuthoritySnapshot): void {
  parseUpgradeAuthoritySnapshot(before)
  parseUpgradeAuthoritySnapshot(after)
  for (const field of fields) {
    // An unused identity may be initialized on first start. Grants must always match exactly.
    if (before[field] !== null && before[field] !== after[field])
      throw new AgentMuxError(`Upgrade authorization changed (${field}). Preserve both observations and review the original approvals. Do not restore grants automatically.`, 'UPGRADE_AUTHORITY_CHANGED')
  }
}
