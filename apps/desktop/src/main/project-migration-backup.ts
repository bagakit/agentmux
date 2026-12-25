import { fileSourceDisplayWorkspaceId } from '../shared/file-source-scope.js'
import { createHash } from 'node:crypto'
import { mkdir, open, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { durableWriteFile, type AgentMuxSpatialStateStore } from '@agentmux/core'
import type { SshHostConfig, WorkspaceRecord } from '../shared/contracts.js'
import type { WorkbenchUserStateStore } from './workbench-user-state.js'

export const migrationDigest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
type Spatial = NonNullable<Awaited<ReturnType<AgentMuxSpatialStateStore['read']>>>
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const select = (v: unknown, use: (key: string, item: unknown) => boolean) =>
  Object.fromEntries(Object.entries(object(v) ? v : {}).filter(([key, item]) => use(key, item)))

/** Export original references, never runnable requests on the destination. Keep
 * scope structural: mentioning an old path in another Agent's text is not a link. */
export function captureProjectWorkface(source: SshHostConfig, workspaces: WorkspaceRecord[], snapshot: Spatial, body: string | null) {
  const { graph } = snapshot
  const spaces = graph.spaces.filter(s => s.hostId === source.id)
  const zones = graph.zones.filter(z => z.hostId === source.id)
  const spaceIds = new Set(spaces.map(s => s.spaceId)), zoneIds = new Set(zones.map(z => z.zoneId))
  const workspaceIds = new Set([...workspaces.map(w => w.id), ...zones.map(z => z.workspaceId)])
  const tabs = graph.tabs.filter(tab => tab.zoneId !== null && zoneIds.has(tab.zoneId) || workspaceIds.has(tab.workspaceId))
  const tabIds = new Set(tabs.map(tab => tab.tabId))
  const regions = graph.regions.filter(region => tabIds.has(region.tabId))
  const regionIds = new Set(regions.map(r => r.regionId))
  const sessions = new Set(regions.flatMap(r => r.agentSessionId ? [r.agentSessionId] : []))
  for (const region of regions) {
    const data = graph.resources?.['region:' + region.regionId]
    if (!object(data)) continue
    const view = data.agentPresentation
    if (object(view) && view.agentSessionId === region.agentSessionId && view.hostId === source.id &&
        typeof view.sessionId === 'string') sessions.add(view.sessionId)
  }
  const belongs = (key: string) => workspaceIds.has(key) || tabIds.has(key) || regionIds.has(key) || spaceIds.has(key) || zoneIds.has(key)
  const bound = (v: unknown) => object(v) && (v.hostId === source.id || v.executionHostId === source.id ||
    ['workspaceId','executionWorkspaceId','sourceWorkspaceId','regionId','tabId','zoneId','spaceId'].some(k => typeof v[k] === 'string' && belongs(v[k])))
  const ownedKey = (key: string) => {
    if (belongs(key) || sessions.has(key)) return true
    const delimiter = key.indexOf('\0')
    if (delimiter >= 0) return workspaceIds.has(fileSourceDisplayWorkspaceId(key.slice(0, delimiter)))
    if (!key.startsWith('[')) return false
    try {
      const parts: unknown = JSON.parse(key)
      return Array.isArray(parts) && (source.runtimeId && parts[0] === source.runtimeId || parts[1] === source.id)
    } catch { return false }
  }
  const saved: unknown = body === null ? { state: {} } : JSON.parse(body)
  if (!object(saved) || !object(saved.state)) throw Error('The original saved workface could not be read. No folders were registered.')
  const state = saved.state
  const related = (key: string, item: unknown) => ownedKey(key) || bound(item) ||
    object(item) && [item.request, item.space, item.resource, item.target].some(bound)
  const launcher = object(saved.desktopFragments) && object(saved.desktopFragments.launcher) &&
    object(saved.desktopFragments.launcher.state) ? saved.desktopFragments.launcher.state : {}
  const drafts = select(launcher.drafts, (id, draft) =>
    related(id, draft) || id.startsWith('region:') && regionIds.has(id.slice(7)) ||
    object(draft) && object(draft.sourceExecution) &&
    [draft.sourceExecution.project, draft.sourceExecution.target, draft.sourceExecution.agentTarget].some(bound))
  const client = Object.fromEntries(['tabs','layouts','pendingAgentLaunches','spatialRequests','agentComposerDrafts',
    'agentComposerHistory','noticeReadReceipts','retainedDocumentDrafts','dirtyDocuments','documents'].map(k => [k, select(state[k], related)]))
  const restored = object(state.restoredWorkbench) ? state.restoredWorkbench : {}
  const resourceIds = new Set([...zones.map(z => 'zone:' + z.zoneId), ...tabs.map(t => 'tab:' + t.tabId),
    ...regions.map(r => 'region:' + r.regionId), ...spaces.map(s => 'space:' + s.spaceId)])
  return {
    schema: 'agentmux.project-workface.v1', source, workspaces,
    graph: { spaces, zones, projectGroups: graph.projectGroups?.filter(g => g.projectIds.some(id => spaceIds.has(id))),
      bindings: graph.bindings.filter(b => spaceIds.has(b.spaceId) || zoneIds.has(b.zoneId)),
      tabs, regions, layouts: select(graph.layouts, id => workspaceIds.has(id)), tabLayouts: select(graph.tabLayouts, id => tabIds.has(id)),
      resources: select(graph.resources, key => resourceIds.has(key)) },
    launcher: { drafts, executors: select(launcher.executors, related) },
    client: { ...client, restoredWorkbench: { tabs: select(restored.tabs, related), layouts: select(restored.layouts, related) },
      agentSteerQueues: select(state.agentSteerQueues, ownedKey) }
  }
}

export async function backUpProjectWorkface(directory: string, source: SshHostConfig, workspaces: WorkspaceRecord[],
  spatial: Pick<AgentMuxSpatialStateStore,'read'>, user: Pick<WorkbenchUserStateStore,'read'>) {
  const snapshot = await spatial.read()
  if (!snapshot) throw Error('The original workface is unavailable. Restore its storage before migrating projects.')
  const payload = captureProjectWorkface(source, workspaces, snapshot, await user.read())
  const digest = migrationDigest(payload)
  // Stable content address, independent of unrelated graph revisions and new destination registrations.
  const path = join(directory, digest + '.json')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const bytes = JSON.stringify({ digest, payload }) + '\n'
  const previous = await readFile(path, 'utf8').catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return null
    throw e
  })
  if (previous === null) await durableWriteFile(path, bytes, { mode: 0o600, requireDirectorySync: true })
  if ((previous ?? await readFile(path, 'utf8')) !== bytes) throw Error('Backup verification failed. The original backup and all projects were retained.')
  // A previous rename may have succeeded without a durable directory receipt.
  if (previous !== null) {
    const parent = await open(directory, 'r')
    try { await parent.sync() } finally { await parent.close() }
  }
  return path
}
