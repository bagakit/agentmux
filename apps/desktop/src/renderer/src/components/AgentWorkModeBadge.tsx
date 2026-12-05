import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useMemo, useRef } from 'react'
import type { AppConfig } from '../../../shared/contracts'
import { useAppStore } from '../store'
import { useWorkfaceField } from '../lib/use-observed-app-store'
import { agentWorkPlacement, workHostLabel, workReferenceHostId, type AgentWorkSource, type launcherWorkPlacement } from '../lib/agent-work-mode'
import { hostConnectionPresentation } from '../lib/host-connection-presentation'
import { useWorkbenchNameTooltip, useWorkbenchTooltipFocus } from './WorkbenchNameTooltip'
import { AgentExecutionRelation, type ExecutionRouteRelation } from './AgentExecutionRelation'
import type { LauncherSourceExecution } from '../lib/launcher-source'
import './agent-work-mode.css'

const ProjectIcon = semanticIconComponent('object.folder')
const AgentIcon = semanticIconComponent('object.agent')
const NO_HOSTS: AppConfig['hosts'] = []

function DeviceAccess({ id, hosts }: { id: string; hosts: AppConfig['hosts'] }) {
  const transport = useAppStore(state => state.hostTransports?.[id])
  const { summary, source } = hostConnectionPresentation(hosts.find(host => host.id === id), transport)
  return <span><strong>{workHostLabel(hosts, id)}</strong><span>{summary}</span>{source ? <small>{source}</small> : null}</span>
}

/** A reading of original addresses. It never checks a connection or changes a Session. */
export function AgentWorkModeBadge({ source, sourceSelection, placement: suppliedPlacement, hosts: suppliedHosts, showLocal = false, hideTooltip = false }: {
  source?: AgentWorkSource | undefined
  sourceSelection?: LauncherSourceExecution | undefined
  placement?: ReturnType<typeof launcherWorkPlacement> | undefined
  hosts?: AppConfig['hosts'] | undefined
  embedded?: boolean
  showLocal?: boolean
  hideTooltip?: boolean
}) {
  const configured = useWorkfaceField('config', config => suppliedHosts ? NO_HOSTS : config?.hosts ?? NO_HOSTS)
  const hosts = suppliedHosts ?? configured
  const reference = workReferenceHostId(hosts)
  const placement = suppliedPlacement ?? (source ? agentWorkPlacement(source, reference) : null)
  if (!sourceSelection && placement?.mode === 'local' && !showLocal) return null
  return <WorkModeIndicator hosts={hosts} reference={reference} placement={placement} sourceSelection={sourceSelection}
    planned={sourceSelection !== undefined || suppliedPlacement !== undefined} hideTooltip={hideTooltip} />
}

