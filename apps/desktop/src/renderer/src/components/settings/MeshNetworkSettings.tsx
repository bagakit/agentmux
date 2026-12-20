import { Button } from '@agentmux/client-ui/components/Button'
import { meshDomainSettingsPrefix, meshDomainSettingsTarget, separateNodeRuntime, type SettingsNavigationRequest } from '../SettingsNavigation'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Switch, Textarea, TextInput } from '@agentmux/client-ui/input'
import { mintObjectId } from '@agentmux/core/object-id'
import { decodeMeshPeerCode, type MeshPeerCode } from '@agentmux/core/mesh-peer-code'
import type { MeshDeviceApproval, MeshNetworkInspection, MeshNetworkSettings, MeshOwnerTarget } from '@agentmux/core/mesh-network'
import { api } from '../../lib/api'
import { setAuthoredWorkbench, useAppStore, updateMeshSettingsDraft } from '../../store'
import { configValuesEqual } from '../../../../shared/config-edit'
import { confirmMeshDraft, meshConfiguration, meshDraftForRuntime, meshForm, meshPeerCode, meshPeerFormPatch, removeMeshDeviceKeyFromDraft, resolveMeshDraft, retainMeshDraft, type MeshForm, type MeshSettingsDraft } from '../../lib/mesh-settings-draft'
import { SettingsSaveBar } from './SettingsSaveBar'
import { MeshAccessLinks } from './MeshAccessLinks'
import { MeshSavedAccessKeys } from './MeshSavedAccessKeys'
import { MeshIncomingDeviceAccess, type MeshDeviceAccessChange } from './MeshIncomingDeviceAccess'
import { MeshOperatorTarget } from './MeshOperatorTarget'
import { MeshPeerPairing } from './MeshPeerPairing'
import { MeshGroupControls } from './MeshGroupControls'
import { MeshGatewayJoin } from './MeshGatewayJoin'
import { ServiceWindowNotice } from '../ServiceWindowNotice'
import { useLocalRuntimeRecovery } from '../../lib/use-local-runtime-recovery'
import './mesh-settings.css'

const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause)
type EditorProps = { active: boolean; recoveryInNode?: boolean; onSelectDevice?: (hostId?: string, separateRuntimeId?: string) => void; onConnections?: () => void; join?: boolean; addNetwork?: boolean; onAccess?: () => void; onManage?: (domain?: string) => void; onDone?: () => void; onJoin?: () => void; onShare?: () => void; onStorageRecovery?: () => void; operatorRequest?: SettingsNavigationRequest | undefined }
type JoinEntry = { domain: string; kind: 'gateway' | 'group'; input: string }
type RemoveSavedKey = { kind: 'remove-key'; device: { networkId: string; authorityPublicKey: string | undefined; clientPublicKey: string; savedRevision: string } }
type GuidedMeshSave = { form: MeshForm; gatewayCode?: string; peerApproval?: string } | { access: MeshDeviceAccessChange | RemoveSavedKey }

function parseJoinEntry(input: string): JoinEntry {
  const value = input.trim()
  if (value.startsWith('amux-mesh:')) {
    const peer = decodeMeshPeerCode(value)
    if (peer.direct === false || !peer.endpoints.length) throw new Error('Copy the connection code from a Mesh gateway.')
    return { domain: peer.networkId, kind: 'gateway', input: value }
  }
  let invitation: unknown
  try { invitation = JSON.parse(value) } catch { throw new Error('Paste a Mesh group invitation or gateway connection code.') }
  if (!invitation || typeof invitation !== 'object' || !('networkId' in invitation) || typeof invitation.networkId !== 'string' || !invitation.networkId.trim() ||
      !('authorityPublicKey' in invitation) || !('entryPeerId' in invitation) || !('entry' in invitation))
    throw new Error('Copy the full invitation from the Mesh group settings.')
  return { domain: invitation.networkId, kind: 'group', input: value }
}

function AddMeshNetwork(props: EditorProps) {
  const [input, setInput] = useState('')
  const [entry, setEntry] = useState<JoinEntry>()
  const [issue, setIssue] = useState('')
  if (entry) return <>
    <Button type="button" onClick={() => setEntry(undefined)}>Use a different invitation or code</Button>
    <MeshNetworkEditor {...props} join domain={entry.domain} joinEntry={entry} target={undefined} separateRuntimeId={undefined} deviceLabel="This device" />
  </>
  return <form className="mesh-network-settings mesh-network-section" onSubmit={event => {
    event.preventDefault()
    try { setEntry(parseJoinEntry(input)); setIssue('') } catch (cause) { setIssue(message(cause)) }
  }}>
    <label className="mesh-form-field"><span>Group invitation or gateway connection code</span>
      <Textarea value={input} onChange={event => { setInput(event.target.value); setIssue('') }} rows={3} spellCheck={false} />
    </label>
    {issue ? <p role="alert">{issue}</p> : null}
    <Button type="submit" variant="primary" disabled={!input.trim()}>Review network</Button>
  </form>
}

