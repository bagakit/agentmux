import { useEffect, useMemo, useRef, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../lib/api'
import {
  launcherCatalogWarnings, mergeLauncherNativeCatalog, visibleLauncherCatalogs,
  type launcherNativeDiscovery, type ObservedLauncherCatalog
} from '../lib/launcher-native-discovery'

type DiscoveryRoutes = ReturnType<typeof launcherNativeDiscovery>['routes']
type Read = { warnings?: string[] }

export function useLauncherNativeCatalogs(routes: DiscoveryRoutes, open: boolean, paused: boolean, refresh: number) {
  const reads = useRef(new Map<string, Read>())
  const [reported, setReported] = useState<ReadonlyMap<string, string[]>>(new Map())
  const [observed, setObserved] = useState<ObservedLauncherCatalog[]>([])

  useEffect(() => {
    const active = reads.current
    return () => active.clear()
  }, [open, paused, refresh])

  useEffect(() => {
    if (!open || paused) return
    const active = reads.current
    // Keep both in-flight and settled reads of unchanged sources when another
    // Host's inventory arrives or another Executor is reconfigured.
    const scopes = new Set(routes.map(route => route.scope))
    for (const scope of active.keys()) if (!scopes.has(scope)) active.delete(scope)
    const publish = () => {
      const completed = new Map<string, string[]>()
      for (const [scope, read] of active) if (read.warnings) completed.set(scope, read.warnings)
      setReported(completed)
    }
    publish()
    for (const route of routes) {
      if (active.has(route.scope)) continue
      const read: Read = {}
      active.set(route.scope, read)
      const finish = (warnings: string[]) => {
        if (active.get(route.scope) !== read) return
        read.warnings = warnings
        publish()
      }
      const input = route.input
      void Promise.resolve().then(() => api.sessions.nativeSessions(input)).then(catalog => {
        if (active.get(route.scope) !== read) return
        if (catalog.hostId !== input.hostId || catalog.executorId !== input.executorId || catalog.providerId !== route.providerId) {
          throw new Error('Conversation discovery returned another Host, Executor or Provider.')
        }
        setObserved(previous => mergeLauncherNativeCatalog(previous, route, catalog))
        finish(launcherCatalogWarnings(catalog))
      }).catch(error => finish([presentError(error)]))
    }
  }, [routes, open, paused, refresh])

  const catalogs = useMemo(() => visibleLauncherCatalogs(routes, observed), [routes, observed])
  const discovery = useMemo(() => ({
    total: routes.length,
    pending: routes.filter(route => !reported.has(route.scope)),
    errors: routes.flatMap(route => (reported.get(route.scope) ?? []).map(error => `${route.label}: ${error}`))
  }), [routes, reported])
  return { catalogs, discovery }
}
