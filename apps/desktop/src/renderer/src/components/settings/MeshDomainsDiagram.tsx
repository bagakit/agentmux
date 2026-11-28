import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { BaseEdge, Handle, Position, ReactFlow, type Edge, type EdgeProps, type Node, type NodeProps, type ReactFlowInstance } from '@xyflow/react'
import type { HostConfig } from '../../../../shared/contracts'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { hostTransportLabel } from '../../lib/host-transport'
import { meshPeerLabel, meshPeerState, meshTopologyModel } from './mesh-topology'
import type { MeshDomainObservation } from './mesh-domain-observation'
import { SettingsRefreshButton } from './SettingsObservation'
import './mesh-domains-diagram.css'

type Ports = { names: readonly string[]; direction: 'source' | 'target'; side: Position.Left | Position.Right }
type Device = Node<{ label: string; detail: string; source?: string; kind: 'local' | 'peer' | 'gateway' | 'host'; domain?: string; peerId?: string; ports?: Ports }, 'device'>
type Domain = Node<{ label: string; detail: string; carrier?: string }, 'domain'>
type DiagramNode = Device | Domain
type DomainEdge = Edge<{ corridor: number; direction: 'to-domain' | 'from-domain' | 'side' }>

const localId = 'mesh-domain-local'
const cardHeight = 54
const diagramFit = { padding: 0.065, maxZoom: 1.12 }
const domainColors = ['var(--green)', 'var(--blue)', 'var(--purple)', 'var(--amber)']
export const domainStyle = (index: number): CSSProperties => ({ '--mesh-domain-color': domainColors[index % domainColors.length] } as CSSProperties)
const domainPort = (name: string) => 'domain:' + name

function DiagramDevice({ data }: NodeProps<Device>) {
  const ports = data.ports
  const icon = { local: 'object.node', peer: 'object.hosts', gateway: 'object.network', host: 'space.terminal' } as const
  return <div className="mesh-domain-diagram__device" data-kind={data.kind} title={[data.source ?? data.label, data.detail, data.peerId].filter(Boolean).join(' · ')}>
    <Handle id="left" type="target" position={Position.Left} isConnectable={false} />
    <Handle id="top" type="target" position={Position.Top} isConnectable={false} />
    <SemanticIcon name={icon[data.kind]} size={18} aria-hidden="true" />
    <div><strong>{data.label}</strong><small>{data.detail}</small></div>
    <Handle id="east" type="target" position={Position.Right} isConnectable={false} />
    <Handle id="right" type="source" position={Position.Right} isConnectable={false} />
    <Handle id="bottom" type="source" position={Position.Bottom} isConnectable={false} />
    {ports?.names.map((name, index, names) => <Handle key={name} id={domainPort(name)}
      type={ports.direction} position={ports.side} isConnectable={false} style={{ top: `${100 * (index + 1) / (names.length + 1)}%` }} />)}
  </div>
}

function DiagramDomain({ data }: NodeProps<Domain>) {
  return <div className="mesh-domain-diagram__domain">
    <strong title={data.label}>{data.label}</strong>
    <small>{data.detail}</small>
    {data.carrier ? <span className="mesh-domain-diagram__carrier">{data.carrier}</span> : null}
  </div>
}

const nodeTypes = { device: DiagramDevice, domain: DiagramDomain }

function DomainCorridor({ id, sourceX, sourceY, targetX, targetY, label, style, data }: EdgeProps<DomainEdge>) {
  if (!data) return null
  const { corridor, direction } = data
  const path = direction !== 'from-domain'
    ? `M ${sourceX} ${sourceY} H ${corridor} V ${targetY} H ${targetX}`
    : `M ${sourceX} ${sourceY} V ${sourceY + 5} H ${corridor} V ${targetY} H ${targetX}`
  return <BaseEdge id={id} path={path} style={style} label={label} labelX={corridor} labelY={(sourceY + targetY) / 2} />
}

const edgeTypes = { corridor: DomainCorridor }