export function MeshNetworkSettings(props: EditorProps) {
  const separateRuntimeId = useAppStore(state => state.meshGatewayRuntimeId) ?? undefined
  if (props.addNetwork) return <AddMeshNetwork {...props} />
  if (props.join) return <MeshNetworkEditor key={separateRuntimeId ?? "original"} {...props} target={undefined} separateRuntimeId={separateRuntimeId} deviceLabel="This device" />
  const field = props.operatorRequest?.field
  const scoped = meshDomainSettingsTarget(field)
  if (field?.startsWith(meshDomainSettingsPrefix) && !scoped) return <div className="mesh-availability" role="status">The requested Mesh network is unavailable.</div>
  const domain = scoped?.domain
  const review = scoped?.review
  if (review && review.hostId !== props.operatorRequest?.hostId)
    return <p role="status">This review needs the original receiving Host. Reopen it from the device in Space.</p>
  const requestedRuntimeId = scoped?.separateRuntimeId ?? separateNodeRuntime(field)
  const separateRequested = !props.operatorRequest?.hostId && (requestedRuntimeId !== undefined || field === 'mesh-separate-gateway' ||
    Boolean(separateRuntimeId && (field === 'mesh-link' || field === 'mesh-device-approval')))
  if (separateRequested && (!separateRuntimeId || requestedRuntimeId !== undefined && requestedRuntimeId !== separateRuntimeId)) return <div className="mesh-availability" role="status">
    <h3>The separate Mesh identity is unavailable.</h3>
    <p>Open the connection guide to check its identity and saved gateway.</p>
    {props.onJoin ? <Button type="button" onClick={props.onJoin}>Open gateway guide</Button> : null}
  </div>
  const separate = separateRequested ? separateRuntimeId : undefined
  return <MeshOperatorTarget label="Device to manage" active={props.active} request={props.operatorRequest}
    onSelectHost={hostId => props.onSelectDevice?.(hostId, hostId === undefined ? separate : undefined)} localLabel={separate ? "Separate Mesh identity" : "This device"}>{(target, label) =>
    review && (target?.hostId !== review.hostId || target.expectedRuntimeId !== review.runtimeId)
      ? <p role="status">The receiving device changed. Reopen the review from Space.</p>
      : <MeshNetworkEditor key={JSON.stringify([target?.hostId ?? separate, domain, review?.fingerprint])} {...props} domain={domain} target={target}
          reviewFingerprint={review?.fingerprint} separateRuntimeId={target ? undefined : separate} deviceLabel={label} />
  }</MeshOperatorTarget>
}

