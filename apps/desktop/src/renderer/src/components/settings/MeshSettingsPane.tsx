import { useCallback, useRef, useState } from 'react'
import { gatewaySettingsField, meshAddNetworkField, meshDomainSettingsField } from '../SettingsNavigation'
import { Button } from '@agentmux/client-ui/components/Button'
import { MeshPathsPane } from './MeshPathsPane'
import { MeshLocalDiagnosticsButton } from './MeshLocalDiagnosticsButton'
import { savedDeviceSettingsField } from '../../lib/saved-mesh-devices'
import type { SettingsPaneProps } from './settings-catalog'
import { useAppStore } from '../../store'
import { meshDirectNeighborLabels } from './mesh-topology'
import { observeMeshDomains, retainDomainObservations, type MeshDomainDirectory } from './mesh-domain-observation'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import meshArt from '@agentmux/client-ui/brand/illustrations/concepts/mesh-relay.jpg'
import { domainStyle, MeshDomainsDiagram } from './MeshDomainsDiagram'
import { useSettingsObservation, useSettingsObservationActive } from './SettingsObservation'
import './cluster-settings.css'

export function MeshSettingsPane({ config, active, onNavigate }: SettingsPaneProps) {
  const separateRuntimeId = useAppStore(state => state.meshGatewayRuntimeId) ?? undefined
  const [directory, setDirectory] = useState<{ runtimeId: string | undefined; value: MeshDomainDirectory }>()
  const [issue, setIssue] = useState('')
  const [selected, select] = useState<{ domain: string; peerId?: string }>()
  const [standalone, openStandalone] = useState<string | undefined | null>(null)
  const detail = useRef<HTMLDivElement>(null)
  const observing = useSettingsObservationActive(active)
  const observe = useCallback(async (signal: AbortSignal) => {
    try {
      const value = await observeMeshDomains(signal, separateRuntimeId)
      if (signal.aborted) return
      setDirectory(previous => ({ runtimeId: separateRuntimeId,
        value: retainDomainObservations(previous?.runtimeId === separateRuntimeId ? previous?.value : undefined, value) }))
      setIssue('')
    } catch (cause) {
      if (!signal.aborted) setIssue((cause instanceof Error ? cause.message : String(cause)) || 'The Mesh network list is unavailable.')
    }
  }, [separateRuntimeId])
  const { reading, refresh } = useSettingsObservation(observing, observe)
  const current = directory?.runtimeId === separateRuntimeId ? directory?.value : undefined
  const pending = !current && !issue && standalone !== separateRuntimeId
  const domains = current?.domains ?? []
  const multiple = domains.length > 1
  const inspected = multiple ? domains.find(domain => domain.summary.domain === selected?.domain) : domains[0]
  const configure = (domain?: string) => onNavigate('network-node', domain && domain !== current?.originalDomain ? meshDomainSettingsField(domain, separateRuntimeId) : gatewaySettingsField(separateRuntimeId))
  const inspect = (domain: string, peerId?: string) => {
    select({ domain, ...(peerId ? { peerId } : {}) })
    requestAnimationFrame(() => detail.current?.scrollIntoView({ block: 'start' }))
  }
  const activeCount = domains.filter(domain => !domain.issue && domain.summary.apply.state === 'active').length
  return <div className="cluster-workspace cluster-overview" data-cluster-page="mesh" data-settings-target-pending={pending ? '' : undefined}>
    <header className="mesh-overview-intro">
      <img src={meshArt} alt="" width="1100" height="619" draggable={false} />
      {domains.length ? <div className="mesh-overview-title">
        <strong>{domains.length} {domains.length === 1 ? 'network' : 'networks'}</strong>
        <span>{issue ? 'Last confirmed · ' : ''}{activeCount} active</span>
      </div> : null}
      <div className="cluster-actions cluster-overview-header">
        <Button type="button" variant="primary" className="mesh-gateway-join-action" onClick={() => onNavigate('remote-execution', domains.length ? meshAddNetworkField : 'mesh-join')}>
          <SemanticIcon name="action.add-item" size={14} />{domains.length ? 'Add Mesh network' : 'Connect to a Relay Gateway'}
        </Button>
        <Button type="button" className="mesh-devices-action" onClick={() => onNavigate('devices')}>View devices</Button>
        <MeshLocalDiagnosticsButton />
      </div>
    </header>
    {pending ? <div className="cluster-actions">
      <span role="status" className="field-hint">Reading networks…</span>
      <Button type="button" className="mesh-default-paths" onClick={() => openStandalone(separateRuntimeId)}>View default network</Button>
    </div> : null}
    {issue ? <details className="field-hint"><summary>Mesh network list unavailable</summary>{issue}</details> : null}
    {current?.issues?.length ? <details className="field-hint"><summary>Some Mesh settings could not be confirmed</summary><ul>{current.issues.map((item, index) => <li key={index}>{item}</li>)}</ul></details> : null}
    {domains.length ? <section aria-label="Joined Mesh networks" className="mesh-domain-list">
      {domains.map(({ summary, snapshot, issue: domainIssue }, lane) => {
        const entries = meshDirectNeighborLabels(snapshot)
        const role = { gateway: 'This Mac is a gateway', participant: 'This Mac is a participant', disabled: 'Participation off' }[summary.role]
        return <article key={summary.domain} className="mesh-domain-list__entry" style={domainStyle(lane)} data-selected={inspected?.summary.domain === summary.domain || undefined}>
          <span className="mesh-domain-emblem" aria-hidden="true"><SemanticIcon name={summary.mode === 'signed' ? 'object.settings-cluster' : 'object.network'} size={19} /></span>
          <div><strong>{summary.domain}</strong><small>{summary.mode === 'signed' ? 'Signed group' : 'Manual peers'} · {role}</small></div>
          <div><strong className="mesh-domain-state" data-state={domainIssue ? 'unavailable' : summary.apply.state}>{domainIssue ? 'Observation unavailable' : summary.apply.state === 'active' ? 'Active' : summary.apply.state === 'starting' ? 'Starting' : summary.apply.state === 'disabled' ? 'Disabled' : 'Unavailable'}</strong>
            {entries.length ? <small>{domainIssue ? 'Last observed' : 'Direct neighbors'} · {entries.join(', ')}</small> : null}</div>
          <Button type="button" onClick={() => configure(summary.domain)} aria-label={`Configure ${summary.domain}`}>Configure</Button>
        </article>
      })}
    </section> : null}
    {multiple ? <MeshDomainsDiagram domains={domains} hosts={config.hosts} selectedDomain={inspected?.summary.domain} selectedPeer={selected?.peerId}
      onInspect={inspect} onOpenDevices={() => onNavigate('devices')} refresh={refresh} reading={reading} /> : null}
    {/* Read only the selected domain. The default network remains reachable during directory loading and on failure. */}
    {!pending && (!multiple || inspected) ? <div ref={detail}>
      <MeshPathsPane key={JSON.stringify([inspected?.summary.domain, selected?.peerId, separateRuntimeId])} separateRuntimeId={separateRuntimeId} active={active}
        observed={inspected} directoryStale={Boolean(issue)} initialPeerId={inspected?.summary.domain === selected?.domain ? selected?.peerId : undefined}
        onRefreshDirectory={inspected ? refresh : undefined} directoryReading={Boolean(inspected) && reading}
        hosts={config.hosts} locations={config.meshMapLocations} onDevice={hostId => onNavigate('network-node', 'connection', hostId)}
        onSavedDevice={id => onNavigate('devices', savedDeviceSettingsField(id))} onGateway={() => configure(inspected?.summary.domain)} />
    </div> : null}
  </div>
}
