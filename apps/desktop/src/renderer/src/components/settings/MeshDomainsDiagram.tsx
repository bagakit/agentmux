import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { BaseEdge, Handle, Position, ReactFlow, type Edge, type EdgeProps, type Node, type NodeProps, type ReactFlowInstance } from '@xyflow/react'
import type { HostConfig } from '../../../../shared/contracts'
import { hostTransportLabel } from '../../lib/host-transport'
import { meshPeerLabel, meshPeerState, meshTopologyModel } from './mesh-topology'
import type { MeshDomainObservation } from './mesh-domain-observation'
import { SettingsRefreshButton } from './SettingsObservation'
import './mesh-domains-diagram.css'

type Ports = { names: readonly string[]; direction: 'source' | 'target'; side: Position.Left | Position.Right }
type Device = Node<{ label: string; detail: string; kind: 'local' | 'peer' | 'gateway' | 'host'; domain?: string; peerId?: string; ports?: Ports }, 'device'>
type Domain = Node<{ label: string; detail: string }, 'domain'>
type DiagramNode = Device | Domain
type DomainEdge = Edge<{ corridor: number; direction: 'to-domain' | 'from-domain' }>

const localId = 'mesh-domain-local'
const cardHeight = 64
const diagramFit = { padding: 0.18, maxZoom: 1 }
const domainColors = ['var(--green)', 'var(--blue)', 'var(--purple)', 'var(--amber)']
const domainPort = (name: string) => 'domain:' + name

function DiagramDevice({ data }: NodeProps<Device>) {
  const ports = data.ports
  return <div className="mesh-domain-diagram__device" data-kind={data.kind}>
    <Handle id="left" type="target" position={Position.Left} isConnectable={false} />
    <Handle id="top" type="target" position={Position.Top} isConnectable={false} style={{ opacity: 0 }} />
    <strong title={data.label}>{data.label}</strong>
    <small title={data.detail}>{data.detail}</small>
    <Handle id="right" type="source" position={Position.Right} isConnectable={false} />
    <Handle id="bottom" type="source" position={Position.Bottom} isConnectable={false} style={{ opacity: 0 }} />
    {ports?.names.map((name, index, names) => <Handle key={name} id={domainPort(name)}
      type={ports.direction} position={ports.side} isConnectable={false} style={{ top: `${100 * (index + 1) / (names.length + 1)}%` }} />)}
  </div>
}

function DiagramDomain({ data }: NodeProps<Domain>) {
  return <div className="mesh-domain-diagram__domain">
    <strong>{data.label}</strong><small>{data.detail}</small>
  </div>
}

const nodeTypes = { device: DiagramDevice, domain: DiagramDomain }

function DomainCorridor({ id, sourceX, sourceY, targetX, targetY, label, style, data }: EdgeProps<DomainEdge>) {
  if (!data) return null
  const { corridor, direction } = data
  const path = direction === 'to-domain'
    ? `M ${sourceX} ${sourceY} H ${corridor} V ${targetY - 10} H ${targetX} V ${targetY}`
    : `M ${sourceX} ${sourceY} V ${sourceY + 10} H ${corridor} V ${targetY} H ${targetX}`
  return <BaseEdge id={id} path={path} style={style} label={label} labelX={corridor} labelY={(sourceY + targetY) / 2} />
}

const edgeTypes = { corridor: DomainCorridor }

