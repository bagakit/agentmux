import { meshPeerCode, decodeMeshPeerCode, type MeshPeerCode } from '@agentmux/core/mesh-peer-code'
export { meshPeerCode } from '@agentmux/core/mesh-peer-code'
import type { MeshDeviceApproval, MeshNetworkConfiguration, MeshNetworkSettings } from '@agentmux/core/mesh-network'
import { configValuesEqual } from '../../../shared/config-edit'

/** Authored form strings can be incomplete; only the original Core validates saved policy. */
export type MeshForm = {
  role: MeshNetworkConfiguration['role']; networkId: string; listen: boolean; host: string; port: string
  ingress: string; peers: string; clientKeys: string; keyPath: string; certPath: string; publishers: string
}
export type MeshSettingsDraft = {
  baseline: MeshNetworkSettings; form: MeshForm; linkInput?: string; pairingInput?: string
  pending?: { operationId: string; expectedRevision: string; submitted: MeshNetworkConfiguration; submittedForm: MeshForm; phase: 'in-flight' | 'unknown'; gatewayCode?: string; peerApproval?: string; deviceApproval?: MeshDeviceApproval; deviceRevocationKey?: string } | undefined
}
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const unreadable = (): never => { throw new Error('The original Mesh edit cannot be read. Its saved bytes and existing work are retained.') }
const fields = ['networkId', 'host', 'port', 'ingress', 'peers', 'clientKeys', 'keyPath', 'certPath', 'publishers'] as const
function readableForm(value: unknown): value is MeshForm { return record(value) && ['disabled', 'participant', 'gateway'].includes(value.role as string) && typeof value.listen === 'boolean' && fields.every(key => typeof value[key] === 'string') }
function readableDeviceApproval(value: unknown): value is MeshDeviceApproval {
  return record(value) && ['authorityPublicKey', 'peerId', 'runtimeId', 'keyFingerprint'].every(key => typeof value[key] === 'string' && value[key].length > 0) &&
    typeof value.epoch === 'number' && Number.isSafeInteger(value.epoch) && value.epoch >= 0 &&
    typeof value.revision === 'number' && Number.isSafeInteger(value.revision) && value.revision >= 1
}
export function meshDraftRecord(value: unknown): Record<string, unknown> { if (value === undefined) return {}; return record(value) ? value : unreadable() }
export function meshDraftKey(runtimeId: string, domain?: string) {
  return domain === undefined ? runtimeId : JSON.stringify([runtimeId, domain])
}
export function meshDraftForRuntime(value: unknown, runtimeId: string, domain?: string): MeshSettingsDraft | undefined {
  const draft = meshDraftRecord(value)[meshDraftKey(runtimeId, domain)]
  if (draft === undefined) return undefined
  if (!record(draft) || !record(draft.baseline) || !record(draft.baseline.owner) || draft.baseline.owner.runtimeId !== runtimeId || typeof draft.baseline.revision !== 'string' ||
      !record(draft.baseline.configuration) || domain !== undefined && draft.baseline.domain !== domain || !readableForm(draft.form)) return unreadable()
  if (draft.pairingInput !== undefined && typeof draft.pairingInput !== 'string') return unreadable()
  if (draft.linkInput !== undefined && typeof draft.linkInput !== 'string') return unreadable()
  if (draft.pending !== undefined && (!record(draft.pending) || typeof draft.pending.operationId !== 'string' || !draft.pending.operationId ||
      typeof draft.pending.expectedRevision !== 'string' || !record(draft.pending.submitted) || !readableForm(draft.pending.submittedForm) || !['in-flight', 'unknown'].includes(draft.pending.phase as string) ||
      draft.pending.gatewayCode !== undefined && typeof draft.pending.gatewayCode !== 'string' ||
      draft.pending.peerApproval !== undefined && typeof draft.pending.peerApproval !== 'string' ||
      draft.pending.deviceApproval !== undefined && !readableDeviceApproval(draft.pending.deviceApproval) ||
      draft.pending.deviceRevocationKey !== undefined && (typeof draft.pending.deviceRevocationKey !== 'string' || !draft.pending.deviceRevocationKey))) return unreadable()
  try { if (!readableForm(meshForm(draft.baseline.configuration as MeshNetworkConfiguration))) return unreadable() } catch { return unreadable() }
  return draft as unknown as MeshSettingsDraft
}

export function removeMeshDeviceKeyFromDraft(form: MeshForm, key: string): MeshForm {
  return { ...form, clientKeys: form.clientKeys.split(/\r?\n/u).filter(line => line !== key).join('\n') }
}
export const retainMeshDraft = (edit: MeshSettingsDraft): MeshSettingsDraft | undefined => edit.pending || edit.linkInput || edit.pairingInput || !configValuesEqual(edit.form, meshForm(edit.baseline.configuration, edit.baseline.identity?.peerId)) ? edit : undefined