function diagram(domains: readonly MeshDomainObservation[], hosts: readonly HostConfig[], compact: boolean) {
  const cardWidth = compact ? 188 : 202
  const groupWidth = compact ? 446 : 496
  const groupX = compact ? 28 : Math.max(244, 218 + domains.length * 13)
  const nodes: DiagramNode[] = []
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
  const transports = new Map<string, number>()
  for (const host of hosts) if (host.kind === 'ssh') {
    const transport = hostTransportLabel(host)
    transports.set(transport, (transports.get(transport) ?? 0) + 1)
  }
  let stackY = compact ? Math.max(1, transports.size) * 68 + 12 : 0
  for (const [lane, domain] of byDomain.entries()) {
    const domainId = domain.summary.domain
    const color = domainColors[lane % domainColors.length]
    const style = domainStyle(lane)
    const parentId = JSON.stringify(['domain', domainId])
    const graphIds = new Map<string, string>()
    const sharedInDomain = new Set<string>()
    const members = domain.model.peers.filter(peer => !peer.own)
    // Keep the local neighbors facing the Mac. A saved route never creates an edge.
    const direct = new Set(domain.model.peers.find(peer => peer.own)?.neighbors)
    const entry = new Set(members.filter(peer => peer.state === 'connected' || direct.has(peer.id)).map(peer => peer.id))
    const column = new Map<string, 0 | 1>()
    const columns: [number, number] = [0, 0]
    for (const peer of members) {
      const identity = domain.endpoints.get(peer.id)
      if (identity && (identities.get(identity)?.size ?? 0) > 1) continue
      const side = (entry.size ? entry.has(peer.id) : columns[0] <= columns[1]) ? 0 : 1
      column.set(peer.id, side)
      columns[side]++
    }
    // Reserve the same horizontal gaps across columns for links to external shared endpoints.
    const alignRows = columns[0] + columns[1] < members.length
    const rows = Math.max(1, ...columns)
    const height = 46 + rows * 66
    const offsets: [number, number] = [0, 0]
    const carriers = new Set(domain.model.edges.map(edge => edge.transport?.carrier))
    const carrier = carriers.size === 1 ? domain.model.edges[0]?.transport?.carrier.toUpperCase() : undefined
    nodes.push({ id: parentId, type: 'domain', position: { x: groupX, y: stackY }, width: groupWidth, height, selectable: false, style,
      data: { label: domainId, detail: domain.issue ? domain.snapshot ? 'Last observation' : 'Unavailable' : members.length + (members.length === 1 ? ' peer' : ' peers'), ...(carrier ? { carrier } : {}) } })
    for (const peer of members) {
      const identity = domain.endpoints.get(peer.id)
      const sharedIdentity = identity && (identities.get(identity)?.size ?? 0) > 1 ? identity : undefined
      const existing = sharedIdentity && sharedNodes.get(sharedIdentity)
      const id = existing || JSON.stringify([domainId, peer.id])
      graphIds.set(peer.id, id)
      if (sharedIdentity) sharedInDomain.add(id)
      if (existing) continue
      if (sharedIdentity) sharedNodes.set(sharedIdentity, id)
      const name = meshPeerLabel(peer)
      const label = compact && !peer.publication?.displayName && !peer.ingress.length && peer.id.length > 16
        ? peer.id.slice(0, 7) + '…' + peer.id.slice(-5) : name
      const kind = peer.ingress.length || domain.relaying.has(peer.id) ? 'gateway' : 'peer'
      const detail = sharedIdentity ? 'Shared endpoint' : domain.relaying.has(peer.id) ? (domain.issue ? 'Last observed relay' : 'Adopted relay')
        : peer.ingress.length ? (peer.state === 'connected' ? 'Gateway connected' : 'Advertised gateway') : meshPeerState(peer)
      const side = column.get(peer.id) ?? 0
      const row = sharedIdentity ? 0 : (alignRows ? 0 : (rows - columns[side]) / 2) + offsets[side]++
      const named = peer.publication?.displayName
      const source = named ? 'Published device name · ' + named : peer.ingress.length ? 'Gateway address · ' + name : 'Peer ID'
      const subtitle = domain.issue ? 'Last observed' : detail
      nodes.push({ id, type: 'device', ...(!sharedIdentity ? { parentId, style } : {}), width: cardWidth, height: cardHeight,
        position: sharedIdentity ? { x: groupX + groupWidth + 52, y: 48 + (sharedNodes.size - 1) * 90 } : {
          x: side ? groupWidth - cardWidth - 16 : 16, y: 44 + row * 66 },
        data: { label, source, detail: !named && !peer.ingress.length ? 'Peer ID · ' + subtitle : subtitle, kind,
          ...(!sharedIdentity ? { domain: domainId, peerId: peer.id } : {
          ports: { names: [...identities.get(sharedIdentity)!], direction: 'target', side: compact ? Position.Right : Position.Left },
        }) } })
    }
    for (const peer of domain.model.peers) if (peer.own) graphIds.set(peer.id, localId)
    for (const edge of domain.model.edges) {
      const first = graphIds.get(edge.source), second = graphIds.get(edge.target)
      if (!first || !second || first === second) continue
      const label = carrier ? undefined : edge.transport?.carrier.toUpperCase()
      const id = JSON.stringify([domainId, edge.id])
      const common = { id, className: 'mesh-domain-diagram__link', style: { stroke: color }, label, ariaLabel: [domainId, edge.transport?.carrier].filter(Boolean).join(' · ') }
      if ((first === localId || second === localId) && !sharedInDomain.has(first) && !sharedInDomain.has(second)) {
        edges.push({ ...common, source: localId, target: first === localId ? second : first, sourceHandle: domainPort(domainId), targetHandle: 'left', type: 'corridor',
          data: { corridor: groupX - 14 - lane * 13, direction: 'to-domain' } })
      } else if (sharedInDomain.has(first) !== sharedInDomain.has(second) && first !== localId && second !== localId) {
        const target = sharedInDomain.has(first) ? first : second
        edges.push({ ...common, source: first === target ? second : first, target, sourceHandle: 'bottom', targetHandle: domainPort(domainId), type: 'corridor',
          data: { corridor: groupX + groupWidth + 14 + lane * 13, direction: 'from-domain' } })
      } else {
        const a = column.get(edge.source), b = column.get(edge.target)
        if (a !== undefined && a === b) {
          edges.push({ ...common, source: first, target: second, sourceHandle: 'right', targetHandle: 'east', type: 'corridor',
            data: { corridor: groupX + (a ? groupWidth - 5 : cardWidth + 27), direction: 'side' } })
        } else {
          const reverse = a === 1 && b === 0
          edges.push({ ...common, source: reverse ? second : first, target: reverse ? first : second, type: 'default' })
        }
      }
    }
    stackY += height + 16
  }
  if (compact) {
    const sharedIds = new Set(sharedNodes.values())
    let index = 0
    for (const node of nodes) {
      if (!sharedIds.has(node.id)) continue
      node.position = { x: groupX + 16 + index % 2 * (groupWidth - cardWidth - 32), y: stackY + Math.floor(index / 2) * 82 }
      index += 1
    }
  }
  const localY = compact ? 0 : Math.max(0, (stackY - 16 - cardHeight - transports.size * 80) / 2)
  nodes.unshift({ id: localId, type: 'device', position: { x: compact ? groupX + 16 : 0, y: localY }, width: cardWidth, height: cardHeight,
    data: { label: 'This Mac', detail: 'Local Core', kind: 'local', ports: { names: domains.map(domain => domain.summary.domain),
      direction: 'source', side: compact ? Position.Left : Position.Right } } })
  for (const [index, [transport, count]] of [...transports].entries()) {
    const id = JSON.stringify(['saved', transport])
    nodes.push({ id, type: 'device', position: compact ? { x: groupX + groupWidth - cardWidth - 16, y: index * 68 } : { x: 0, y: localY + (index + 1) * 80 }, width: cardWidth, height: cardHeight,
      data: { label: `Saved ${transport}`, detail: `${count} ${count === 1 ? 'device' : 'devices'}`, kind: 'host' } })
    edges.push({ id, source: localId, target: id, sourceHandle: compact ? 'right' : 'bottom', targetHandle: compact ? 'left' : 'top', type: 'smoothstep', className: 'mesh-domain-diagram__link mesh-domain-diagram__link--saved' })
  }
  return { nodes, edges }
}

