import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { AgentMuxRpcParams, SpaceAuthorityRef } from '@agentmux/core'
import type { HostRouteChoice } from '@agentmux/core/host-route'
import { linkedMoteGroupMemberId, type MoteGroupMember } from '@agentmux/core/mote/group'
import type { MoteGroupCandidate } from './MoteGroupConversation.js'
import { Button } from './Button.js'
import { Notice } from './feedback/Notice.js'
import { SelectionField } from './SelectionField.js'

type LinkedCandidate = { reference: SpaceAuthorityRef; name: string; baseName: string }
export type MoteGroupLinkedInvites = {
  candidates: readonly LinkedCandidate[]
  readRoutes(signal: AbortSignal): Promise<readonly HostRouteChoice[]>
}
type Invitee = { moteId: string } & ((MoteGroupCandidate & { reference?: never }) | (LinkedCandidate & { target?: never }))
type Selection = Readonly<Record<string, string>>
type Members = AgentMuxRpcParams<'space.mote.group.members.add'>['members']

export function useMoteGroupInviteRoutes(read: MoteGroupLinkedInvites['readRoutes'] | undefined, enabled: boolean) {
  const [readAttempt, setReadAttempt] = useState(0)
  const [observation, setObservation] = useState<{ routes?: readonly HostRouteChoice[]; issue?: string }>({})
  useEffect(() => {
    if (!enabled || !read) return
    const controller = new AbortController()
    void read(controller.signal).then(routes => {
      if (!controller.signal.aborted) setObservation({ routes })
    }, error => {
      if (!controller.signal.aborted) setObservation(previous => ({ ...previous, issue: error instanceof Error ? error.message : String(error) }))
    })
    return () => controller.abort()
  }, [enabled, read, readAttempt])
  const byRuntime = useMemo(() => {
    const result = new Map<string, HostRouteChoice[]>()
    for (const route of observation.routes ?? []) {
      const runtimeId = route.agentTarget.runtimeId, matches = result.get(runtimeId)
      if (matches) matches.push(route)
      else result.set(runtimeId, [route])
    }
    return result
  }, [observation.routes])
  return { byRuntime, observed: observation.routes !== undefined, issue: observation.issue, retry: () => setReadAttempt(previous => previous + 1) }
}

export function MoteGroupInvitePicker({ candidates, linked, active, value, onChange, disabled, renderAvatar, onInvite }: {
  candidates: readonly MoteGroupCandidate[]; linked?: MoteGroupLinkedInvites | undefined; active: readonly MoteGroupMember[]
  value: Selection; onChange(value: Selection): void; disabled: boolean; renderAvatar(invitee: Invitee): ReactNode; onInvite(members: Members): void
}) {
  const [open, setOpen] = useState(false)
  const activeIds = new Set(active.map(member => member.moteId))
  const available: Invitee[] = [...candidates.map(candidate => ({ ...candidate, moteId: candidate.target.spaceId })),
    ...(linked?.candidates ?? []).map(candidate => ({ ...candidate, moteId: linkedMoteGroupMemberId(candidate.reference) }))]
    .filter(candidate => !activeIds.has(candidate.moteId))
  const hasLinked = available.some(candidate => candidate.reference)
  const discovery = useMoteGroupInviteRoutes(linked?.readRoutes, open && hasLinked)
  const rows = available.map(candidate => {
    const routes = candidate.reference ? discovery.byRuntime.get(candidate.reference.runtimeId) ?? [] : []
    const route = routes.length === 1 ? routes[0] : routes.find(item => item.id === value[candidate.moteId])
    return { candidate, routes, route, selected: Object.hasOwn(value, candidate.moteId) }
  })
  const selected = rows.filter(row => row.selected)
  const members = selected.flatMap(({ candidate, route }): Members => candidate.reference
    ? route ? [{ reference: candidate.reference, routeId: route.id }] : [] : [candidate.target])
  function select(candidate: Invitee, checked: boolean) {
    const next = { ...value }
    if (checked) next[candidate.moteId] = ''
    else delete next[candidate.moteId]
    onChange(next)
  }
  if (!available.length) return null
  return <details className="mote-group-settings__invite" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><span>邀请 Mote</span><span className="mote-group-settings__invite-count">{available.length} 位可选</span></summary>
    {open ? <>
      {discovery.issue && hasLinked ? <Notice density="compact" tone="warning" messageRole="status"
        actions={<Button onClick={discovery.retry}>重读 Base 路由</Button>}>{discovery.issue}</Notice> : null}
      <div className="mote-group-settings__invite-options">{rows.map(({ candidate, routes, route, selected: checked }) => <div key={candidate.moteId} className="mote-group-settings__invite-option">
        <label data-selected={checked || undefined}>
          <input type="checkbox" disabled={disabled} checked={checked} onChange={event => select(candidate, event.target.checked)} />
          {renderAvatar(candidate)}
          <span>{candidate.name}{candidate.reference ? <small>Base · {candidate.baseName}</small> : null}</span>
        </label>
        {checked && candidate.reference ? routes.length > 1 ? <SelectionField label={`${candidate.name} 的邀请路由`} value={route?.id ?? null}
          missingOptionLabel="选择已保存路由" disabled={disabled} options={routes.map(item => ({ value: item.id, label: item.id }))}
          onValueChange={routeId => onChange({ ...value, [candidate.moteId]: routeId })} />
          : routes.length === 0 ? <small role="status">{discovery.observed ? '群 Base 没有通往该设备的已保存路由。'
            : discovery.issue ? '邀请路由待确认。' : '正在读取邀请路由…'}</small> : null : null}
      </div>)}</div>
      <div className="mote-group-settings__invite-footer">
        <span aria-live="polite">{selected.length ? `已选 ${selected.length} 位` : '选择要邀请的 Mote'}</span>
        <Button variant="primary" disabled={disabled || !members.length || members.length !== selected.length}
          onClick={() => onInvite(members)}>邀请成员</Button>
      </div>
    </> : null}
  </details>
}