const deviceKeys = (text: string) => text.split(/\r?\n/u).filter(Boolean)

/** Preserve only local changes when another writer has changed the saved configuration. */
function applyMeshEdits(original: MeshForm, edited: MeshForm, saved: MeshForm): MeshForm {
  const next = { ...saved }
  if (original.role !== edited.role) next.role = edited.role
  if (original.listen !== edited.listen) next.listen = edited.listen
  for (const key of fields) if (original[key] !== edited[key]) next[key] = edited[key]

  // Each public key grants access independently. Keeping a draft must not replay an old grant list.
  if (original.clientKeys !== saved.clientKeys && original.clientKeys !== edited.clientKeys) {
    const before = new Set(deviceKeys(original.clientKeys))
    const local = new Set(deviceKeys(edited.clientKeys))
    const merged = new Set(deviceKeys(saved.clientKeys))
    for (const key of before) if (!local.has(key)) merged.delete(key)
    for (const key of local) if (!before.has(key)) merged.add(key)
    next.clientKeys = [...merged].join('\n')
  }
  return next
}

export function resolveMeshDraft(edit: MeshSettingsDraft, latest: MeshNetworkSettings, keep: boolean) {
  const saved = meshForm(latest.configuration, latest.identity?.peerId)
  const form = keep ? applyMeshEdits(meshForm(edit.baseline.configuration, edit.baseline.identity?.peerId), edit.form, saved) : saved
  return retainMeshDraft({ ...edit, baseline: latest, form })
}

export function confirmMeshDraft(edit: MeshSettingsDraft, confirmed: MeshNetworkSettings) {
  const form = meshForm(confirmed.configuration, confirmed.identity?.peerId)
  const pending = edit.pending!
  const originalForm = meshForm(edit.baseline.configuration, edit.baseline.identity?.peerId)
  const deviceAccessChange = Boolean(pending.deviceApproval || pending.deviceRevocationKey)
  if (deviceAccessChange && edit.baseline.revision === pending.expectedRevision && edit.form.clientKeys === originalForm.clientKeys &&
      configValuesEqual(pending.submitted, confirmed.configuration))
    return retainMeshDraft({ ...edit, pending: undefined, baseline: confirmed, form: { ...edit.form, clientKeys: form.clientKeys } })
  if (pending.gatewayCode || pending.peerApproval || deviceAccessChange) {
    const edited = !configValuesEqual(edit.form, originalForm)
    const authoredForm = pending.deviceRevocationKey ? removeMeshDeviceKeyFromDraft(edit.form, pending.deviceRevocationKey) : edit.form
    const updated = { ...edit, pending: undefined, baseline: edited ? edit.baseline : confirmed, form: edited ? authoredForm : form }
    if (pending.peerApproval && updated.pairingInput?.trim() === pending.peerApproval) delete updated.pairingInput
    return retainMeshDraft(updated)
  }
  const remaining = applyMeshEdits(pending.submittedForm, edit.form, form)
  return retainMeshDraft({ ...edit, pending: undefined, baseline: confirmed, form: remaining })
}

export function restoredMeshDrafts(value: unknown): unknown {
  if (!record(value)) return value
  let result: Record<string, unknown> | undefined
  for (const [key, draft] of Object.entries(value)) try {
    if (!record(draft) || !record(draft.baseline) || !record(draft.baseline.owner) || typeof draft.baseline.owner.runtimeId !== 'string') continue
    const runtimeId = draft.baseline.owner.runtimeId
    const domain = key !== runtimeId && typeof draft.baseline.domain === 'string' ? draft.baseline.domain : undefined
    if (key !== meshDraftKey(runtimeId, domain)) continue
    const entry = meshDraftForRuntime(value, runtimeId, domain)
    if (entry?.pending?.phase === 'in-flight') { result ??= { ...value }; result[key] = { ...entry, pending: { ...entry.pending, phase: 'unknown' } } }
  } catch { /* Keep unknown original entries opaque. Their own editor reports the gap. */ }
  return result ?? value
}
export function meshForm(configuration: MeshNetworkConfiguration, ownPeerId?: string): MeshForm {
  const codes = configuration.members.filter(member => member.peerId !== ownPeerId).map(member => {
    const settings = { identity: { ...member, epoch: 0 }, configuration: { networkId: configuration.networkId,
      advertisedIngress: configuration.peers.find(peer => peer.peerId === member.peerId)?.endpoints ?? [] } } as unknown as MeshNetworkSettings
    return meshPeerCode(settings, configuration.peers.some(peer => peer.peerId === member.peerId))!
  })
  return { role: configuration.role, networkId: configuration.networkId, listen: Boolean(configuration.listen), host: configuration.listen?.host ?? '127.0.0.1',
    port: String(configuration.listen?.port ?? 8444), ingress: (configuration.advertisedIngress ?? []).map(endpoint => (endpoint.useTls ? 'https://' : 'http://') + endpoint.endpoint).join('\n'),
    peers: codes.join('\n'), clientKeys: configuration.endpointAccess.allowedClientKeys.join('\n'),
    keyPath: configuration.listen?.tls?.keyPath ?? '', certPath: configuration.listen?.tls?.certPath ?? '', publishers: JSON.stringify(configuration.publishers, null, 2) }
}

