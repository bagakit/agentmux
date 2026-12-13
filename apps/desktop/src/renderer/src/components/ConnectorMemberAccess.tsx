import { Button } from '@agentmux/client-ui/components/Button'
import { ConnectorIdentityField, ConnectorProfileUpdates } from './ConnectorEntityIdentity'
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { TextInput } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { canChangeRoomAccess, sameConnectionApplication, channelMetadataSubjectKey, type ConnectionActor, type ConnectionGrant, type ConnectionMemberAccess, type RoomBinding, type RoomBindingInheritInput } from '@agentmux/core/connections'
import type { ConnectorRoomIntent } from '../lib/connector-room-intent'
import { memberLabels, memberRequestsByKey, memberStatus, connectorMemberBaselineCurrent, connectorMemberDirty, connectorMemberKey, editConnectorMemberDraft, savedMemberCapabilities, type ConnectorMemberDrafts } from '../lib/connector-member-draft'
import type { useConnectorRoomFacts } from './ConnectorRoomSelection'
import { ConnectorMemberRow, capabilitySummary } from './ConnectorMemberRow'
import { ConnectorMemberChoices } from './ConnectorMemberChoices'
import type { ConnectionHostingTarget } from '../../../shared/contracts'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../lib/api'

const AccessIcon = semanticIconComponent('status.permission')
type MemberIntent = Extract<ConnectorRoomIntent, { method: 'connection.grant' | 'connection.binding.member.inherit' }>
type ApplicationPreview = NonNullable<RoomBindingInheritInput['expectedApplication']>
export type MemberEdit = { source: 'room'; inheritanceId?: string | undefined } | { source: 'application'; preview: ApplicationPreview }
export type ConnectorMemberRequest = { previewChanged?: boolean; intent: MemberIntent; state: 'not-dispatched' | 'unconfirmed' | 'applied' | 'refused' }
type Props = {
  heading?: boolean
  hostingTarget: ConnectionHostingTarget
  binding: RoomBinding
  facts: ReturnType<typeof useConnectorRoomFacts>
  grants: ConnectionGrant[] | null
  access: ConnectionMemberAccess[] | null
  defaultsUnknown: boolean
  refreshAccess(): void
  creator: { idType: string; userId: string } | null
  drafts: ConnectorMemberDrafts
  changeDrafts: Dispatch<SetStateAction<ConnectorMemberDrafts>>
  account: { idType: string; userId: string; change(idType: string, userId: string): void }
  requests: ConnectorMemberRequest[]
  flights: Map<string, 'checking' | 'saving'>
  save(actor: ConnectionActor, capabilities: ConnectionGrant['capabilities'], baseline: ConnectionGrant | null, edit: MemberEdit): void
  inspect(intent: MemberIntent): void
  resume(intent: MemberIntent): void
  review(actor: ConnectionActor, draftKey: string, refused?: MemberIntent): void
}

type InheritancePreview = { expected: ApplicationPreview; capabilities: ConnectionGrant['capabilities'] }

