import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { AgentMuxError } from './errors.js'
import type { AgentMuxSpatialStateStore } from './spatial-state.js'
import type { FolderDirectoryInspectInput, FolderDirectoryInspection, FolderDirectoryRegistration, FolderDirectoryResource,
  FolderSpaceReceipt } from './space-folder.js'
import { folderWorkspaceBindings } from './space-folder-resources.js'
import type { SpaceAuthoritySource } from './space-authority.js'
import type { FolderSpaceResource } from './space-folder.js'

/** The embedding supplies any configured resources alongside Core directory admissions. */
type FolderCatalogue = { read(): Promise<{ complete: boolean; workspaces: Array<FolderSpaceResource & { closeout?: unknown }> }> }

type Context = { signal?: AbortSignal; assertCurrent?(): void | Promise<void> }
const changed = (): never => { throw new AgentMuxError('The original directory changed. Keep this selection and inspect the same Source directory before another registration.', 'SPACE_DIRECTORY_CHANGED') }
const same = (a: FolderDirectoryResource, b: FolderDirectoryResource) => a.hostId === b.hostId && a.workspacePath === b.workspacePath && a.projectRootPath === b.projectRootPath &&
  a.witness.realPath === b.witness.realPath && a.witness.device === b.witness.device && a.witness.inode === b.witness.inode
export async function withDirectory<T>(path: string, context: Context, use: (witness: FolderDirectoryResource['witness'], current: () => Promise<void>) => Promise<T>) {
  if (!isAbsolute(path)) throw new AgentMuxError('Choose an absolute directory on its original Source.', 'INVALID_CONTROL_REQUEST')
  context.signal?.throwIfAborted(); await context.assertCurrent?.()
  const resolved = await realpath(path), handle = await open(resolved, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat({ bigint: true })
    if (!stat.isDirectory()) throw new AgentMuxError('The selected Source path is not a directory. Existing work is retained.', 'SPACE_DIRECTORY_REQUIRED')
    const witness = { realPath: resolved, device: String(stat.dev), inode: String(stat.ino) }
    const current = async () => {
      context.signal?.throwIfAborted(); await context.assertCurrent?.()
      const named = await realpath(path), check = await open(named, constants.O_RDONLY | constants.O_NONBLOCK)
      try { const info = await check.stat({ bigint: true }); if (!info.isDirectory() || named !== witness.realPath || String(info.dev) !== witness.device || String(info.ino) !== witness.inode) changed() }
      finally { await check.close() }
    }
    await current(); return await use(witness,current)
  } finally { await handle.close() }
}

/** Directory IO remains at the original Files owner; these observations grant no execution or sharing rights. */
export function createHostFolderDirectoryOwner(resources: FolderCatalogue, spatial: AgentMuxSpatialStateStore) {
  function projectRoot(path: string, workspaces: Awaited<ReturnType<FolderCatalogue['read']>>['workspaces'],
    bindings: ReturnType<typeof folderWorkspaceBindings>['workspaces']) {
    const roots = new Set(workspaces.filter(r => !r.closeout && r.hostId === 'local' && r.path === path).map(r => r.repoPath ?? r.path))
    for (const { space } of bindings) roots.add(space.directoryPath)
    if (roots.size > 1) throw new AgentMuxError('This directory has several original Project roots. Choose its exact configured Workspace.', 'SPACE_REGISTRATION_AMBIGUOUS')
    return roots.size ? [...roots][0]! : path
  }
  return {
    async inspect(input: FolderDirectoryInspectInput, source: SpaceAuthoritySource, context: Context = {}): Promise<FolderDirectoryInspection> {
      try {
        return await withDirectory(input.path,context,async (witness,current) => {
          const catalogue = await resources.read(), state = await spatial.read(), graph = state?.graph
          const owned = graph ? folderWorkspaceBindings(graph, { hostId: 'local', workspacePath: input.path }) : { workspaces: [], issues: [] }
          const resource: FolderDirectoryResource = { hostId: 'local', workspacePath: input.path, projectRootPath: projectRoot(input.path, catalogue.workspaces, owned.workspaces), witness }
          if (input.expectedResource && !same(resource,input.expectedResource)) changed()
          const registrations: FolderDirectoryInspection['registrations'] = []
          if (state) for (const { space, zone, admission } of owned.workspaces) {
            if (space.kind !== 'folder' || admission && (admission.runtimeId !== source.runtimeId || !same(admission.directory, resource))) continue
            registrations.push({ reference: { runtimeId: source.runtimeId, spaceId: space.spaceId }, source, zoneId: zone.zoneId, workspaceId: zone.workspaceId,
              revision: state.revision, resource: { hostId: resource.hostId, workspacePath: resource.workspacePath, projectRootPath: resource.projectRootPath },
              ...(admission ? { directory: admission.directory } : {}) })
          }
          await current()
          return { source, resource, registrations, ...(!catalogue.complete || owned.issues.length ? { issue: { code: 'SPACE_RESOURCE_UNAVAILABLE', message: 'Some original resource metadata is unavailable. Current directory observation does not select or register a replacement resource.' } } : {}) }
        })
      } catch (cause) {
        return { source, resource: null, registrations: [], issue: { code: cause instanceof AgentMuxError ? cause.code : typeof (cause as NodeJS.ErrnoException)?.code === 'string' ? (cause as NodeJS.ErrnoException).code! : 'SPACE_DIRECTORY_UNAVAILABLE',
          message: cause instanceof Error ? cause.message : String(cause) } }
      }
    },
    async register(input: FolderDirectoryRegistration, source: SpaceAuthoritySource, context: Context = {}): Promise<FolderSpaceReceipt> {
      return await withDirectory(input.directory.workspacePath,context,async (witness,current) => {
        if (!same({ ...input.directory,witness },input.directory)) changed()
        const saved = await spatial.registerDirectory(input,async (_graph, bindings) => {
          const catalogue = await resources.read(), matching = catalogue.workspaces.filter(r => !r.closeout && r.hostId === input.directory.hostId && r.path === input.directory.workspacePath && (r.repoPath ?? r.path) === input.directory.projectRootPath)
          if (projectRoot(input.directory.workspacePath, catalogue.workspaces, bindings) !== input.directory.projectRootPath) changed()
          if (!catalogue.complete && !matching.length) throw new AgentMuxError('Original resource metadata is unavailable for this new directory. Keep its frozen selection and inspect the Source; no replacement identity was minted.', 'SPACE_RESOURCE_UNAVAILABLE')
          return catalogue.workspaces.filter(r => !r.closeout)
        },current)
        await current()
        return { reference: { runtimeId: source.runtimeId, spaceId: saved.spaceId }, source, zoneId: saved.zoneId, workspaceId: saved.workspaceId,
          revision: saved.state.revision, created: saved.created, diskDurability: 'confirmed', resource: { hostId: input.directory.hostId, workspacePath: input.directory.workspacePath, projectRootPath: input.directory.projectRootPath }, directory: input.directory }
      })
    }
  }
}
export { LOCAL_FILE_LIST_SOURCE } from './workspace-file-list.js'
