import type { AppConfig, NativeAgentSessionsInput, NativeAgentSessionsResult, WorkspaceRecord } from '../../../shared/contracts'
import type { HostExecutorInventoryState } from '../store'
import { hostExecutorInventoryMatches } from './executors'

export function launcherNativeLocatorKey(source: import('@agentmux/core').AgentNativeResumeSource): string {
  const handle = source.nativeHandle
  return JSON.stringify([source.workspacePath, handle.providerId, handle.sessionId, handle.transcriptPath])
}
export function launcherNativeSourceKey(source: import('@agentmux/core').AgentNativeResumeSource): string {
  return JSON.stringify([launcherNativeLocatorKey(source), source.revision])
}

type ExecutorSource = NonNullable<NativeAgentSessionsResult['executorSource']>
type DiscoveryRoute = { input: NativeAgentSessionsInput; address: string; scope: string; label: string; providerId: string; expectedSource?: ExecutorSource }
export type ObservedLauncherCatalog = { route: DiscoveryRoute; catalog: NativeAgentSessionsResult }

function sameExecutorSource(left: ExecutorSource | undefined, right: ExecutorSource | undefined): boolean {
  return Boolean(left && right && left.runtimeId === right.runtimeId && left.configRevision === right.configRevision)
}

/** Refreshed Settings objects do not invalidate an unchanged native source query. */
export function launcherNativeDiscovery(config: AppConfig | null, workspace: WorkspaceRecord | undefined, scope: 'project' | 'global',
  inventories: Readonly<Record<string, HostExecutorInventoryState>>) {
  const hosts = config?.hosts.filter(host => scope === 'global' || !workspace || host.id === workspace.hostId) ?? []
  const hostAddress = (host: AppConfig['hosts'][number]) => host.kind === 'local' ? [host.id, host.kind]
    : [host.id, host.kind, host.hostname, host.user, host.port, host.identityFile, host.remoteCommand, host.remoteSocketPath, host.runtimeId]
  const remoteHosts = hosts.filter(host => host.kind === 'ssh')
  const routes: DiscoveryRoute[] = hosts.flatMap(host => {
    const owner = hostAddress(host)
    const route = (executorId: string, providerId: string, label: string, revision: unknown, expectedSource?: ExecutorSource): DiscoveryRoute => {
      const address = JSON.stringify([owner, executorId, providerId])
      return { input: { hostId: host.id, executorId }, address, scope: JSON.stringify([address, revision]), providerId,
        label: `${host.label} · ${label}`, ...(expectedSource ? { expectedSource } : {}) }
    }
    if (host.kind === 'local') return Object.entries(config?.executors ?? {}).map(([id, executor]) =>
      route(id, executor.providerId, executor.label, [executor.command, executor.args, Object.entries(executor.env).sort(([a], [b]) => a.localeCompare(b))]))
    const inventory = inventories[host.id]
    if (!hostExecutorInventoryMatches(inventory, host) || !inventory.result) return []
    const { runtimeId, executors } = inventory.result
    return executors.map(executor => {
      const source = { runtimeId, configRevision: executor.configRevision }
      return route(executor.executorId, executor.providerId, executor.label, source, source)
    })
  })
  const inventoryErrors = remoteHosts.flatMap(host => {
    const inventory = inventories[host.id]
    return hostExecutorInventoryMatches(inventory, host) && inventory.state === 'error' ? [`${host.label}: ${inventory.detail ?? 'Executor inventory unavailable'}`] : []
  })
  const inventoryPending = remoteHosts.some(host => {
    const inventory = inventories[host.id]
    return !hostExecutorInventoryMatches(inventory, host) || inventory.state === 'idle' || inventory.state === 'checking'
  })
  return { routes, key: JSON.stringify(routes.map(route => route.scope)), remoteHosts,
    remoteKey: JSON.stringify(remoteHosts.map(hostAddress)), inventoryErrors, inventoryPending }
}

export function launcherDiscoveryKey(input: NativeAgentSessionsInput): string { return JSON.stringify([input.hostId, input.executorId]) }

export function visibleLauncherCatalogs(routes: readonly DiscoveryRoute[], observed: readonly ObservedLauncherCatalog[]): NativeAgentSessionsResult[] {
  const planned = new Map(routes.map(route => [route.address, route]))
  return observed.flatMap(({ route, catalog }) => {
    const current = planned.get(route.address)
    return current && (current.scope === route.scope || sameExecutorSource(current.expectedSource, catalog.executorSource)) ? [catalog] : []
  })
}

/** One completed source is published immediately; partial reads retain prior known candidates. */
export function mergeLauncherNativeCatalog(previous: ObservedLauncherCatalog[], route: DiscoveryRoute, catalog: NativeAgentSessionsResult): ObservedLauncherCatalog[] {
  const key = launcherDiscoveryKey(route.input)
  const old = previous.find(value => value.route.address === route.address)?.catalog
  let next = catalog
  if (catalog.issues.length && old && sameExecutorSource(old.executorSource, catalog.executorSource)) {
    const sessions = new Map(old.sessions.map(entry => [launcherNativeLocatorKey(entry.source), entry]))
    for (const entry of catalog.sessions) sessions.set(launcherNativeLocatorKey(entry.source), entry)
    next = { ...catalog, sessions: [...sessions.values()] }
  }
  return [...previous.filter(value => launcherDiscoveryKey(value.route.input) !== key), { route, catalog: next }]
}

export function launcherCatalogWarnings(catalog: NativeAgentSessionsResult): string[] {
  const groups = new Map<string, { count: number; message: string }>()
  for (const issue of catalog.issues) {
    const group = groups.get(issue.code) ?? { count: 0, message: issue.message }
    group.count += 1
    groups.set(issue.code, group)
  }
  return [...groups.values()].map(group => group.count === 1 ? group.message
    : `${group.count} discovery notices: ${group.message}`)
}