function diagram(domains: readonly MeshDomainObservation[], hosts: readonly HostConfig[], compact: boolean) {
  const cardWidth = compact ? 140 : 174
  const groupWidth = compact ? 330 : 430
  const groupX = compact ? 0 : Math.max(228, 198 + domains.length * 13)
  const nodes: DiagramNode[] = [{ id: localId, type: 'device', position: compact ? { x: 10, y: 0 } : { x: 0, y: 66 }, width: cardWidth, height: cardHeight,
    data: { label: 'This Mac', detail: 'Local Core', kind: 'local', ports: { names: domains.map(domain => domain.summary.domain),
      direction: 'source', side: compact ? Position.Left : Position.Right } } }]
  const edges: DomainEdge[] = []
  const byDomain = domains.map(domain => {
    const model = meshTopologyModel(domain.snapshot)
    const endpoints = new Map<string, string | null>()
    for (const { originPeerId, endpoint, serverId } of model.routes) {
      if (!endpoint) continue
      const identity = JSON.stringify([serverId, endpoint.runtimeId, endpoint.daemonPublicKeyB64])
      const previous = endpoints.get(originPeerId)
      endpoints.set(originPeerId, previous === undefined || previous === identity ? identity : null)
    }
    const relaying = new Set(model.circuits.flatMap(circuit => circuit.path.slice(1, -1)))
    return { ...domain, model, endpoints, relaying }
  })
  const identities = new Map<string, Set<string>>()
  for (const domain of byDomain) for (const peer of domain.model.peers) {
    if (peer.own) continue
    const identity = domain.endpoints.get(peer.id)
    if (!identity) continue
    const memberships = identities.get(identity) ?? new Set<string>()
    memberships.add(domain.summary.domain)
    identities.set(identity, memberships)
  }
  const sharedNodes = new Map<string, string>()
  let stackY = compact ? 100 : 0
  for (const [lane, domain] of byDomain.entries()) {
    const domainId = domain.summary.domain
    const color = domainColors[lane % domainColors.length]
    const style = { '--mesh-domain-color': color } as CSSProperties
    const parentId = JSON.stringify(['domain', domainId])
    const graphIds = new Map<string, string>()
    const sharedInDomain = new Set<string>()
    const members = domain.model.peers.filter(peer => !peer.own)
    const height = 90 + Math.max(1, Math.ceil(members.length / 2)) * 86
    nodes.push({ id: parentId, type: 'domain', position: { x: groupX, y: stackY }, width: groupWidth, height, selectable: false, style,
      data: { label: domainId, detail: domain.issue ? 'Observation unavailable' : `${domain.summary.mode === 'signed' ? 'Signed group' : 'Manual peers'} · ${domain.summary.apply.state}` } })
    for (const [index, peer] of members.entries()) {
      const identity = domain.endpoints.get(peer.id)
      const sharedIdentity = identity && (identities.get(identity)?.size ?? 0) > 1 ? identity : undefined
      const existing = sharedIdentity && sharedNodes.get(sharedIdentity)
      const id = existing || JSON.stringify([domainId, peer.id])
      graphIds.set(peer.id, id)
      if (sharedIdentity) sharedInDomain.add(id)
      if (existing) continue
      if (sharedIdentity) sharedNodes.set(sharedIdentity, id)
      const name = meshPeerLabel(peer)
      const kind = peer.ingress.length || domain.relaying.has(peer.id) ? 'gateway' : 'peer'
      const detail = sharedIdentity ? 'Shared endpoint' : domain.relaying.has(peer.id) ? (domain.issue ? 'Last observed relay' : 'Adopted relay')
        : peer.ingress.length ? (peer.state === 'connected' ? 'Gateway connected' : 'Advertised gateway') : meshPeerState(peer)
      nodes.push({ id, type: 'device', ...(!sharedIdentity ? { parentId, style } : {}), width: cardWidth, height: cardHeight,
        position: sharedIdentity ? { x: groupX + groupWidth + 52, y: 48 + (sharedNodes.size - 1) * 90 } : { x: 16 + index % 2 * (compact ? 158 : 214), y: 64 + Math.floor(index / 2) * 86 },
        data: { label: name, detail, kind, ...(!sharedIdentity ? { domain: domainId, peerId: peer.id } : {
          ports: { names: [...identities.get(sharedIdentity)!], direction: 'target', side: compact ? Position.Right : Position.Left },
        }) } })
    }
    for (const peer of domain.model.peers) if (peer.own) graphIds.set(peer.id, localId)
    for (const edge of domain.model.edges) {
      const first = graphIds.get(edge.source), second = graphIds.get(edge.target)
      if (!first || !second || first === second) continue
      const carrier = edge.transport?.carrier.toUpperCase()
      const id = JSON.stringify([domainId, edge.id])
      const common = { id, className: 'mesh-domain-diagram__link', style: { stroke: color }, label: carrier }
      if ((first === localId || second === localId) && !sharedInDomain.has(first) && !sharedInDomain.has(second)) {
        edges.push({ ...common, source: localId, target: first === localId ? second : first, sourceHandle: domainPort(domainId), targetHandle: 'top', type: 'corridor',
          data: { corridor: groupX - 14 - lane * 13, direction: 'to-domain' } })
      } else if (sharedInDomain.has(first) !== sharedInDomain.has(second) && first !== localId && second !== localId) {
        const target = sharedInDomain.has(first) ? first : second
        edges.push({ ...common, source: first === target ? second : first, target, sourceHandle: 'bottom', targetHandle: domainPort(domainId), type: 'corridor',
          data: { corridor: groupX + groupWidth + 14 + lane * 13, direction: 'from-domain' } })
      } else {
        edges.push({ ...common, source: first, target: second, type: compact ? 'default' : 'smoothstep' })
      }
    }
    stackY += height + 30
  }
  if (compact) {
    const sharedIds = new Set(sharedNodes.values())
    let index = 0
    for (const node of nodes) {
      if (!sharedIds.has(node.id)) continue
      node.position = { x: 16 + index % 2 * 158, y: stackY + Math.floor(index / 2) * 82 }
      index += 1
    }
  }
  const transports = new Map<string, number>()
  for (const host of hosts) if (host.kind === 'ssh') {
    const transport = hostTransportLabel(host)
    transports.set(transport, (transports.get(transport) ?? 0) + 1)
  }
  for (const [index, [transport, count]] of [...transports].entries()) {
    const id = JSON.stringify(['saved', transport])
    nodes.push({ id, type: 'device', position: compact ? { x: 175, y: index * 80 } : { x: 0, y: 174 + index * 88 }, width: cardWidth, height: cardHeight,
      data: { label: `Saved ${transport}`, detail: `${count} ${count === 1 ? 'device' : 'devices'}`, kind: 'host' } })
    edges.push({ id, source: localId, target: id, type: 'smoothstep', className: 'mesh-domain-diagram__link mesh-domain-diagram__link--saved' })
  }
  return { nodes, edges }
}

