import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { RegionExecutionHost } from '../lib/region-execution-host'
import { useHostConnectionTooltip } from './HostConnectionTooltip'
import { useRef } from 'react'
import { useWorkbenchTooltipFocus } from './WorkbenchNameTooltip'

const ThemeObjectDisplayIcon = semanticIconComponent('object.display')
const ThemeObjectHostIcon = semanticIconComponent('object.host')
const ThemeStatusUnknownIcon = semanticIconComponent('status.unknown')


type HostIdentity = Pick<RegionExecutionHost, 'id' | 'label' | 'kind' | 'configured'>

/** Machine type only; neither platform branding nor connection/Run status. */
export function HostIcon({ kind, size = 12 }: { kind: HostIdentity['kind']; size?: number }) {
  const Icon = kind === 'local' ? ThemeObjectDisplayIcon : kind === 'ssh' ? ThemeObjectHostIcon : ThemeStatusUnknownIcon
  return <Icon size={size} aria-hidden="true" />
}

/** A quiet identity, not a connection or Agent-health indicator. */
export function HostBadge({ host, compact = false, className = '', context = 'Execution Host', suppressTooltip = false }: {
  host: HostIdentity; compact?: boolean; className?: string; context?: 'Host' | 'Group Host' | 'Execution Host'; suppressTooltip?: boolean
}) {
  const hidden = host.kind === 'local' && context !== 'Host'
  const suppressed = suppressTooltip || hidden
  const tooltip = useHostConnectionTooltip(host.id, host.label, suppressed)
  const element = useRef<HTMLSpanElement>(null)
  const focusOwner = useWorkbenchTooltipFocus(element, tooltip, suppressed, host.id ?? '')
  if (hidden) return null
  const identity = host.id ? `${host.label} · ${host.id}${host.configured ? '' : ' · Not configured'}` : 'Host unknown'
  return <><span ref={element} className={`host-identity ${context === 'Execution Host' ? 'agent-region-header__execution' : ''} ${className}`} {...tooltip.props} tabIndex={suppressed || focusOwner ? undefined : 0}
    data-execution-host-id={context === 'Execution Host' ? host.id ?? '' : undefined} data-host-id={host.id ?? ''}
    data-host-kind={host.kind} aria-label={`${context}: ${identity}`}>
    <HostIcon kind={host.kind} />{context === 'Group Host' ? <>
      <span className="host-identity__device">{host.kind === 'ssh' ? 'Remote' : 'Unknown'}</span>
      {host.id ? <span className="host-identity__name">{host.label}</span> : null}
    </> : compact ? null : <span>{host.label}</span>}
  </span>{tooltip.content}</>
}