/** Build the same proposed peer edit for the settings editor and the guided connection. */
export function meshPeerFormPatch(form: MeshForm, code: string, peer: MeshPeerCode, ownPeerId: string | undefined, allowNewNetwork: boolean): Pick<MeshForm, 'networkId' | 'role' | 'peers'> {
  if (peer.peerId === ownPeerId) throw new Error('This code belongs to this device. Paste the other device’s code.')
  if (!allowNewNetwork && peer.networkId !== form.networkId) throw new Error('This code belongs to another network. Check the network name before adding the peer.')
  const codes = form.peers.split(/\s+/u).filter(Boolean)
  const trusted = codes.map(decodeMeshPeerCode)
  if (trusted.some(item => item.networkId !== peer.networkId || item.peerId === peer.peerId && item.publicKey !== peer.publicKey)) {
    throw new Error('This code conflicts with the network or an existing peer. Review the saved peers before adding it.')
  }
  const index = trusted.findIndex(item => item.peerId === peer.peerId)
  if (index === -1) codes.push(code)
  else codes[index] = code
  return { networkId: peer.networkId, role: form.role === 'disabled' ? 'participant' : form.role, peers: codes.join('\n') }
}

/** This converts form input only. It neither declares valid membership nor admits a connection. */
export function meshConfiguration(form: MeshForm, baseline: MeshNetworkConfiguration, own?: { peerId: string; publicKey: string }): MeshNetworkConfiguration {
  const before = meshForm(baseline, own?.peerId), configuration = structuredClone(baseline)
  configuration.role = form.role; configuration.networkId = form.networkId
  if (baseline.group && (form.peers !== before.peers || form.networkId !== before.networkId))
    throw new Error('Manage signed membership from the original Mesh group.')
  if (form.peers !== before.peers || form.networkId !== before.networkId) {
    const codes = form.peers.split(/\s+/u).filter(Boolean).map(decodeMeshPeerCode)
    if (codes.some(code => code.networkId !== form.networkId)) throw new Error('Peer codes must belong to this network. Keep the original codes or choose their network name.')
    configuration.members = codes.map(code => ({ peerId: code.peerId, publicKey: code.publicKey }))
    configuration.peers = codes.filter(code => code.direct !== false && code.peerId !== own?.peerId).map(code => ({ peerId: code.peerId, endpoints: code.endpoints }))
  }
  if (own && form.role !== 'disabled' && !baseline.group) {
    const member = configuration.members.find(member => member.peerId === own.peerId)
    if (member && member.publicKey !== own.publicKey) throw new Error('The local network identity differs from its original Core public key. Keep the original identity.')
    if (!member) configuration.members = [...configuration.members, { peerId: own.peerId, publicKey: own.publicKey }]
    configuration.peers = configuration.peers.filter(peer => peer.peerId !== own.peerId)
  }
  if (form.clientKeys !== before.clientKeys) configuration.endpointAccess = { allowedClientKeys: deviceKeys(form.clientKeys) }
  if (form.ingress !== before.ingress) configuration.advertisedIngress = form.ingress.split(/\r?\n/u).filter(Boolean).map(text => {
    const url = new URL(text)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('Use a complete HTTP or HTTPS gateway origin without a path or credentials.')
    return { endpoint: url.host, useTls: url.protocol === 'https:' }
  })
  if (form.role !== 'gateway') { delete configuration.listen; configuration.advertisedIngress = [] }
  else if (!form.listen) delete configuration.listen
  else if (!baseline.listen || form.host !== before.host || form.port !== before.port || form.keyPath !== before.keyPath || form.certPath !== before.certPath) {
    if (!/^(0|[1-9][0-9]*)$/u.test(form.port)) throw new Error('Enter an explicit whole port number. Your incomplete input is retained.')
    configuration.listen = { host: form.host, port: Number(form.port), ...(form.keyPath || form.certPath ? { tls: { keyPath: form.keyPath, certPath: form.certPath } } : {}) }
  }
  if (form.publishers !== before.publishers) configuration.publishers = JSON.parse(form.publishers)
  return configuration
}
