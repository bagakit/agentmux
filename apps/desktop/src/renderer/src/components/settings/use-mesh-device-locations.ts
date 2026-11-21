import { useEffect, useMemo, useState } from 'react'
import type { HostConfig } from '../../../../shared/contracts'
import type { MeshDeviceLocation } from '../../../../shared/mesh-map-locations'
import type { NodePublishingResults } from '@agentmux/core/node-publishing'
import { meshDeviceMapId, readMeshDeviceLink } from '../../../../shared/mesh-device-link'
import { setAuthoredWorkbench, useAppStore } from '../../store'
import { api } from '../../lib/api'
import { clusterHostKey } from './cluster-resource-observation'
import { SAVED_CLIENT_ID, savedHostId } from './MeshSavedConnections'

type NodeRead = NodePublishingResults['node.location']

/** Read one saved device at a time through its original paired workface. */
export async function observeSavedMeshDevices(links: readonly string[], signal: AbortSignal, onRead?: (id: string, reply: NodeRead) => void) {
  const seen = new Set<string>()
  for (const link of links) {
    if (signal.aborted) return
    try {
      const id = meshDeviceMapId(readMeshDeviceLink(link).offer)
      if (seen.has(id)) continue
      const reply = await api.nodePublishing.deviceLocation(link, signal)
      if (signal.aborted) return
      if (!reply) continue
      seen.add(id)
      setAuthoredWorkbench(state => {
        const original = state.meshDeviceLinks
        const previous = original.bindings?.[id]
        const { runtimeId, alias } = reply.node
        if (!original.saved.includes(link) || previous && (previous.runtimeId !== runtimeId || previous.alias === alias)) return state
        return { meshDeviceLinks: { ...original, bindings: { ...original.bindings, [id]: { runtimeId, alias } } } }
      })
      onRead?.(id, reply)
    } catch { if (signal.aborted) return }
  }
}

function mapPoints(replies: ReadonlyMap<string, NodeRead>, networkId?: string | null) {
  const points = new Map<string, MeshDeviceLocation>()
  const origins = new Map<string, string | null>()
  for (const [hostId, reply] of replies) {
    if (!reply.location) continue
    points.set(hostId, reply.location)
    if (!reply.meshPeer || reply.meshPeer.networkId !== networkId) continue
    const peer = 'relay:' + reply.meshPeer.peerId
    if (origins.has(peer) && origins.get(peer) !== reply.node.runtimeId) {
      origins.set(peer, null)
      points.delete(peer)
    } else {
      origins.set(peer, reply.node.runtimeId)
      points.set(peer, reply.location)
    }
  }
  return points
}

const empty = new Map<string, NodeRead>()

/** The original Node is reached through its own saved carrier. Viewing the hidden graph starts no work. */
export function useMeshDeviceLocations(hosts: readonly HostConfig[], active: boolean, refresh: number, estimateLocal: boolean, networkId?: string | null) {
  const links = useAppStore(state => state.meshDeviceLinks.saved)
  const key = JSON.stringify([hosts.map(clusterHostKey), links])
  const [observed, setObserved] = useState<{ key: string; refresh: number; localRead: boolean; replies: ReadonlyMap<string, NodeRead> }>()
  const [localEstimate, setLocalEstimate] = useState<MeshDeviceLocation | null>(null)
  useEffect(() => {
    if (!active) return
    const cancel = new AbortController(), replies = new Map<string, NodeRead>()
    let localRead = false
    let next = 0
    const update = () => {
      const snapshot = new Map(replies), localComplete = localRead
      setObserved(previous => {
        const previousLocal = previous?.key === key ? previous.replies.get(SAVED_CLIENT_ID) : undefined
        const current = previousLocal && !snapshot.has(SAVED_CLIENT_ID)
          ? new Map(snapshot).set(SAVED_CLIENT_ID, previousLocal) : snapshot
        return { key, refresh, localRead: localComplete, replies: current }
      })
    }
    const read = async () => {
      while (!cancel.signal.aborted && next < hosts.length) {
        const host = hosts[next++]!
        const expectedRuntimeId = host.kind === 'ssh' ? host.runtimeId : undefined
        try {
          const reply = await api.nodePublishing.call('node.location', { hostId: host.id, ...(expectedRuntimeId ? { expectedRuntimeId } : {}) }, cancel.signal)
          if (cancel.signal.aborted) return
          if (reply?.node && (!expectedRuntimeId || reply.node.runtimeId === expectedRuntimeId)) {
            replies.set(host.kind === 'local' ? SAVED_CLIENT_ID : savedHostId(host.id), reply)
          }
        } catch { if (cancel.signal.aborted) return }
        if (host.kind === 'local') localRead = true
        update()
      }
    }
    for (let index = 0; index < Math.min(hosts.length, 3); index++) void read()
    void observeSavedMeshDevices(links, cancel.signal, (id, reply) => {
      replies.set(id, reply)
      update()
    })
    return () => cancel.abort()
  }, [active, key, refresh])
  const replies = observed?.key === key ? observed.replies : empty
  const needsEstimate = active && estimateLocal && observed?.key === key && observed.refresh === refresh
    && observed.localRead && !replies.get(SAVED_CLIENT_ID)?.location
  useEffect(() => {
    if (!needsEstimate) return
    let current = true
    void api.ui.estimateLocalMapLocation?.().then(location => {
      if (current) setLocalEstimate(location)
    }).catch(() => {})
    return () => { current = false }
  }, [needsEstimate, key, refresh])
  return useMemo(() => {
    const points = mapPoints(replies, networkId)
    if (estimateLocal && localEstimate && !points.has(SAVED_CLIENT_ID)) points.set(SAVED_CLIENT_ID, localEstimate)
    return points
  }, [replies, networkId, estimateLocal, localEstimate])
}
