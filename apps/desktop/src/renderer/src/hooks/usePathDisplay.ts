import { hostIndex } from '../lib/observation-index'
import { createContext, useCallback, useContext } from 'react'
import { useAppStore } from '../store'
import { formatPathForDisplay } from '../lib/copy-path-display'
import { clusterHostKey } from '../components/settings/cluster-resource-observation'

/** A mounted workspace uses the carrier id for operations. Its directory still
 * belongs to the resource Host inside the original Core. */
export const PathResource = createContext<{ carrier: string; hostId: string } | null>(null)
export function originalPathHost(runtimeId: string, hostId: string): string {
  return JSON.stringify([runtimeId, hostId])
}

/** Presentation only; each caller keeps the original path and its exact Host. */
export function usePathDisplay(): (path: string, hostId: string | undefined) => string {
  const home = useAppStore(state => state.localHome)
  const absolute = useAppStore(state => state.config?.copyPathsAsAbsolute)
  const hosts = useAppStore(state => state.config?.hosts)
  const styles = useAppStore(state => state.spacePathStyles)
  const resource = useContext(PathResource)
  return useCallback((path, carrier) => {
    const id = resource && resource.carrier === carrier ? resource.hostId : carrier
    if (!id) return path
    const host = hosts ? hostIndex(hosts).get(id) : undefined
    if (host?.kind === 'local') return formatPathForDisplay(path, { home, copyPathsAsAbsolute: absolute })
    const style = styles.get(host?.kind === 'ssh' ? clusterHostKey(host) : id)
    return style ? formatPathForDisplay(path, style) : path
  }, [home, absolute, hosts, styles, resource])
}