function MeshNetworkEditor({ active, recoveryInNode, onConnections, join, onAccess, onManage, onDone, onJoin, onShare, onStorageRecovery, operatorRequest, target, deviceLabel, separateRuntimeId, domain, joinEntry, reviewFingerprint }: EditorProps & {
  reviewFingerprint?: string | undefined
  target: MeshOwnerTarget | undefined; deviceLabel: string; separateRuntimeId: string | undefined; domain?: string | undefined; joinEntry?: JoinEntry
}) {
  const [settings, setSettings] = useState<MeshNetworkSettings>(), [networkSnapshot, setSnapshot] = useState<MeshNetworkInspection>()
  const [issue, setIssue] = useState(''), [networkIssue, setNetworkIssue] = useState(''), [notice, setNotice] = useState('')
  const [storageIssue, setStorageIssue] = useState(false)
  const linkSection = useRef<HTMLDivElement>(null)
  const approvalSection = useRef<HTMLDetailsElement>(null)
  const [approvalOpen, setApprovalOpen] = useState(false)
  const [removal, setRemoval] = useState<{ key: string; owner: MeshNetworkSettings['owner']; network: string; revision: string }>()
  const revokedKey = removal && settings && configValuesEqual(removal.owner, settings.owner) &&
    removal.network === settings.configuration.networkId && removal.revision === settings.revision ? removal.key : undefined
  function recordRemoval(key: string, source: MeshNetworkSettings, revision = source.revision) {
    setRemoval({ key, owner: source.owner, network: source.configuration.networkId, revision })
  }
  const [saving, setSaving] = useState(false), [reading, setReading] = useState(false), [newer, setNewer] = useState<MeshNetworkSettings>()
  const savingRequest = useRef(false)
  const [copyFeedback, setCopyFeedback] = useState('')
  const [preparingIdentity, setPreparingIdentity] = useState(false), [identitySetupIssue, setIdentitySetupIssue] = useState('')
  const preparing = useRef(false)
  const pairingField = useRef<HTMLInputElement>(null)
  const edits = useAppStore(state => state.meshSettingsDrafts)
  const current = useRef(settings); current.current = settings
  const draftDomain = useRef(domain)
  const networkReading = useRef<{ scope: string; signal: AbortSignal | undefined; promise: Promise<boolean> } | undefined>(undefined)
  const readEpoch = useRef(0), reader = useRef<AbortController | undefined>(undefined), visible = useRef(active)
  useLayoutEffect(() => { visible.current = active; return () => { visible.current = false } }, [active])
  const owner = target ? { target } : {}
  const destination = { ...owner, ...(domain ? { domain } : {}) }
  const manage = onManage ? () => onManage(domain) : undefined
  let edit: MeshSettingsDraft | undefined, editIssue = ''
  try { if (settings) edit = meshDraftForRuntime(edits, settings.owner.runtimeId, draftDomain.current) } catch (cause) { editIssue = message(cause) }
  const saved = edit?.baseline ?? settings, form = edit?.form ?? (settings ? meshForm(settings.configuration, settings.identity?.peerId) : undefined)
  const dirty = Boolean(saved && form && !configValuesEqual(form, meshForm(saved.configuration, saved.identity?.peerId)))
  const originalOffer = edit?.linkInput ?? ''
  const pending = edit?.pending
  const snapshot = networkSnapshot && (!settings || networkSnapshot.owner.runtimeId === settings.owner.runtimeId && networkSnapshot.owner.ownerInstanceId === settings.owner.ownerInstanceId) ? networkSnapshot : undefined
  const network = snapshot?.network

  async function copy(text: string) {
    try { await api.ui.writeClipboardText(text); setCopyFeedback('Copied') } catch (cause) { setCopyFeedback(message(cause)) }
  }
  const inspectNetwork = useCallback((signal?: AbortSignal) => {
    const original = current.current?.owner
    const scope = JSON.stringify([target, separateRuntimeId, domain, original])
    const inFlight = networkReading.current
    if (inFlight?.scope === scope && !inFlight.signal?.aborted) return inFlight.promise
    const isCurrent = () => !signal?.aborted && visible.current && networkReading.current?.promise === promise
    const promise: Promise<boolean> = Promise.resolve().then(async () => {
      try {
        const result = await api.mesh.call('mesh.inspect', destination, { ...(signal ? { signal } : {}), ...(original ? { expectedOwner: original } : {}), ...(separateRuntimeId ? { separateRuntimeId } : {}) })
        if (!isCurrent() || current.current && !configValuesEqual(result.owner, current.current.owner)) return false
        setSnapshot(result)
        setNetworkIssue('')
        return true
      } catch (cause) {
        if (isCurrent()) setNetworkIssue(message(cause))
        return false
      } finally {
        if (networkReading.current?.promise === promise) networkReading.current = undefined
      }
    })
    networkReading.current = { scope, signal, promise }
    return promise
  }, [target?.hostId, target?.expectedRuntimeId, target?.expectedOwnerInstanceId, separateRuntimeId, domain])

  async function inspectPeerDial(peerId: string, signal: AbortSignal) {
    const original = current.current
    const result = await api.mesh.call('mesh.inspect', { ...destination, peerId }, {
      signal, ...(original ? { expectedOwner: original.owner } : {}), ...(separateRuntimeId ? { separateRuntimeId } : {})
    })
    return result.peerDial?.peerId === peerId && result.desiredRevision === original?.revision &&
      configValuesEqual(result.owner, original?.owner) ? result.peerDial : null
  }

  const inspectDeviceApprovals = useCallback(async (signal: AbortSignal) => {
    const original = current.current
    if (!original) throw new Error('Read the original Mesh settings first.')
    const result = await api.mesh.call('mesh.inspect', { ...destination, deviceAccess: true }, {
      signal, expectedOwner: original.owner, ...(separateRuntimeId ? { separateRuntimeId } : {})
    })
    if (!configValuesEqual(result.owner, original.owner) || !configValuesEqual(result.owner, current.current?.owner))
      throw new Error('Another Core answered the device access read.')
    return result
  }, [target?.hostId, target?.expectedRuntimeId, target?.expectedOwnerInstanceId, separateRuntimeId, domain])

  async function inspect(operationId?: string, { settingsOnly = false } = {}) {
    reader.current?.abort(); const controller = new AbortController(); reader.current = controller
    const epoch = ++readEpoch.current, originalRuntime = current.current?.owner.runtimeId
    setReading(true); setIssue(''); setNotice('')
    // Network observation and editable settings are independent capabilities.
    if (!settingsOnly) void inspectNetwork(controller.signal)
    try {
      // A restarted original Core may have a new process fence, never a replacement Runtime.
      const options = { signal: controller.signal, ...(separateRuntimeId ? { separateRuntimeId } : {}) }
      const networks = domain && !originalRuntime ? await api.mesh.call('mesh.networks', owner, options) : undefined
      const result = await api.mesh.call('settings.mesh.inspect', { ...destination, ...(operationId ? { operationId } : reviewFingerprint ? { observationOnly: true } : {}) }, {
        ...options, ...(networks ? { expectedOwner: networks.owner } : {})
      })
      if (controller.signal.aborted || epoch !== readEpoch.current) return
      if (reviewFingerprint && (result.owner.runtimeId !== target?.expectedRuntimeId || result.configuration.networkId !== domain))
        throw new Error('The receiving device or network changed. Reopen the review from Space.')
      if (originalRuntime && result.owner.runtimeId !== originalRuntime) throw new Error('Another Core answered. The original Mesh draft and request are retained for their Runtime.')
      if (networks) {
        if (!configValuesEqual(networks.owner, result.owner)) throw new Error('Another Core answered the Mesh settings read. Retry the network.')
        draftDomain.current = domain === networks.originalDomain ? undefined : domain
      }
      current.current = result; setSettings(result)
      const scope = draftDomain.current
      const held = meshDraftForRuntime(useAppStore.getState().meshSettingsDrafts, result.owner.runtimeId, scope)
      if (operationId && held?.pending?.operationId === operationId) {
        if (result.operation?.operationId === operationId && result.operation.status === 'confirmed' && result.operation.expectedRevision === held.pending.expectedRevision) {
          await updateMeshSettingsDraft(result.owner.runtimeId, value => {
            if (value?.pending?.operationId !== operationId) return value
            return confirmMeshDraft(value, result)
          }, true, scope)
          const remaining = meshDraftForRuntime(useAppStore.getState().meshSettingsDrafts, result.owner.runtimeId, scope)
          if (!join && (result.operation.revision !== result.revision || remaining && remaining.baseline.revision !== result.revision)) setNewer(result)
          if (held.pending.deviceRevocationKey) recordRemoval(held.pending.deviceRevocationKey, result, result.operation.revision)
          setNotice(held.pending.deviceRevocationKey ? 'Original device revocation saved.' : held.pending.deviceApproval ? 'Original device approval saved.' : 'Original Mesh save confirmed')
        } else setIssue(result.operation === null ? 'The original save is not recorded. Your draft and operation are retained; inspect the original Core before another save.' : 'The original save remains unconfirmed. Its input and operation are retained.')
      } else if (held?.pending) {
        void inspect(held.pending.operationId)
      } else if (!join) {
        const conflict = held && held.baseline.revision !== result.revision
        setNewer(conflict ? result : undefined)
        if (conflict) setIssue('Saved Mesh settings changed. Review the saved version or keep your draft before saving.')
      }
      return true
    } catch (cause) { if (!controller.signal.aborted && epoch === readEpoch.current) setIssue(message(cause)) }
    finally { if (epoch === readEpoch.current) setReading(false) }
  }
  useEffect(() => { if (active) void inspect(); return () => { reader.current?.abort(); setReading(false) } }, [active])
  useEffect(() => {
    if (!active || !settings) return
    const controller = new AbortController()
    void inspectNetwork(controller.signal)
    const timer = setInterval(() => { if (document.visibilityState !== 'hidden') void inspectNetwork(controller.signal) }, 3000)
    return () => { clearInterval(timer); controller.abort() }
  }, [active, settings?.owner.runtimeId, settings?.owner.ownerInstanceId, inspectNetwork])
  const signedRevisionToRead = join && settings && network?.membership && snapshot?.desiredRevision !== settings.revision ? snapshot?.desiredRevision : undefined
  useEffect(() => {
    if (active && signedRevisionToRead) void inspect(undefined, { settingsOnly: true })
  }, [active, signedRevisionToRead])

  function change(patch: Partial<MeshForm>, pairingInput?: string) {
    if (!saved || !form) return
    setNotice('')
    void updateMeshSettingsDraft(saved.owner.runtimeId, value => retainMeshDraft({ ...value, baseline: value?.baseline ?? saved,
      form: { ...(value?.form ?? form), ...patch }, ...(pairingInput !== undefined ? { pairingInput } : {}), ...(value?.pending ? { pending: value.pending } : {}) }), false, draftDomain.current).catch(cause => setIssue(message(cause)))
  }
  async function save(connection?: GuidedMeshSave) {
    const baseline = connection ? settings : saved
    if (!baseline || !settings || !form || savingRequest.current || pending || (!connection && newer) || editIssue) return
    const access = connection && 'access' in connection ? connection.access : undefined
    const device = access?.device
    const revoking = access?.kind === 'revoke' || access?.kind === 'remove-key'
    const guided = connection && 'form' in connection ? connection : undefined
    const scope = draftDomain.current
    let sent = false, savingDraft = false, operationId = ''
    savingRequest.current = true
    setStorageIssue(false)
    setIssue(''); setNotice(''); setSaving(true); reader.current?.abort(); ++readEpoch.current; setReading(false)
    try {
      const latest = device ? await api.mesh.call('settings.mesh.inspect', { ...destination, observationOnly: true },
        { expectedOwner: settings.owner, ...(separateRuntimeId ? { separateRuntimeId } : {}) }) : baseline
      let deviceApproval: MeshDeviceApproval | undefined
      let configuration = latest.configuration
      let submittedForm = guided?.form ?? form
      if (device) {
        if (!configValuesEqual(latest.owner, settings.owner) || latest.configuration.networkId !== device.networkId ||
            latest.configuration.group?.authorityPublicKey !== device.authorityPublicKey || latest.configuration.role === 'disabled')
          throw new Error('The original Mesh network changed.')
        if (latest.operation?.status === 'unknown' || access?.kind === 'remove-key' && latest.revision !== access.device.savedRevision)
          throw new Error('The saved access list changed or a save is unconfirmed. Review the latest keys.')
        const { clientPublicKey } = device
        const { allowedClientKeys } = configuration.endpointAccess
        const alreadyInRequestedState = allowedClientKeys.includes(clientPublicKey) === !revoking
        if (alreadyInRequestedState) {
          if (revoking) {
            savingDraft = true
            await updateMeshSettingsDraft(latest.owner.runtimeId, value => value && retainMeshDraft({ ...value,
              form: removeMeshDeviceKeyFromDraft(value.form, clientPublicKey) }), true, scope)
            savingDraft = false
            recordRemoval(clientPublicKey, latest)
          }
          current.current = latest
          setSettings(latest)
          const held = meshDraftForRuntime(useAppStore.getState().meshSettingsDrafts, latest.owner.runtimeId, scope)
          setNewer(held && held.baseline.revision !== latest.revision ? latest : undefined)
          setNotice(revoking ? 'This device’s access key is absent from the current settings.' : 'This device’s access key is already allowed.')
          if (visible.current) void inspectNetwork()
          return
        }
        // An existing grant is addressed by its saved key. A new grant also needs a current signed device claim.
        if (access?.kind === 'approve') {
          const { authorityPublicKey, peerId, epoch, revision, runtimeId, keyFingerprint } = access.device
          deviceApproval = { authorityPublicKey, peerId, epoch, revision, runtimeId, keyFingerprint }
        }
        configuration = { ...configuration, endpointAccess: { allowedClientKeys: revoking
          ? allowedClientKeys.filter(key => key !== clientPublicKey) : [...allowedClientKeys, clientPublicKey] } }
        submittedForm = meshForm(configuration, latest.identity?.peerId)
      } else configuration = meshConfiguration(submittedForm, latest.configuration, settings.identity ?? undefined)
      const runtimeId = latest.owner.runtimeId
      operationId = mintObjectId()
      savingDraft = true
      await updateMeshSettingsDraft(runtimeId, value => {
        if (value?.pending) throw new Error('A Mesh save is already being checked. Continue with that save first.')
        return { ...value, baseline: value?.baseline ?? latest, form: value?.form ?? (device ? meshForm(latest.configuration, latest.identity?.peerId) : form),
          pending: { operationId, expectedRevision: latest.revision, submitted: configuration, submittedForm, phase: 'in-flight',
            ...(guided?.gatewayCode ? { gatewayCode: guided.gatewayCode } : {}), ...(guided?.peerApproval ? { peerApproval: guided.peerApproval } : {}),
            ...(deviceApproval ? { deviceApproval } : {}), ...(revoking && device ? { deviceRevocationKey: device.clientPublicKey } : {}) } }
      }, true, scope)
      savingDraft = false
      sent = true
      const result = await api.mesh.call('settings.mesh.configure', { ...destination, expectedRevision: latest.revision, operationId, configuration, ...(deviceApproval ? { deviceApproval } : {}) },
        { expectedOwner: settings.owner, ...(separateRuntimeId ? { separateRuntimeId } : {}) })
      if (!configValuesEqual(result.settings.owner, latest.owner)) throw new Error('Mesh save returned another Core. The original request is retained.')
      if (result.diskDurability !== 'confirmed') throw new Error('The original Mesh disk acknowledgement is unknown. Inspect this save before trying again.')
      savingDraft = true
      await updateMeshSettingsDraft(runtimeId, value => {
        if (value?.pending?.operationId !== operationId) return value
        return confirmMeshDraft(value, result.settings)
      }, true, scope)
      savingDraft = false
      current.current = result.settings; setSettings(result.settings)
      if (revoking && device) recordRemoval(device.clientPublicKey, result.settings)
      setNotice(revoking ? 'Device revocation saved.' : device ? 'Device approval saved.' : 'Mesh settings saved')
      const held = meshDraftForRuntime(useAppStore.getState().meshSettingsDrafts, runtimeId, scope)
      setNewer(!join && held && held.baseline.revision !== result.settings.revision ? result.settings : undefined)
      if (visible.current) void inspectNetwork()
    } catch (cause) {
      if (savingDraft) setStorageIssue(true)
      const failure = cause as { code?: string; controlFailure?: { disposition?: string } }
      const notApplied = !sent || failure?.controlFailure?.disposition === 'not_applied'
      if (operationId) await updateMeshSettingsDraft(baseline.owner.runtimeId, value => {
        if (value?.pending?.operationId !== operationId) return value
        if (!notApplied) return { ...value, pending: { ...value.pending, phase: 'unknown' } }
        return retainMeshDraft({ ...value, pending: undefined })
      }, true, scope).catch(() => {})
      const readDevicesAgain = revoking ? 'Read devices again before revoking access.' : 'Read devices again before approving.'
      setIssue(device && notApplied ? `${message(cause)} ${readDevicesAgain}` : message(cause))
      if (visible.current && connection && (!notApplied || failure?.code === 'MESH_REVISION_CHANGED' || access?.kind === 'remove-key' && !sent && !savingDraft)) {
        const read = await inspect(notApplied ? undefined : operationId)
        if (notApplied && read) setNotice(device ? `Settings refreshed. ${readDevicesAgain}` :
          guided?.peerApproval ? 'Settings refreshed. Confirm the device to approve it.' : 'Settings refreshed. Confirm the selected gateway to connect.')
      }
      if (device && notApplied) return 'reread' as const
    } finally { savingRequest.current = false; setSaving(false) }
  }
  async function resolveDraft(keep: boolean) {
    if (!newer) return
    await updateMeshSettingsDraft(newer.owner.runtimeId, value => value && resolveMeshDraft(value, newer, keep), true, draftDomain.current)
    setSettings(newer); setNewer(undefined); setIssue('')
  }
  function approvePeer(code: string, peer: MeshPeerCode) {
    if (!settings) return
    const latest = meshForm(settings.configuration, settings.identity?.peerId)
    const patch = meshPeerFormPatch(latest, code, peer, settings.identity?.peerId, false)
    void save({ form: { ...latest, ...patch }, peerApproval: code })
  }
  const peerCode = settings && settings.configuration.role !== 'disabled' ? meshPeerCode(settings) : null
  const identityRecovery = useLocalRuntimeRecovery(active && !target && !separateRuntimeId && !settings, () => { void inspect() })
  const refresh = () => { if (!settings && !target && !separateRuntimeId) identityRecovery.retry(); void inspect() }
  async function prepareIdentity() {
    if (domain) return
    if (preparing.current) return
    preparing.current = true; setPreparingIdentity(true); setIdentitySetupIssue('')
    try {
      const owner = await api.ui.prepareMeshIdentity(separateRuntimeId)
      if (separateRuntimeId) await inspect()
      else setAuthoredWorkbench({ meshGatewayRuntimeId: owner.runtimeId })
    } catch (cause) { setIdentitySetupIssue(message(cause)) }
    finally { preparing.current = false; setPreparingIdentity(false) }
  }
  const recoveryNotice = identityRecovery.notice?.notice
  useLayoutEffect(() => {
    if (!active || !settings || !operatorRequest) return
    const section = operatorRequest.field === 'mesh-link' ? linkSection.current
      : operatorRequest.field === 'mesh-device-approval' ? approvalSection.current : null
    if (section) {
      if (section instanceof HTMLDetailsElement) { section.open = true; setApprovalOpen(true) }
      else { const details = section.querySelector('details'); if (details) details.open = true }
      section.scrollIntoView?.({ block: 'start' })
      section.querySelector('summary')?.focus({ preventScroll: true })
    }
  }, [active, operatorRequest, Boolean(settings)])
  const conflict = newer ? <div className="mesh-conflict" role="alert"><span>The saved version changed. Your edit is retained.</span><button className="small-button" onClick={() => void resolveDraft(false)}>Use saved</button><button className="small-button" onClick={() => void resolveDraft(true)}>Keep my draft</button></div> : null
  const pendingAction = pending ? <div className="mesh-pending"><button className="small-button" disabled={saving || reading} onClick={() => void inspect(pending.operationId)}>Inspect original save</button><code>{pending.operationId}</code></div> : null
  const diagnoseStorage = storageIssue && issue && onStorageRecovery ? <Button type="button" onClick={onStorageRecovery}>Open Diagnostics &amp; recovery</Button> : null

  if (join) {
    const useOriginalIdentity = () => setAuthoredWorkbench({ meshGatewayRuntimeId: null })
    const manual = joinEntry?.kind === 'group' ? undefined : <MeshGatewayJoin active={active} settings={settings} snapshot={snapshot} networkIssue={networkIssue} peerCode={peerCode}
      issue={issue} draftIssue={editIssue} notice={notice} reading={reading} saving={saving} pending={pending}
      suppliedCode={joinEntry?.input}
      onConnect={(form, gatewayCode) => void save({ form, gatewayCode })} onCheck={refresh} onCheckConnection={inspectNetwork} onInspectPeerDial={inspectPeerDial} onCopy={copy} copyFeedback={copyFeedback}
      onAccess={onAccess} onManage={manage} onDone={onDone} onCheckSave={() => { if (pending) void inspect(pending.operationId) }}
      identityRecovery={identityRecovery} separate={Boolean(separateRuntimeId)} onPrepareIdentity={domain ? undefined : () => void prepareIdentity()}
      preparingIdentity={preparingIdentity} identitySetupIssue={identitySetupIssue}
      onOriginalIdentity={useOriginalIdentity} />
    if (joinEntry && !settings && joinEntry.kind === 'group') return <section className="mesh-network-section" aria-label="Mesh group connection">
      <h3>{joinEntry.domain}</h3>
      <p role="status">{issue || 'Reading network settings…'}</p>
      {issue ? <Button type="button" onClick={refresh}>Read settings again</Button> : null}
    </section>
    if (joinEntry && settings && (joinEntry.kind === 'group' && settings.configuration.role !== 'disabled' && !settings.configuration.group ||
      joinEntry.kind === 'gateway' && settings.configuration.group)) return <section className="mesh-network-section" aria-label="Mesh network setup">
      <h3>{joinEntry.domain}</h3>
      <p role="alert">This network already has a different connection setup.</p>
      {manage ? <Button type="button" onClick={manage}>Manage network</Button> : null}
    </section>
    return <>
      <MeshGroupControls settings={settings} target={target} separateRuntimeId={separateRuntimeId} domain={domain}
        suppliedInvitation={joinEntry?.kind === 'group' ? joinEntry.input : undefined}
        configuration={() => {
          if (!settings || !form) throw new Error('Read the original Mesh configuration before joining.')
          return meshConfiguration(form, settings.configuration, settings.identity ?? undefined)
        }} refresh={refresh}
        joinView={{ active, snapshot, networkIssue, manual, onNetwork: onDone, onDevices: onAccess, onOriginalIdentity: useOriginalIdentity }} />
      {diagnoseStorage}
    </>
  }

  const incoming = active && settings?.configuration.group && settings.configuration.role !== 'disabled' ?
    <MeshIncomingDeviceAccess key={JSON.stringify([settings.owner, reviewFingerprint])} reviewFingerprint={reviewFingerprint}
      settings={settings} snapshot={snapshot} deviceLabel={deviceLabel}
      revokedKey={revokedKey} pendingRevocationKey={pending?.deviceRevocationKey}
      busy={saving || Boolean(pending) || Boolean(editIssue)} inspect={inspectDeviceApprovals} onChange={access => save({ access })} /> : null

  return <div className="mesh-network-settings" data-mesh-settings data-settings-field="mesh-configuration"
    data-settings-editor-state={active && !settings && !issue && !identityRecovery.notice && (operatorRequest?.field === 'mesh-link' || operatorRequest?.field === 'mesh-device-approval') ? 'loading' : undefined}>
    {onShare && (operatorRequest?.field === 'mesh-link' || operatorRequest?.field === 'mesh-device-approval') ? <Button type="button" onClick={onShare}>Back to sharing guide</Button> : null}
    {!identityRecovery.notice ? <header className="mesh-network-heading">
      <div className="mesh-connection-intro"><div><h3>{domain ?? (separateRuntimeId ? 'Separate Mesh identity' : `${deviceLabel}’s network`)}</h3><p>{reviewFingerprint ? `Review access to ${deviceLabel}.` : 'Add a trusted peer or publish a gateway address for other devices.'}</p></div></div>
      {settings || !issue ? <button className="small-button" onClick={refresh} disabled={reading || saving}>{reading ? 'Reading…' : 'Refresh'}</button> : null}
    </header> : null}
    {identityRecovery.notice ? recoveryInNode ? null : <div className="mesh-identity-recovery">
      <ServiceWindowNotice notice={recoveryNotice ?? null}
        actions={<div className="mesh-recovery-actions">
          {onJoin ? <button className="primary-button" type="button" onClick={onJoin}>Open gateway setup</button> : null}
          <button className="small-button" type="button" onClick={identityRecovery.retry} disabled={identityRecovery.restoring}>Reconnect</button>
          {onConnections ? <button className="small-button" type="button" onClick={onConnections}>Open saved connections</button> : null}
        </div>} />
      <details className="mesh-advanced"><summary>Technical details</summary><p>{identityRecovery.notice.detail}</p></details>
    </div>
    : !settings ? <section className="mesh-availability" role={issue ? 'alert' : 'status'}>
      <span className="mesh-section-kicker">{issue ? 'Setup unavailable' : 'Connecting to this Core'}</span>
      <h3>{issue ? 'Couldn’t read Mesh settings.' : 'Reading your network settings…'}</h3>
      <p>{issue ? 'Check this Core’s connection and version, then refresh. Your saved device connections are still available.' : 'You can keep using your saved connections while this Core responds.'}</p>
      <div className="mesh-recovery-actions">{issue ? <button className="primary-button" onClick={separateRuntimeId && onJoin ? onJoin : refresh} disabled={reading}>{reading ? 'Reading…' : separateRuntimeId && onJoin ? 'Check Mesh identity' : 'Refresh Mesh'}</button> : null}{onConnections ? <button className="small-button" onClick={onConnections}>Open saved connections</button> : null}</div>
      {issue ? <details className="mesh-advanced"><summary>Technical details</summary><p>{issue}</p>{networkIssue ? <p>Network observation: {networkIssue}</p> : null}</details> : null}
    </section> : null}
    {!reviewFingerprint && snapshot ? <div className="mesh-network-status" role="status"><strong>{networkIssue ? 'Last confirmed · ' : ''}{snapshot.source === 'static' ? 'Startup configuration active' : snapshot.apply.state === 'active' ? 'Mesh active' : snapshot.apply.state === 'disabled' ? 'Mesh disabled' : snapshot.apply.state === 'starting' ? 'Applying settings…' : 'Mesh apply unavailable'}</strong>{network ? <span>{network.peers.filter(peer => peer.state === 'connected').length} authenticated peer{network.peers.filter(peer => peer.state === 'connected').length === 1 ? '' : 's'} · {network.routes.length} known route{network.routes.length === 1 ? '' : 's'}</span> : null}{snapshot.gateway.state === 'listening' ? <span>Listening on {snapshot.gateway.listener?.host}:{snapshot.gateway.listener?.port}</span> : null}{snapshot.apply.issue ? <span className="settings-inline-error">{snapshot.apply.issue.message}</span> : null}{snapshot.activeRevision && snapshot.desiredRevision !== snapshot.activeRevision ? <span>Saved settings differ from the active network.</span> : null}</div> : null}
    {networkIssue && (settings || snapshot) ? <div className="mesh-network-note" role="status"><strong>Network observation unavailable.</strong><p>{snapshot ? 'The last confirmed view is retained. Refresh to check again.' : 'Current connections haven’t been confirmed. Refresh to check again.'}</p><details className="mesh-advanced"><summary>Technical details</summary><p>{networkIssue}</p></details></div> : null}
    {form && saved ? <>
      {snapshot?.source === 'static' ? <p className="mesh-network-note">A startup gateway configuration is active. Saving these complete Mesh settings replaces that configuration and its publisher admissions; the original file is kept.</p> : null}
      {editIssue ? <p role="alert" className="settings-inline-error">{editIssue}</p> : reviewFingerprint ?
        <section className="mesh-network-section mesh-device-access" aria-label="Review device access">
          {incoming ?? <p role="status">Device access is unavailable on this network.</p>}
        </section> : <section className="mesh-network-section">
        <header><h4>Network participation</h4>{form.role !== 'disabled' ? <button className="small-button" onClick={() => change({ role: 'disabled' })}>Leave network</button> : null}</header>
        <div className="mesh-task-options" data-guided={onJoin ? true : undefined} role="group" aria-label="Network participation">
          {!target && onJoin ? null : <button type="button" aria-pressed={form.role !== 'disabled'} onClick={() => { change({ role: form.role === 'gateway' ? 'gateway' : 'participant' }); pairingField.current?.focus() }}><span className="mesh-task-label"><strong>Connect this device upstream</strong><span aria-hidden="true">→</span></span><span>This device can join using an outbound connection.</span></button>}
          {!onJoin || form.role !== 'gateway' ? <button type="button" aria-pressed={form.role === 'gateway'} onClick={() => change({ role: 'gateway' })}><span className="mesh-task-label"><strong>Provide a gateway</strong><span aria-hidden="true">{form.role === 'gateway' ? '✓' : '↗'}</span></span><span>Let devices connect here, including while this device uses an upstream gateway.</span></button> : null}
        </div>
        {!target && onJoin ? <div className="mesh-code-action"><Button type="button" onClick={onJoin}>Connect to an existing gateway</Button></div> : null}
        <MeshPeerPairing input={edit?.pairingInput ?? ''} form={form} ownPeerId={settings?.identity?.peerId} inputRef={pairingField} allowNewNetwork={!domain && saved.configuration.role === 'disabled' && form.networkId === saved.configuration.networkId}
          onInput={value => change({}, value)} onAdd={patch => change(patch, '')}
          onApprove={settings?.configuration.role === 'gateway' && snapshot?.source === 'managed' ? approvePeer : undefined} busy={saving || Boolean(pending)} />
        {pending?.peerApproval ? pendingAction : null}
        <div className="mesh-code-action">{peerCode ? <><button className="small-button" onClick={() => void copy(peerCode)}>Copy saved connection code</button><span className="field-hint">{dirty ? 'Save changes before sharing the updated code.' : 'Exchange codes with the other device. Each device adds its peer and saves.'}</span></> : <p className="field-hint">Add the peer and save. Then copy this device’s code back to its operator.</p>}</div>
        <details className="mesh-advanced"><summary>Network name and peer codes{form.peers.trim() ? ` · ${form.peers.trim().split(/\s+/u).length} saved or pending` : ''}</summary>
          <label className="mesh-form-field"><span>Network name</span><TextInput aria-label="Mesh network" value={form.networkId} readOnly={Boolean(domain)} onChange={event => change({ networkId: event.target.value })} /></label>
          <label className="mesh-form-field"><span>Trusted peer codes</span><Textarea aria-label="Mesh peer codes" value={form.peers} onChange={event => change({ peers: event.target.value })} rows={3} /></label>
        </details>
        {form.role === 'gateway' ? <div className="mesh-gateway-fields"><header><h4>Gateway address</h4><p className="field-hint">Use an address the other devices can reach, such as an internal IP or hostname.</p></header><label className="mesh-toggle"><Switch aria-label="Own Mesh listener" checked={form.listen} onChange={event => change({ listen: event.target.checked })} /><span>Listen on a dedicated address</span></label>{form.listen ? <div className="mesh-form-grid"><label><span>Listen address</span><TextInput aria-label="Mesh listen address" value={form.host} onChange={event => change({ host: event.target.value })} /></label><label><span>Port</span><TextInput aria-label="Mesh listen port" value={form.port} inputMode="numeric" onChange={event => change({ port: event.target.value })} /></label></div> : <p className="field-hint">Enable a dedicated listener, or use this Core’s existing HTTP listener.</p>}<label className="mesh-form-field"><span>Address to share with other devices</span><Textarea aria-label="Mesh published origins" value={form.ingress} onChange={event => change({ ingress: event.target.value })} rows={2} placeholder="http://your-gateway:8444" /></label><p className="field-hint">Other devices use this address to connect.</p><button className="small-button" onClick={() => change({ role: 'participant' })}>Stop providing a gateway</button><p className="field-hint">Saving this change removes the listener and shared addresses. Outbound connections remain available.</p></div> : null}
        <details ref={approvalSection} className="mesh-advanced mesh-device-access" data-settings-field="mesh-device-approval" onToggle={event => setApprovalOpen(event.currentTarget.open)}><summary>Device access to this Core</summary>
          <p className="field-hint">Joining a network connects peers. Access to this Core is granted separately.</p>
          {approvalOpen && incoming}
          {active && approvalOpen && settings && settings.configuration.role !== 'disabled' &&
            <MeshSavedAccessKeys key={JSON.stringify([settings.owner, settings.revision])} settings={settings} snapshot={networkIssue ? undefined : snapshot}
              local={!target && !separateRuntimeId} pendingKey={pending?.deviceRevocationKey} removedKey={revokedKey}
              busy={saving || Boolean(pending) || Boolean(editIssue)}
              onRemove={clientPublicKey => save({ access: { kind: 'remove-key', device: { clientPublicKey, savedRevision: settings.revision,
                networkId: settings.configuration.networkId, authorityPublicKey: settings.configuration.group?.authorityPublicKey } } })} />}
          <details className="mesh-advanced"><summary>Manual access keys</summary>
            <label className="mesh-form-field"><span>Allowed device public keys</span><Textarea aria-label="Mesh device public keys" value={form.clientKeys} onChange={event => change({ clientKeys: event.target.value })} rows={3} placeholder="One public key per line" /></label>
            <p className="field-hint">Add or remove a public key on its own line, then save Mesh settings to apply the edit. A device can copy its key from its access link.</p>
          </details>
        </details>
        <details className="mesh-advanced"><summary>Advanced network settings</summary><div className="mesh-form-grid"><label><span>TLS key file</span><TextInput aria-label="Mesh TLS key path" value={form.keyPath} onChange={event => change({ keyPath: event.target.value })} /></label><label><span>TLS certificate file</span><TextInput aria-label="Mesh TLS certificate path" value={form.certPath} onChange={event => change({ certPath: event.target.value })} /></label></div><label className="mesh-form-field"><span>Additional publisher grants</span><Textarea aria-label="Mesh publisher grants" value={form.publishers} onChange={event => change({ publishers: event.target.value })} rows={3} /></label><p className="field-hint">Server IDs and token hashes for separately hosted publishers. Host deployments connect their own endpoint automatically.</p><code>{settings?.identity?.peerId ?? 'Network identity not created'}</code></details>
      </section>}
      {conflict}
      {reviewFingerprint ? <>
        {issue ? <p role="alert" className="settings-inline-error">{issue}</p> : null}
        {manage ? <div><Button type="button" onClick={manage}>Full network settings</Button></div> : null}
      </> : <SettingsSaveBar save={{ state: issue || editIssue ? 'error' : saving ? 'saving' : notice ? 'saved' : 'idle', error: issue || editIssue, saving }} dirty={dirty || Boolean(pending)} label="Save Mesh settings" scopeLabel="Mesh" onSave={() => void save()} blocked={pending ? 'Inspect the original save first' : newer ? 'Review the current saved version' : editIssue || undefined} />}
      {diagnoseStorage}
      {reviewFingerprint || !pending?.peerApproval ? pendingAction : null}
      {notice ? <p role="status" className="mesh-network-notice">{notice}</p> : null}
    </> : null}
    {!reviewFingerprint && settings && form && (settings.configuration.role === 'disabled' || settings.configuration.group) ?
      <MeshGroupControls settings={settings} target={target} separateRuntimeId={separateRuntimeId} domain={domain}
        configuration={() => meshConfiguration(form, settings.configuration, settings.identity ?? undefined)} refresh={refresh} /> : null}
    {!reviewFingerprint && settings && form && saved ? <div ref={linkSection} className="mesh-settings-share"><MeshAccessLinks active={active} target={target} separateRuntimeId={separateRuntimeId} domain={domain} deviceLabel={deviceLabel} snapshot={snapshot} offerText={originalOffer} copy={copy}
      onInput={text => { void updateMeshSettingsDraft(saved.owner.runtimeId, value => retainMeshDraft({ ...value, baseline: value?.baseline ?? saved,
        form: value?.form ?? form, linkInput: text }), false, draftDomain.current).catch(cause => setIssue(message(cause))) }} /></div> : null}
    {copyFeedback ? <p role="status" className="mesh-copy-feedback">{copyFeedback}</p> : null}
  </div>
}