export function MeshDomainsDiagram({ domains, hosts, selectedDomain, selectedPeer, onInspect, onOpenDevices, refresh, reading }: {
  domains: readonly MeshDomainObservation[]
  hosts: readonly HostConfig[]
  selectedDomain?: string | undefined
  selectedPeer?: string | undefined
  onInspect(domain: string, peerId?: string): void
  onOpenDevices(): void
  refresh(): void
  reading: boolean
}) {
  const canvas = useRef<HTMLDivElement>(null)
  const flow = useRef<ReactFlowInstance<DiagramNode, DomainEdge> | undefined>(undefined)
  const [compact, setCompact] = useState(false)
  const { nodes: graph, edges } = useMemo(() => diagram(domains, hosts, compact), [domains, hosts, compact])
  const nodes = useMemo(() => graph.map(node => {
    const chosen = node.type === 'domain' ? node.data.label === selectedDomain
      : node.data.domain === selectedDomain && !!selectedPeer && node.data.peerId === selectedPeer
    return chosen ? { ...node, className: 'mesh-domain-chosen' } : node
  }), [graph, selectedDomain, selectedPeer])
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
  const activate = (node: DiagramNode) => {
    if (node.type === 'domain') onInspect(node.data.label)
    else if (node.data.kind === 'host') onOpenDevices()
    else if (node.data.domain) onInspect(node.data.domain, node.data.peerId)
  }
  return <section className="mesh-domain-diagram" aria-label="Mesh domains connection diagram">
    <header><h3>Connections</h3><div className="mesh-domain-diagram__key"><span>Mesh link</span><span>Saved connection</span></div>
      <SettingsRefreshButton label="Refresh networks" reading={reading} onRefresh={refresh} /></header>
    <div ref={canvas} className="mesh-domain-diagram__canvas" data-compact={compact || undefined}>
      <ReactFlow<DiagramNode, DomainEdge> nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} fitView fitViewOptions={diagramFit}
        onInit={instance => { flow.current = instance }} nodesDraggable={false} nodesConnectable={false} edgesFocusable={false} zoomOnScroll={false} preventScrolling={false}
        onNodeClick={(_event, node) => activate(node)} proOptions={{ hideAttribution: true }} />
    </div>
    <nav aria-label="Inspect network paths" className="mesh-domain-diagram__paths">
      <button type="button" onClick={() => void flow.current?.fitView(diagramFit)}>Fit diagram</button>
      {domains.map(({ summary }) => <button type="button" key={summary.domain} aria-pressed={selectedDomain === summary.domain}
        aria-label={`Inspect ${summary.domain} paths`}
        onClick={() => onInspect(summary.domain)}>{summary.domain} paths</button>)}
    </nav>
    <details className="mesh-identity-key"><summary>How devices are named</summary>
      <p>Device names come from each node’s shared Mesh profile. Without a published name, the diagram shows a gateway address or a shortened peer ID. Saved SSH labels stay local.</p>
    </details>
  </section>
}