export function MeshDomainsDiagram({ domains, hosts, selectedDomain, onInspect, onOpenDevices, refresh, reading }: {
  domains: readonly MeshDomainObservation[]
  hosts: readonly HostConfig[]
  selectedDomain?: string | undefined
  onInspect(domain: string, peerId?: string): void
  onOpenDevices(): void
  refresh(): void
  reading: boolean
}) {
  const canvas = useRef<HTMLDivElement>(null)
  const flow = useRef<ReactFlowInstance<DiagramNode, DomainEdge> | undefined>(undefined)
  const [compact, setCompact] = useState(false)
  const { nodes, edges } = useMemo(() => diagram(domains, hosts, compact), [domains, hosts, compact])
  useEffect(() => {
    const element = canvas.current
    if (!element) return
    const resize = () => setCompact(element.clientWidth < 670)
    const observer = new ResizeObserver(resize)
    observer.observe(element)
    resize()
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const frame = requestAnimationFrame(() => { void flow.current?.fitView(diagramFit) })
    return () => cancelAnimationFrame(frame)
  }, [compact])
  return <section className="mesh-domain-diagram" aria-label="Mesh domains connection diagram">
    <header><h3>Connections</h3><div className="mesh-domain-diagram__key"><span>Solid · direct Mesh link</span><span>Dashed · saved connection</span></div>
      <SettingsRefreshButton label="Refresh networks" reading={reading} onRefresh={refresh} /></header>
    <div ref={canvas} className="mesh-domain-diagram__canvas" data-compact={compact || undefined}>
      <ReactFlow<DiagramNode, DomainEdge> nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} fitView fitViewOptions={diagramFit}
        onInit={instance => { flow.current = instance }} nodesDraggable={false} nodesConnectable={false} edgesFocusable={false} zoomOnScroll={false} preventScrolling={false}
        onNodeClick={(_event, node) => {
          if (node.type === 'domain') { onInspect(node.data.label); return }
          if (node.data.kind === 'host') { onOpenDevices(); return }
          if (node.data.domain) onInspect(node.data.domain, node.data.peerId)
        }} proOptions={{ hideAttribution: true }} />
    </div>
    <nav aria-label="Inspect network paths" className="mesh-domain-diagram__paths">
      <button type="button" onClick={() => void flow.current?.fitView(diagramFit)}>Fit diagram</button>
      {domains.map(({ summary }) => <button type="button" key={summary.domain} aria-pressed={selectedDomain === summary.domain}
        aria-label={`Inspect ${summary.domain} paths`}
        onClick={() => onInspect(summary.domain)}>{summary.domain} paths</button>)}
    </nav>
  </section>
}
