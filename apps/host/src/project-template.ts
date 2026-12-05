import { createHash } from 'node:crypto'
import type { AgentMuxRpcCallContext, AgentMuxSpatialStateStore } from '@agentmux/core'
import type { ProjectTemplateParams, ProjectTemplateResult } from '@agentmux/core/control'
import type { AgentMuxRpcFilesOwner, FileEntryWitness, FileReadResource, FileWriteContext } from '@agentmux/core/files'
import { zoneFileResource } from './file-resource-model.js'

const readme = '# Knowledge\n\n## Context\n\n## Sources\n\n[References](refs/)\n\n## Results\n\n[Outcomes](outcome/)\n'
const paths = ['README.md', 'refs', 'outcome'] as const
type Item = ProjectTemplateResult['items'][number]
type TemplateContext = AgentMuxRpcCallContext & FileWriteContext
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const reason = (error: unknown) => error instanceof Error ? error.message : String(error)
const generation = (entry: FileEntryWitness) => [entry.device, entry.inode, entry.birthtimeNs]
const witness = (entry: FileEntryWitness) => [...generation(entry), entry.size, entry.ctimeNs, entry.mtimeNs]

/** Use the original Files operations. The preview is a directory precondition, never a grant. */
export async function applyProjectTemplate(
  raw: ProjectTemplateParams, files: AgentMuxRpcFilesOwner,
  spatial: Pick<AgentMuxSpatialStateStore, 'readSpaceZone'>, context?: TemplateContext
): Promise<ProjectTemplateResult> {
  const params = structuredClone(raw), { action, spaceId, resource } = params
  const { hostId, workspaceId, workspacePath, zoneId, zonePath } = resource
  const items: Item[] = paths.map(path => ({ path, kind: path === 'README.md' ? 'file' : 'directory', status: 'unknown' }))
  const operationId = params.action === 'preview' ? undefined : params.operationId
  const reply: ProjectTemplateResult = { action, spaceId, resource, items, ...(operationId ? { operationId } : {}) }
  const actor = context?.actor ?? context?.principal
  const base = { spaceId, zoneId, expectedResource: { hostId, workspaceId, workspacePath } }
  const original = async () => {
    context?.signal?.throwIfAborted()
    await context?.assertCurrent?.()
    const point = await spatial.readSpaceZone(zoneId, spaceId)
    context?.signal?.throwIfAborted()
    const zone = point?.zones.find(z => z.zoneId === zoneId)
    if (!zone || !point?.spaces.some(s => s.spaceId === spaceId && s.kind === 'folder' && s.hostId === hostId) ||
        !point.bindings.some(b => b.spaceId === spaceId && b.zoneId === zoneId) ||
        zone.workspaceId !== workspaceId || zone.hostId !== hostId || zone.directoryPath !== zonePath ||
        (zone.kind !== 'directory' && zone.kind !== 'worktree'))
      throw new Error('The original project or directory binding changed. Check the original Zone.')
    return zone
  }
  const check = async (path: string) => {
    const zone = await original()
    if (!files.stat) throw new Error('The original Files path owner is unavailable.')
    const mapped = zoneFileResource({ id: workspaceId, hostId, path: workspacePath }, zone, path)
    const expected: FileReadResource = { ...resource, path: mapped.path }
    const { resource: actual, result } = await files.stat({ ...base, path })
    if (result.status !== 'observed') throw new Error(result.message)
    if (!actual || actual.logicalDirectory !== undefined || Object.keys(expected).some(key =>
      expected[key as keyof FileReadResource] !== actual[key as keyof FileReadResource]))
      throw new Error('The original Files target changed. Recheck this project directory.')
    return { expected, observation: result.observation }
  }
  const stopped = (issue: string) => {
    for (const item of items) if (item.status === 'unknown' && !item.message) item.message = issue
    return { ...reply, issue }
  }

  try {
    const directory = await check('.')
    const entry = directory.observation.entry
    if (entry.kind !== 'directory') return stopped('Choose an existing directory, not a link or a file.')
    const pinned = digest([generation(directory.observation.root), generation(entry.witness)])
    const target = async (path: string) => {
      const observed = await check(path)
      const { root, parent } = observed.observation
      if (digest([generation(root), generation(parent)]) !== pinned)
        throw new Error('The original directory was replaced. Check the original files.')
      return observed
    }
    const operation = (path: string) => 'knowledge-template-' + digest([operationId, path])
    if (params.action === 'inspect') {
      for (const item of items) {
        try {
          const { expected, observation } = await target(item.path)
          item.status = observation.entry.kind === 'absent' ? 'absent' : 'exists'
          item.message = 'Current path observation only. This does not confirm the earlier creation.'
          if (item.kind === 'directory' && files.inspectMutation && actor) {
            const { result } = await files.inspectMutation({ ...base, expectedResource: expected, path: item.path,
              operationId: operation(item.path) }, { ...context, actor })
            if (result.action === 'mkdir' && result.filesystem === 'created' && result.createdWitness &&
                digest([generation(result.original.expected.root), generation(result.original.expected.parent)]) === pinned &&
                observation.entry.kind === 'directory' && digest(generation(result.createdWitness)) === digest(generation(observation.entry.witness))) {
              item.message = 'Original directory creation observed. Inspection does not confirm the original disk acknowledgement.'
            } else item.message = result.message ?? 'The original creation is unconfirmed. Check the current directory.'
          }
        } catch (error) { item.message = reason(error) }
      }
      return reply
    }

    const listing = await files.list({ ...base, path: '.', mode: 'directory', limit: 1 })
    if (listing.result.status !== 'directory-listed' || listing.resource?.zonePath !== zonePath ||
        listing.resource.path !== directory.expected.path) return stopped(listing.result.status === 'unknown' ? listing.result.message : 'The original directory listing is unconfirmed.')
    const empty = listing.result.complete && listing.result.entries.length === 0
    for (const item of items) {
      const { observation } = await target(item.path)
      item.status = observation.entry.kind === 'absent' ? 'absent' : 'exists'
      if (item.status === 'exists') item.message = 'Already present. No replacement was requested.'
    }
    if (!empty || items.some(item => item.status !== 'absent')) return stopped('Choose an empty directory. Existing content was kept.')
    if (!files.mkdir || directory.observation.implementation.mkdir !== 'native-no-replace' || !entry.witness.birthtimeNs)
      return stopped('The original Files owner cannot confirm no-replace creation for this directory.')
    const token = digest([spaceId, hostId, workspaceId, workspacePath, zoneId, zonePath, pinned, witness(entry.witness), paths, readme])
    if (params.action === 'preview') return { ...reply, preview: token }
    if (!actor || (actor.kind === 'agent' && !context?.callerHostId)) return stopped('The original Files actor is unavailable.')
    if (token !== params.expectedPreview) return stopped('The original preview changed. Check the directory and preview again.')

    // Directory operations carry a durable operation identity. Publish the ordinary file last.
    for (const item of [...items.slice(1), items[0]!]) {
      try {
        const { path } = item
        const { expected, observation } = await target(path)
        if (observation.entry.kind !== 'absent') {
          item.status = 'exists'
          item.message = 'This path appeared after preview. Existing content was kept.'
        } else if (item.kind === 'directory') {
          await original()
          const { result } = await files.mkdir({ ...base, path, expectedResource: expected, operationId: operation(path),
            expected: { root: observation.root, parent: observation.parent }, expectedAbsent: true }, { ...context, actor })
          item.status = result.filesystem === 'created' && result.durability === 'confirmed' ? 'created'
            : result.filesystem === 'not-applied' ? 'failed' : 'unknown'
          if (item.status !== 'created') item.message = result.message ?? 'Inspect the original directory operation before continuing.'
        } else {
          const { result } = await files.create({ ...base, path, expectedResource: expected, content: readme, expectedRevision: null },
            { ...context, actor, beforeWrite: async () => { await context?.beforeWrite?.(); await target(path); await original() } })
          item.status = result.status === 'written' ? 'created' : result.status === 'unknown' ? 'unknown' : 'failed'
          if (result.status !== 'written') item.message = result.status === 'conflict' ? 'A file already exists. The original was kept.' : result.message
        }
      } catch (error) { item.status = 'unknown'; item.message = reason(error) }
      if (item.status !== 'created') {
        for (const pending of items) if (pending.status === 'absent') pending.message = 'Not attempted. Check the earlier result first.'
        return stopped(item.message ?? 'Inspect the original operation and remaining files.')
      }
    }
    return reply
  } catch (error) { return stopped(reason(error)) }
}
