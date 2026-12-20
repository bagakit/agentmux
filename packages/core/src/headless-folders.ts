import type { AgentMuxClient } from './client.js'
import { createHostFolderDirectoryOwner } from './space-folder-owner.js'
import { folderDirectoryFacts } from './space-folder-resources.js'
import { AgentMuxSpatialStateStore } from './spatial-state.js'
import type { AgentMuxRpcSnapshot } from './public-rpc.js'
import type { AgentMuxRpcServiceOptions } from './public-rpc-service.js'
import { headlessFolderFiles } from './headless-folder-files.js'

/** A standalone runtime has no Desktop configuration. Its only local directory
 * resources are admissions made by the original owner on this exact Runtime. */
export function headlessFolders(spatial: AgentMuxSpatialStateStore, runtimeId: string, client: Pick<AgentMuxClient, 'runtimeProjection'>) {
  async function catalogue() {
    const state = await spatial.read()
    const { folders, issues } = state ? folderDirectoryFacts(state.graph) : { folders: [], issues: [] }
    const own = folders.filter(f => f.runtimeId === runtimeId && f.resource.hostId === 'local')
    return { folders: own, complete: !issues.length && folders.length === own.length }
  }
  return {
    spatialState: spatial,
    spatialFolderDirectory: createHostFolderDirectoryOwner({ async read() {
      const { folders, complete } = await catalogue()
      return { workspaces: folders.map(f => f.resource), complete }
    } }, spatial),
    files: headlessFolderFiles(spatial, runtimeId),
    async snapshot(input) {
      const wanted = (key: 'projects' | 'workspaces' | 'topics' | 'motes') => !input.include || input.include.includes(key)
      const unavailableSources = (['topics', 'motes'] as const).filter(wanted).map(source => ({
        source, code: 'FILESYSTEM_SCOPE_UNAVAILABLE', message: 'This device does not supply the original Topic or Mote catalogue.',
        recovery: 'Connect its original configuration owner.'
      }))
      if (!wanted('workspaces') && !wanted('projects')) return { unavailable: unavailableSources }
      const { folders, complete } = await catalogue()
      const workspaces = folders.filter(f => (!input.projectId || input.projectId === f.spaceId) &&
        (!input.workspaceId || input.workspaceId === f.resource.id)).map(({ spaceId, resource: w }) => ({
          hostId: w.hostId, workspaceId: w.id, name: w.name, projectId: spaceId, path: w.path,
          kind: w.kind ?? 'folder', repoPath: w.repoPath ?? null, branch: w.branch ?? null
        }))
      const unavailable: AgentMuxRpcSnapshot['unavailable'] = [...unavailableSources]
      if (!complete) for (const source of (['projects', 'workspaces'] as const).filter(wanted)) {
        unavailable.push({ source, code: 'SPACE_RESOURCE_UNAVAILABLE', message: 'Some original Folder registrations are unconfirmed.',
          recovery: 'Inspect the original device and Folder.' })
      }
      if (!wanted('projects')) return { workspaces, unavailable }
      const active = new Map<string, string[]>()
      if (workspaces.length) try {
        for (const subject of (await client.runtimeProjection()).subjects) {
          if (subject.kind !== 'agent' || subject.run.state !== 'running') continue
          const ids = active.get(subject.workspacePath) ?? []
          ids.push(subject.agentSession.agentSessionId)
          active.set(subject.workspacePath, ids)
        }
      } catch {
        unavailable.push({ source: 'projects', code: 'AGENT_DISCOVERY_PARTIAL', message: 'Active project Agents are unconfirmed.',
          recovery: 'Check the original Runtime and read its projects again.' })
      }
      const projects = [...new Map(workspaces.map(({ workspaceId: _, ...w }) =>
        [w.projectId, { ...w, activeAgentSessionIds: active.get(w.path) ?? [] }])).values()]
      return { projects, workspaces, unavailable }
    }
  } satisfies AgentMuxRpcServiceOptions
}