/** Read only this member, on demand. The inherited rule itself stays with the bot. */
function BotInheritance({ binding, hostingTarget, actor, name, continuing, changed, save }: Pick<Props, 'binding' | 'hostingTarget'> & {
  actor: ConnectionActor; name: string; continuing: boolean; changed: boolean; save?: ((expected: ApplicationPreview) => void) | undefined
}) {
  const [preview, setPreview] = useState<InheritancePreview>()
  const [checking, setChecking] = useState(true)
  const [issue, setIssue] = useState('')
  const generation = useRef(0)
  async function check() {
    const token = ++generation.current
    setChecking(true)
    setIssue('')
    try {
      const result = await api.connections.call('connection.application.access.get', { connectionId: binding.connectionId, actor }, hostingTarget)
      if (generation.current !== token) return
      const grant = result.grants[0]
      if (result.connectionId !== binding.connectionId || !sameConnectionApplication(result.application, actor.application) ||
          result.grants.length > 1 || grant && (!sameConnectionApplication(grant.actor.application, actor.application) ||
            grant.actor.userId !== actor.userId || grant.actor.idType !== actor.idType)) {
        throw new Error('The bot or member could not be verified.')
      }
      setPreview({ expected: { connectionRevision: result.connectionRevision, grant: grant ? { grantId: grant.grantId, revision: grant.revision } : null },
        capabilities: savedMemberCapabilities(grant) })
    } catch (error) {
      if (generation.current === token) { setPreview(undefined); setIssue(presentError(error)) }
    } finally { if (generation.current === token) setChecking(false) }
  }
  // The parent keys this editor by hosting owner, binding revision and member.
  useEffect(() => { void check(); return () => { generation.current++ } }, [])
  return <>
    <p className="agent-connector-note">{continuing
      ? 'Continuing the original change will apply these bot settings and follow future changes.'
      : 'Bot settings will apply after Save and follow future changes.'}</p>
    {preview && changed ? <p role="status">Bot settings changed. Review the new access before saving.</p> : null}
    {preview ? <ConnectorMemberChoices name={name} value={preview.capabilities} scope="group" disabled /> : null}
    {checking ? <p role="status">Checking bot settings…</p> : null}
    {issue ? <p role="status" className="agent-connector-note">{issue}</p> : null}
    {!preview && !checking ? <Button onClick={() => void check()}>Check bot settings</Button> : null}
    {preview && save ? <div className="connector-member-row__actions">
      <button type="button" className="primary-button" data-member-save disabled={checking}
        onClick={() => save(preview.expected)}>{continuing ? 'Continue original change' : 'Save bot inheritance'}</button>
    </div> : null}
  </>
}

