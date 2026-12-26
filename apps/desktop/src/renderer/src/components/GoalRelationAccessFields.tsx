import { goalText } from '../lib/goal-text'
import type { GoalRelationAccess, GoalRuntimeAccess, GoalInspectionAccess } from '@agentmux/core/control'
import { demandAgentReferenceKey, type DemandSpaceMemberReference } from '@agentmux/demand/relations'
import { Button } from '@agentmux/client-ui/components/Button'
import type { HostConfig } from '../../../shared/contracts'
import { SelectionField } from './SelectionField'
import { useEffect, useRef, useState } from 'react'
import type { HostRouteChoices } from '@agentmux/core/host-route'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../lib/api'

/** This edit chooses a carrier, never an actor or a grant. Save checks its owner. */
type RelationFields = { purpose?: 'relation'; references: DemandSpaceMemberReference[]; hosts: readonly HostConfig[]; accesses: GoalRelationAccess[]
  disabled: boolean; onChange(value: GoalRelationAccess[]): void }
type InputFields = { purpose: 'input'; reference: DemandSpaceMemberReference; hosts: readonly HostConfig[]; access: GoalInspectionAccess | undefined
  original: boolean; disabled: boolean; onChange(value: GoalInspectionAccess): void }
export function GoalRelationAccessFields(props: RelationFields | InputFields) {
  if (props.purpose === 'input') return <GoalInputConnections {...props} />
  return <GoalRelationshipConnections {...props} />
}
function GoalRelationshipConnections({ references, hosts, accesses, disabled, onChange }: RelationFields) {
  const groups = new Map<string, DemandSpaceMemberReference[]>()
  for (const reference of references) {
    const key = JSON.stringify([reference.source.runtimeId, reference.source.spaceId])
    groups.set(key, [...groups.get(key) ?? [], reference])
  }
  return [...groups].map(([key, members]) => <GoalProjectConnection key={key} members={members} hosts={hosts} accesses={accesses} disabled={disabled} onChange={onChange} />)
}
function GoalProjectConnection({ members, hosts, accesses, disabled, onChange }: {
  members: DemandSpaceMemberReference[]; hosts: readonly HostConfig[]; accesses: GoalRelationAccess[]
  disabled: boolean; onChange(value: GoalRelationAccess[]): void
}) {
    const source = members[0]!.source, keys = new Set(members.map(demandAgentReferenceKey))
    const original = accesses.filter(value => keys.has(demandAgentReferenceKey(value.reference)))
    const retained = new Map(original.map(value => [JSON.stringify(value.access.source), value.access.source]))
    const selected = retained.size === 1 && original.length === members.length ? [...retained.keys()][0]! : ''
    return <><GoalCarrierConnection runtimeId={source.runtimeId} hosts={hosts} values={[...retained.values()]} selected={selected}
      title={goalText('Project connection', '项目连接')} label={goalText(`Project connection for ${source.spaceId}`, `${source.spaceId} 的项目连接`)} routeNoun={goalText('project', '项目')} disabled={disabled}
      empty={retained.size > 1 ? goalText('Review the different retained routes…', '核对已保留的不同路径…') : goalText('Choose a saved device…', '选择已保存的设备…')}
      onChange={value => onChange([...accesses.filter(value => !keys.has(demandAgentReferenceKey(value.reference))), ...members.map(reference => ({ reference,
        access: { ...original.find(value => demandAgentReferenceKey(value.reference) === demandAgentReferenceKey(reference))?.access, source: value } }))])} />
      <details className="goal-team__identity-details"><summary>{goalText('Original project reference', '原项目引用')}</summary><code>{JSON.stringify({ runtimeId: source.runtimeId, spaceId: source.spaceId })}</code></details></>
}
function GoalInputConnections({ reference, hosts, access, original, disabled, onChange }: InputFields) {
  const external = reference.source.admission.kind === 'association'
  return <><GoalCarrierConnection runtimeId={reference.source.runtimeId} hosts={hosts} values={access?.source ? [access.source] : []}
    selected={access?.source ? JSON.stringify(access.source) : ''} title={goalText('Project connection', '项目连接')} label={goalText(`Project connection for ${reference.source.spaceId}`, `${reference.source.spaceId} 的项目连接`)}
    routeNoun={goalText('project', '项目')} empty={goalText('Choose a saved device…', '选择已保存的设备…')} disabled={disabled} input onChange={source => onChange({ ...access, source })} />
    {external || original ? <><GoalCarrierConnection runtimeId={reference.execution.runtimeId} hosts={hosts} values={access?.coordinator ? [access.coordinator] : []}
      selected={access?.coordinator ? JSON.stringify(access.coordinator) : ''} title={goalText('Agent connection', 'Agent 连接')} label={goalText(`Coordinator connection for ${reference.execution.runtimeId}`, `${reference.execution.runtimeId} 的协调器连接`)}
      routeNoun={goalText('Coordinator', '协调器')} empty={goalText('Choose an independent saved device…', '另选一台已保存的设备…')} disabled={disabled} input onChange={coordinator => onChange({ ...access, coordinator })} />
      {!external ? <><small>{goalText('Checking can use the Agent connection; continuing also needs project access.', '核对时可使用 Agent 连接，继续操作还需要项目访问权限。')}</small>
        {access?.coordinator && access.source ? <Button type="button" disabled={disabled} onClick={() => onChange({ source: access.source! })}>{goalText('Use project connection for Check', '使用项目连接核对')}</Button> : null}</> : <small>{goalText('Project access alone cannot control this Agent.', '仅有项目访问权限无法控制此 Agent。')}</small>}</> : null}</>
}
function GoalCarrierConnection({ runtimeId, hosts, values, selected, title, label, routeNoun, empty, disabled, input = false, onChange }: {
  runtimeId: string; hosts: readonly HostConfig[]; values: GoalRuntimeAccess[]; selected: string; title: string; label: string
  routeNoun: string; empty: string; disabled: boolean; input?: boolean; onChange(value: GoalRuntimeAccess): void
}) {
    const choices = new Map<string, { value: GoalRuntimeAccess; label: string }>()
    for (const host of hosts) choices.set(JSON.stringify({ hostId: host.id }), { value: { hostId: host.id }, label: host.label || host.id })
    const retained = new Map(values.map(value => [JSON.stringify(value), value]))
    for (const [id, value] of retained) if (!choices.has(id)) choices.set(id, { value, label: value.via ? goalText(`Saved prefix ${value.via.routeId}`, `已保存的路径前缀 ${value.via.routeId}`) : goalText(`Saved device ${value.hostId}`, `已保存的设备 ${value.hostId}`) })
    const carrier = selected ? choices.get(selected)?.value.hostId : undefined, host = hosts.find(host => host.id === carrier)
    const scope = JSON.stringify([runtimeId, carrier, host])
    const reader = useRef<AbortController | undefined>(undefined), current = useRef(scope); current.current = scope
    const [reading, setReading] = useState(false), [read, setRead] = useState<{ scope: string; result?: HostRouteChoices; issue?: string }>()
    useEffect(() => { setReading(false); return () => reader.current?.abort() }, [scope])
    async function readRoutes() {
      if (!carrier || disabled) return
      reader.current?.abort(); const controller = new AbortController(); reader.current = controller
      setReading(true)
      try {
        const identity = await api.hostRoutes.call({ hostId: carrier, ...(host?.kind === 'ssh' && host.runtimeId ? { expectedRuntimeId: host.runtimeId } : {}) }, 'route.identity', {}, controller.signal)
        controller.signal.throwIfAborted()
        const result = await api.spaceMounts.call('routeChoices', { hostId: carrier, expectedRuntimeId: identity.runtimeId }, controller.signal)
        if (!controller.signal.aborted && current.current === scope) setRead({ scope, result })
      } catch (cause) { if (!controller.signal.aborted && current.current === scope) setRead({ scope, issue: presentError(cause) }) }
      finally { if (!controller.signal.aborted && current.current === scope) setReading(false) }
    }
    const discovery = read?.scope === scope ? read : undefined
    for (const route of discovery?.result?.routes ?? []) {
      if (route.agentTarget.runtimeId !== runtimeId) continue
      const value: GoalRuntimeAccess = { hostId: carrier!, via: { routeId: route.id, adoptedRoute: route.agentTarget.adoptedRoute } }
      choices.set(JSON.stringify(value), { value, label: goalText(`${route.id} · Saved ${routeNoun} route`, `${route.id} · 已保存的${routeNoun}路径`) })
    }
    return <div className="goal-agent-picker__locations"><strong>{title}</strong>
      <SelectionField label={label} value={selected} disabled={disabled}
        options={[{ value: '', label: empty, disabled: true }, ...[...choices].map(([value, item]) => ({ value, label: item.label }))]}
        onValueChange={id => {
          const choice = choices.get(id)
          if (!choice) return
          onChange(choice.value)
        }} />
      <Button type="button" disabled={disabled || !carrier || reading} onClick={() => void readRoutes()}>{reading ? goalText('Reading saved routes…', '正在读取已保存的路径…') : goalText(`Read saved ${routeNoun} routes`, `读取已保存的${routeNoun}路径`)}</Button>
      {discovery?.issue ? <p role="status">{discovery.issue}</p> : discovery?.result ? <small>{discovery.result.routes.some(route => route.agentTarget.runtimeId === runtimeId)
        ? goalText(`Choose a saved route above. Its access is checked ${input ? 'for each requested action' : 'when saving'}.`, `请在上方选择已保存的路径。${input ? '每次请求操作时' : '保存时'}会检查访问权限。`) : goalText(`No saved route on this device ends at the original ${routeNoun}.`, `此设备没有通往原${routeNoun}的已保存路径。`)}</small> : null}
    </div>
}