function WorkModeIndicator({ hosts, reference, placement, sourceSelection, planned, hideTooltip }: {
  hosts: AppConfig['hosts']
  reference: string | null
  placement: ReturnType<typeof launcherWorkPlacement> | null
  sourceSelection: LauncherSourceExecution | undefined
  planned: boolean
  hideTooltip: boolean
}) {
  const selectedAgent = sourceSelection?.kind === 'source-coordinator' ? sourceSelection.coordinator : sourceSelection?.agentTarget
  const selectedRoute = sourceSelection?.kind === 'source-coordinator' ? undefined : sourceSelection?.agentTarget.adoptedRoute
  const sourceSame = !!sourceSelection && selectedAgent?.runtimeId === sourceSelection.target.reference.runtimeId
  const projectId = sourceSelection?.project.hostId ?? placement?.projectHostId ?? null
  // A's Host directory describes its own access only. A B-realm D selector is
  // never looked up as if it were A's identically named configured Host.
  const agentId = sourceSelection ? sourceSelection.kind === 'source-coordinator' ? sourceSelection.coordinator.hostId : sourceSame ? projectId : null : placement?.agentHostId ?? null
  const mode = placement?.mode ?? 'unknown'
  const relation: ExecutionRouteRelation = sourceSelection ? sourceSame ? { kind: 'same-device' } : selectedRoute
    ? selectedRoute.hops.length > 1 ? { kind: 'cascade', hops: selectedRoute.hops.length } : { kind: 'direct' } : { kind: 'unconfirmed' }
    : { kind: projectId && agentId && projectId === agentId ? 'same-device' : 'unconfirmed' }
  const projectLabel = workHostLabel(hosts, projectId), agentLabel = sourceSelection && !agentId
    ? selectedAgent?.hostId ?? 'Unconfirmed' : workHostLabel(hosts, agentId)
  const projectPath = sourceSelection?.project.path ?? placement?.projectPath, agentPath = sourceSelection?.kind === 'source-coordinator' ? sourceSelection.coordinator.homeDirectory : sourceSelection ? sourceSame ? sourceSelection.project.path : undefined : placement?.agentPath
  const route = relation.kind === 'same-device' ? 'Same device' : relation.kind === 'direct' ? 'Direct execution path' : relation.kind === 'cascade' ? `${relation.hops} execution hops` : 'Execution path unconfirmed'
  const directory = agentPath || (sourceSelection ? 'Resolved by the project device at launch' : 'Startup directory unobserved')
  const chain = selectedRoute ? [selectedRoute.source, ...selectedRoute.hops.map(hop => hop.target)] : []
  const description = `Project · ${projectLabel}\n${projectPath || 'Project directory unobserved'}\nAgent · ${agentLabel}\n${directory}\n${planned ? 'Next launch · ' : ''}${route}${chain.length ? '\n' + chain.map(item => item.runtimeId).join(' → ') : ''}`
  const detail = useMemo(() => {
    return <span className="agent-work-detail">
    {planned ? <small className="agent-work-detail__context">Next launch arrangement</small> : null}
    <span className="agent-work-detail__end"><ProjectIcon size={14} aria-hidden="true" /><span><small>Project device</small><strong>{projectLabel}</strong><code>{projectPath || 'Directory unobserved'}</code></span></span>
    <span className="agent-work-detail__end"><AgentIcon size={14} aria-hidden="true" /><span><small>Agent device</small><strong>{agentLabel}</strong>{agentPath ? <code>{agentPath}</code> : <small>{directory}</small>}{sourceSelection && !agentId ? <small>Address from {projectLabel}</small> : null}</span></span>
    <span className="agent-work-detail__route"><small>{planned ? 'Planned tool route' : 'Execution route'}</small><span>{route}</span>{planned && relation.kind === 'unconfirmed' ? <small>Choosing devices does not establish a tool connection.</small> : null}</span>
    <span className="agent-work-detail__access"><small>Access from this device</small>
      {projectId !== null ? <DeviceAccess id={projectId} hosts={hosts} /> : null}
      {agentId !== null && agentId !== projectId ? <DeviceAccess id={agentId} hosts={hosts} /> : null}
    </span>
    {sourceSelection ? <span className="agent-work-detail__identity"><small>Runtime identities</small><code>Project · {sourceSelection.target.reference.runtimeId}</code><code>Agent · {selectedAgent?.runtimeId}</code>{chain.map((item, index) => <code key={index}>Route {index + 1} · {item.runtimeId}</code>)}</span> : null}
    </span>
  }, [projectId, agentId, projectLabel, agentLabel, projectPath, agentPath, directory, route, planned, relation.kind, hosts, sourceSelection, selectedAgent, selectedRoute])
  const tooltip = useWorkbenchNameTooltip('Run mode', detail, hideTooltip)
  const element = useRef<HTMLSpanElement>(null)
  const focusOwner = useWorkbenchTooltipFocus(element, tooltip, hideTooltip, JSON.stringify([projectId, agentId]))
  return <><span ref={element} className="agent-work-mode-badge" data-work-mode={mode} data-execution-relation={relation.kind}
    data-agent-host-id={agentId ?? ''} data-project-host-id={projectId ?? ''} aria-label={`Run mode; ${description}`}
    tabIndex={hideTooltip || focusOwner ? undefined : 0} {...tooltip.props}>
    <AgentExecutionRelation projectLocal={projectId !== null && projectId === reference} agentLocal={agentId !== null && agentId === reference} relation={relation} />
  </span>{tooltip.content}</>
}