/** Native membership is an observation; the Host alone resolves inherited/effective access. */
export function ConnectorMemberAccess(props: Props) {
  const { binding, grants, access, drafts, facts } = props
  const actor = (idType: string, userId: string): ConnectionActor => ({ application: binding.application, idType, userId })
  const sameApplication = (value: ConnectionActor) => sameConnectionApplication(value.application, binding.application)
  const keyFor = (value: ConnectionActor) => connectorMemberKey(binding, value)
  const observations = new Map(access?.map(item => [keyFor(item.actor), item]))
  const savedGrants = new Map(grants?.map(item => [keyFor(item.actor), item]))
  const byActor = memberRequestsByKey(props.requests, request => keyFor(request.intent.input.actor))
  const observation = (value: ConnectionActor): ConnectionMemberAccess | undefined => access === null ? undefined :
    observations.get(keyFor(value)) ?? { actor: value, local: { kind: 'none', previousDecision: false }, effective: null }
  const localGrant = (value: ConnectionActor, observed = observation(value)) => observed
    ? observed.local.kind === 'none' ? null : observed.local.grant : savedGrants.get(keyFor(value))
  useEffect(() => {
    if (!props.creator || access === null || props.defaultsUnknown) return
    const value = actor(props.creator.idType, props.creator.userId), key = connectorMemberKey(binding, value), original = observation(value)
    if (!original || original.local.kind !== 'none' || original.local.previousDecision || original.effective || drafts[key] || props.requests.some(request => sameConnectionApplication(request.intent.input.actor.application, value.application) && request.intent.input.actor.idType === value.idType && request.intent.input.actor.userId === value.userId)) return
    props.changeDrafts(previous => previous[key] ? previous : editConnectorMemberDraft(previous, binding, value, null, ['input', 'answer', 'permission'], 'room'))
  }, [binding, props.creator, props.defaultsUnknown, access, drafts, props.requests])
  const rows = new Map<string, { actor: ConnectionActor; name: string; observed: boolean }>()
  function include(value: ConnectionActor, name = value.userId, observed = false) {
    if (!sameApplication(value)) return
    const key = JSON.stringify([value.idType, value.userId]), previous = rows.get(key)
    const profile = facts.profiles.get(channelMetadataSubjectKey({ kind: 'actor', actor: value }))?.observation?.profile
    rows.set(key, { actor: value, name: previous?.observed ? previous.name : profile?.name ?? name, observed: observed || previous?.observed || false })
  }
  for (const member of facts.people?.members ?? []) include(actor(member.idType, member.userId), member.name ?? member.userId, true)
  for (const grant of grants ?? []) include(grant.actor)
  for (const item of access ?? []) include(item.actor)
  for (const draft of Object.values(drafts)) if (draft.bindingId === binding.bindingId && draft.bindingRevision === binding.revision) include(draft.actor)
  for (const request of props.requests) include(request.intent.input.actor)
  if (props.creator) include(actor(props.creator.idType, props.creator.userId))
  if (props.account.idType && props.account.userId) include(actor(props.account.idType, props.account.userId))
  const earlier = Object.entries(drafts).filter(([, draft]) => draft.bindingId === binding.bindingId && draft.bindingRevision !== binding.revision && sameApplication(draft.actor))
  const displayName = memberLabels(rows.values())
  function discard(key: string) { props.changeDrafts(current => { const next = { ...current }; delete next[key]; return next }) }

  return <section className="agent-connector-section connector-member-access" aria-label="Member access" data-connection-section="members" data-member-access tabIndex={-1}>
    <div className="agent-connector-section-title">{props.heading !== false ? <h3><AccessIcon size={16} />Member access</h3> : <span className="agent-connector-note">Saved access for this group</span>}<button className="agent-connector-text-action" disabled={facts.pending} onClick={() => { props.refreshAccess(); void facts.refresh() }}>Refresh members</button></div>
    {binding.state === 'paused' ? <p className="agent-connector-note" role="status">Sharing is paused. You can reduce or revoke access. Resume sharing to add access or inherit bot settings.</p> : null}
    {props.defaultsUnknown && <p className="agent-connector-note" role="status">Bot defaults unavailable. Saved group choices still apply. Refresh members to check inherited access.</p>}
    {access === null ? <p className="agent-connector-note" role="status">The access source is not confirmed. Last confirmed local choices and your edits are kept; review current access before changing the source.</p> : null}
    {facts.people?.observation.state !== 'ready' || facts.issue ? <p className="agent-connector-note">Group membership could not be fully checked. Saved access and exact accounts remain available.</p> : null}
    {!rows.size ? <p className="agent-connector-note">No members are confirmed in this reading. Refresh or enter an exact account below.</p> : null}
    <ConnectorProfileUpdates reads={facts.profiles} />
    <div className="connector-member-list">{[...rows.values()].map(row => {
      const profileRead = facts.profiles.get(channelMetadataSubjectKey({ kind: 'actor', actor: row.actor })), profile = profileRead?.observation?.profile
      const key = connectorMemberKey(binding, row.actor), draft = drafts[key], dirty = !!draft && connectorMemberDirty(draft)
      const observed = observation(row.actor), grant = localGrant(row.actor, observed)
      const inheritanceId = observed?.local.kind === 'none' ? observed.local.inheritanceId : undefined
      const unknown = props.defaultsUnknown && observed?.local.kind === 'none'
      const originalSource = observed ? observed.local.kind === 'none' ? 'application' : 'room' : grant ? 'room' : ''
      const desiredSource = draft?.source ?? (draft ? 'room' : originalSource)
      const inheriting = desiredSource === 'application' && originalSource === 'room'
      const confirmed = observed ? observed.effective?.state === 'active' ? observed.effective.capabilities : [] : savedMemberCapabilities(grant)
      // An inherited rule can change after Discard. Start the next edit from the current observation.
      const desired = desiredSource === 'application' ? confirmed : draft?.capabilities ?? savedMemberCapabilities(grant)
      const requests = byActor.get(key) ?? []
      const pending = requests.find(value => value.state !== 'applied' && value.state !== 'refused')
      const refusals = requests.filter(value => {
        if (value.state !== 'refused') return false
        const ref = value.intent.method === 'connection.grant' ? { grantId: value.intent.input.grantId, revision: value.intent.input.expectedRevision } : value.intent.input.expectedGrant
        return grant ? ref.grantId === grant.grantId && ref.revision === grant.revision : ref.revision === null
      })
      const changedPreview = refusals.filter(value => value.previewChanged).at(-1)
      const refused = refusals.find(value => !value.previewChanged)
      const reviewRequired = refusals.some(value => !value.previewChanged && !draft?.reviewedOperations?.includes(value.intent.input.operationId))
      const busy = props.flights.has(key), baselineCurrent = !!draft && !reviewRequired && connectorMemberBaselineCurrent(draft, grant, inheritanceId)
      const needsReview = !!draft && !baselineCurrent
      const resumeInheritance = pending?.state === 'not-dispatched' && pending.intent.method === 'connection.binding.member.inherit'
        && canChangeRoomAccess(binding, grant, 'inherit') ? pending.intent : null
      const canSave = dirty && !pending && baselineCurrent &&
        canChangeRoomAccess(binding, grant, inheriting ? 'inherit' : desired.length ? desired : 'revoke')
      const canContinue = pending?.state === 'not-dispatched' && pending.intent.method === 'connection.grant' &&
        canChangeRoomAccess(binding, grant, pending.intent.input.state === 'revoked' ? 'revoke' : pending.intent.input.capabilities)
      const unresolved = dirty || needsReview || !!pending || reviewRequired || busy
      const accessSummary = unknown ? 'Inherited access unconfirmed' : observed ? (unresolved ? 'Current · ' : '') + capabilitySummary(confirmed)
        : grant ? 'Last confirmed local access · ' + capabilitySummary(confirmed) : 'Access unconfirmed'
      const status = memberStatus(props.flights.get(key), pending?.state, needsReview, dirty, 'Unsaved changes')
        ?? (observed?.local.kind === 'review-required' ? 'Review required' : undefined)
      const state = pending ? 'pending' : binding.state === 'paused' ? 'paused' : dirty || needsReview ? 'dirty' : unknown ? 'unconfirmed' : observed || grant ? 'saved' : 'unconfirmed'
      const change = (capability: ConnectionGrant['capabilities'][number], enabled: boolean) => props.changeDrafts(previous => editConnectorMemberDraft(previous, binding, row.actor, observed?.local.kind === 'review-required' && !previous[key] ? undefined : grant, enabled ? [...desired, capability] : desired.filter(value => value !== capability), 'room', inheritanceId))
      const changeSource = (source: 'room' | 'application') => props.changeDrafts(previous => editConnectorMemberDraft(previous, binding, row.actor, observed?.local.kind === 'review-required' && !previous[key] ? undefined : grant, source === 'room' && inheriting ? draft?.capabilities ?? savedMemberCapabilities(grant) : desired, source, inheritanceId))
      const identityKey = JSON.stringify([facts.identity, key])
      const label = displayName(row.name, row.actor)
      return <ConnectorMemberRow key={identityKey} identityKey={identityKey} scope="group" actor={row.actor}
        name={row.name !== row.actor.userId ? row.name : profile?.name} label={label}
        avatarUrl={profile?.avatarUrl} profileRead={profileRead} offPage={!row.observed}
        creator={props.creator?.idType === row.actor.idType && props.creator.userId === row.actor.userId}
        state={state} summary={accessSummary} status={status} needsAttention={unresolved}>
        <label className="connector-member-row__source">Access source<select aria-label={`Access source for ${label}`} value={desiredSource} onChange={event => changeSource(event.target.value as 'room' | 'application')}><option value="" disabled>Source unconfirmed</option><option value="application">Bot defaults</option><option value="room">Only this group</option></select></label>
        {!inheriting ? <>
          {unknown && desiredSource === 'application' ? <p className="agent-connector-note">To set a local rule, choose Only this group.</p> :
            <ConnectorMemberChoices name={label} value={desired} change={change} scope="group" />}
          {desiredSource === 'room' && !desired.length && <p className="agent-connector-note">No access in this group, even if the bot allows it.</p>}
        </> : null}
        {inheriting || resumeInheritance ? <BotInheritance
          key={JSON.stringify([props.hostingTarget, key, grant?.grantId, grant?.revision, resumeInheritance?.input.operationId, changedPreview?.intent.input.operationId])}
          hostingTarget={props.hostingTarget} binding={binding} actor={row.actor} name={label} continuing={!!resumeInheritance} changed={!!changedPreview}
          save={busy ? undefined : resumeInheritance ? preview => props.resume({ ...resumeInheritance, input: { ...resumeInheritance.input, expectedApplication: preview } })
            : canSave && grant ? preview => props.save(row.actor, [], grant, { source: 'application', preview }) : undefined} /> : null}
        {observed?.local.kind === 'review-required' ? <p className="agent-connector-note">The original group decision needs a current review. Its saved choices do not grant access until you explicitly save or inherit.</p> : null}
        {pending ? <p className="agent-connector-note">Original request: {pending.intent.method === 'connection.grant' ? capabilitySummary(pending.intent.input.capabilities) : 'Use bot settings'}. The controls above remain your editable draft.</p> : null}
        {refused ? <p className="agent-connector-note">{reviewRequired ? 'An earlier change was refused. Review current access to correct your changes.' : 'The original refusal is kept. Your revised choices are not saved yet.'}</p> : null}
        <div className="connector-member-row__actions">
          {pending ? <button className="small-button" data-member-inspect disabled={busy} onClick={() => props.inspect(pending.intent)}>Check original result</button> : null}
          {canContinue ? <button className="small-button" disabled={busy} onClick={() => props.resume(pending.intent)}>Continue original change</button> : null}
          {!inheriting && canSave ? <button className="primary-button" data-member-save disabled={busy} onClick={() => props.save(row.actor, draft!.capabilities, draft!.baseline === 'unconfirmed' ? null : draft!.baseline, { source: 'room', inheritanceId: draft!.inheritanceId })}>Save for this group</button> : null}
          {needsReview || refused && reviewRequired ? <button className="small-button" data-member-review disabled={busy} onClick={() => props.review(row.actor, key, refused?.intent)}>Review current access</button> : null}
          {dirty || needsReview ? <button className="agent-connector-text-action" disabled={busy} onClick={() => props.changeDrafts(previous => ({ ...previous, [key]: { bindingId: binding.bindingId, bindingRevision: binding.revision, actor: row.actor, baseline: grant === undefined ? 'unconfirmed' : grant, ...(inheritanceId ? { inheritanceId } : {}), source: originalSource === 'room' ? 'room' : 'application', capabilities: originalSource === 'room' ? savedMemberCapabilities(grant) : confirmed } }))}>Discard changes</button> : null}
          {refused ? <button className="agent-connector-text-action" disabled={busy} onClick={() => props.inspect(refused.intent)}>View refused result</button> : null}
        </div>
        {requests.length ? <details className="agent-connector-disclosure"><summary>Original change receipts</summary>{requests.map(request => <div key={request.intent.input.operationId} className="agent-connector-fields"><code>{request.intent.input.operationId}</code><small>{request.state} · Group revision {request.intent.input.expectedBindingRevision}</small></div>)}</details> : null}
      </ConnectorMemberRow>
    })}</div>
    {facts.people?.next ? <button className="agent-connector-text-action" disabled={facts.pending} onClick={() => void facts.refresh(facts.people!.next!)}>More members</button> : null}
    <details className="agent-connector-disclosure"><summary>Exact account details</summary><div className="agent-connector-fields"><label className="agent-connector-field">Member ID type<TextInput aria-label="Member access ID type" value={props.account.idType} onChange={event => props.account.change(event.target.value, props.account.userId)} /></label><label className="agent-connector-field">Member ID<TextInput aria-label="Member access ID" value={props.account.userId} onChange={event => props.account.change(props.account.idType, event.target.value)} /></label></div></details>
    {earlier.length ? <div className="connector-member-earlier"><h4>Earlier unsaved member changes</h4>{earlier.map(([key, draft]) => <div key={key} className="connector-member-row" data-member-earlier={key}><strong>{displayName(rows.get(JSON.stringify([draft.actor.idType, draft.actor.userId]))?.name ?? draft.actor.userId, draft.actor)}</strong><p className="agent-connector-note">Saved settings changed. Original group revision {draft.bindingRevision}: {draft.source === 'application' ? 'Use bot settings' : capabilitySummary(draft.capabilities)}. Review current access before applying these choices.</p><details className="agent-connector-disclosure"><summary>Account details</summary><ConnectorIdentityField identityKey={key} label={draft.actor.idType} value={draft.actor.userId} /></details><div className="connector-member-row__actions"><button className="small-button" disabled={props.flights.has(connectorMemberKey(binding, draft.actor))} onClick={() => props.review(draft.actor, key)}>Review current access</button><button className="agent-connector-text-action" onClick={() => discard(key)}>Discard changes</button></div></div>)}</div> : null}
  </section>
}
