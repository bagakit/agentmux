import { useEffect } from 'react'
import { clusterHostKey } from '../components/settings/cluster-resource-observation'
import type { SpaceDevice } from '../components/space-device-directory'
import { api } from '../lib/api'
import { useAppStore } from '../store'
import { originalPathHost } from './usePathDisplay'

/** One observation per displayed machine, independent of the number of rows
 * and of the current search. Discovery alone never opens a Mesh connection. */
export function useSpaceDevicePaths(device: SpaceDevice, active: boolean, configured: boolean,
  browsing: string | undefined, refresh: number) {
  const hosts = useAppStore(state => state.config?.hosts)
  const { runtimeId, opened, mesh, hostIds } = device
  const routes = hosts?.filter(host => host.kind === 'ssh' && hostIds.includes(host.id)) ?? []
  const route = configured ? routes[0]?.id : undefined
  const retained = opened.find(id => mesh?.paths.some(path => path.id === id && path.route))
  const hostId = active ? route ?? retained ?? browsing : undefined
  // A renamed device is still the same connection. A changed route retires this read.
  const addresses = JSON.stringify(routes.map(clusterHostKey))
  useEffect(() => {
    if (!hostId) return
    const controller = new AbortController()
    const { signal } = controller
    const keys: string[] = JSON.parse(addresses)
    let release: (() => void) | undefined
    void api.spaceMounts.call('pathStyle', { hostId, ...(runtimeId ? { expectedRuntimeId: runtimeId } : {}) }, signal).then(style => {
      if (signal.aborted || !style?.home || !style.runtimeId || runtimeId && style.runtimeId !== runtimeId) return
      keys.push(originalPathHost(style.runtimeId, 'local'))
      useAppStore.setState(state => {
        const spacePathStyles = new Map(state.spacePathStyles)
        for (const key of keys) spacePathStyles.set(key, style)
        return { spacePathStyles }
      })
      release = () => useAppStore.setState(state => {
        const spacePathStyles = new Map(state.spacePathStyles)
        for (const key of keys) if (spacePathStyles.get(key) === style) spacePathStyles.delete(key)
        return { spacePathStyles }
      })
    }, () => { /* Original paths remain usable when the device cannot be observed. */ })
    return () => { controller.abort(); release?.() }
  }, [hostId, runtimeId, addresses, refresh])
}
