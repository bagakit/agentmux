import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import type { AgentMuxRpcCallContext, AgentMuxSpatialStateStore } from '@agentmux/core'
import { projectTemplateEntries, type ProjectTemplateParams, type ProjectTemplateResult } from '@agentmux/core/control'
import { projectZoneTopic } from '@agentmux/core/spatial-graph'
import { parseFileCreateResult, parseFileMkdirResult, parseFileMutationInspectResult,
  type AgentMuxRpcFilesOwner, type FileEntryWitness, type FileWriteContext } from '@agentmux/core/files'
import { confirmsProjectFile, projectFileResource } from './project-resource.js'

const readme = '# Knowledge\n\n## Context\n\n## Sources\n\n[References](refs/)\n\n## Results\n\n[Outcomes](outcome/)\n'
type Item = ProjectTemplateResult['items'][number]
type TemplateContext = AgentMuxRpcCallContext & FileWriteContext
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const reason = (error: unknown) => error instanceof Error ? error.message : String(error)
const generation = (entry: FileEntryWitness) => [entry.device, entry.inode, entry.birthtimeNs]
const sameGeneration = (a: FileEntryWitness, b: FileEntryWitness) =>
  a.device === b.device && a.inode === b.inode && a.birthtimeNs === b.birthtimeNs
const witness = (entry: FileEntryWitness) => [...generation(entry), entry.size, entry.ctimeNs, entry.mtimeNs]

/** Use the original Files operations. The preview is a directory precondition, never a grant. */
export async function applyProjectTemplate(
  raw: ProjectTemplateParams, files: AgentMuxRpcFilesOwner,
  spatial: Pick<AgentMuxSpatialStateStore, 'readProjectZone'>, context?: TemplateContext
): Promise<ProjectTemplateResult> {
  const params = structuredClone(raw), { action, spaceId, resource, topicId } = params
  const { hostId, workspaceId, workspacePath, zoneId, zonePath } = resource
  const entries = projectTemplateEntries(topicId)
  const items: Item[] = entries.map(({ path, kind }) => ({ path, kind, status: 'unknown' }))
  const operationId = params.action === 'preview' ? undefined : params.operationId
  const reply: ProjectTemplateResult = { action, spaceId, resource, items, ...(topicId ? { topicId } : {}), ...(operationId ? { operationId } : {}) }
  const actor = context?.actor ?? context?.principal
  const base = { spaceId, zoneId, expectedResource: { hostId, workspaceId, workspacePath } }
  const changed = (): never => {
    throw new Error('The original project or directory binding changed. Check the original Zone.')
  }
  const original = async (path: string) => {
    context?.signal?.throwIfAborted()
    await context?.assertCurrent?.()
    const point = await spatial.readProjectZone(zoneId, spaceId)
    context?.signal?.throwIfAborted()
    if (!point) return changed()
    if (topicId) {
      const zone = point.zones.find(value => value.zoneId === zoneId)
      const topic = zone && projectZoneTopic(point, zone)
      if (topic?.source !== 'directory' || topic.topicId !== topicId || topic.ownerSpaceId !== spaceId) return changed()
    }
    return projectFileResource(point, spaceId, resource, path, changed)
  }
  const check = async (path: string) => {
    const expected = await original(path)
    if (!files.stat) throw new Error('The original Files path owner is unavailable.')
    const { resource: actual, result } = await files.stat({ ...base, path })
    if (result.status !== 'observed') throw new Error(result.message)
    if (!confirmsProjectFile(actual, expected))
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
    // Each parent must be an observed directory or the exact object from our mkdir receipt.
    const parents = new Map<string, FileEntryWitness>([['.', entry.witness]])
    const root = directory.observation.root
    const target = async (path: string) => {
      const observed = await check(path)
      const parent = parents.get(posix.dirname(path))
      const current = observed.observation
      if (!parent || !sameGeneration(current.root, root) || !sameGeneration(current.parent, parent) ||
          topicId && current.parentPath !== posix.dirname(observed.expected.path))
        throw new Error('The original directory was replaced. Check the original files.')
      return observed
    }
    const verifyParents = async () => {
      if (!topicId) return
      for (const [path, pinned] of parents) {
        if (path === '.') continue
        const { entry } = (await target(path)).observation
        if (entry.kind !== 'directory' || !sameGeneration(entry.witness, pinned))
          throw new Error('The original Topic directory changed. Check the original files.')
      }
    }
    const operation = (path: string) => 'knowledge-template-' + digest([operationId, path])
    let empty = true
    if (!topicId && action !== 'inspect') {
      const listing = await files.list({ ...base, path: '.', mode: 'directory', limit: 1 })
      if (listing.result.status !== 'directory-listed' || !confirmsProjectFile(listing.resource, directory.expected))
        return stopped(listing.result.status === 'unknown' ? listing.result.message : 'The original directory listing is unconfirmed.')
      empty = listing.result.complete && listing.result.entries.length === 0
    }

    // The plan is parent-first. Missing parents imply absence without probing a non-existent tree.
    for (const item of items) {
      const parent = posix.dirname(item.path)
      if (!parents.has(parent)) {
        if (items.some(value => value.path === parent && value.status === 'absent')) item.status = 'absent'
        continue
      }
      try {
        const { expected, observation } = await target(item.path)
        const current = observation.entry
        if (topicId && current.kind !== 'absent' && current.kind !== item.kind)
          return stopped('A template path is a link or another type of entry. Existing content was kept.')
        item.status = current.kind === 'absent' ? 'absent' : 'exists'
        if (current.kind === 'directory') parents.set(item.path, current.witness)
        if (action !== 'inspect') {
          if (item.status === 'exists') item.message = 'Already present. No replacement was requested.'
          continue
        }
        item.message = 'Current path observation only. This does not confirm the earlier creation.'
        if (item.kind === 'directory' && files.inspectMutation && actor) {
          const request = { ...base, expectedResource: expected, path: item.path, operationId: operation(item.path) }
          const { result } = parseFileMutationInspectResult(await files.inspectMutation(request, { ...context, actor }), request)
          if (result.action === 'mkdir' && result.filesystem === 'created' && result.createdWitness &&
              sameGeneration(result.original.expected.root, root) && sameGeneration(result.original.expected.parent, observation.parent) &&
              current.kind === 'directory' && sameGeneration(result.createdWitness, current.witness)) {
            item.message = 'Original directory creation observed. Inspection does not confirm the original disk acknowledgement.'
          } else item.message = result.message ?? 'The original creation is unconfirmed. Check the current directory.'
        }
      } catch (error) {
        if (action !== 'inspect') throw error
        item.message = reason(error)
      }
    }
    if (action === 'inspect') return reply
    if (!empty || items.some((item, index) => item.status !== 'absent' && !entries[index]!.reusable))
      return stopped(topicId ? 'This Topic folder already exists. Existing content was kept.' : 'Choose an empty directory. Existing content was kept.')
    if (!files.mkdir || directory.observation.implementation.mkdir !== 'native-no-replace' ||
        [...parents.values()].some(parent => !parent.birthtimeNs))
      return stopped('The original Files owner cannot confirm no-replace creation for this directory.')
    const paths = items.map(item => item.path)
    const pinned = digest([generation(root), generation(entry.witness)])
    const targetState = topicId ? [...parents].map(([path, value]) => [path, generation(value)]) : witness(entry.witness)
    const token = digest([spaceId, hostId, workspaceId, workspacePath, zoneId, zonePath, pinned, targetState, paths, readme])
    if (params.action === 'preview') return { ...reply, preview: token }
    if (!actor || (actor.kind === 'agent' && !context?.callerHostId)) return stopped('The original Files actor is unavailable.')
    if (token !== params.expectedPreview) return stopped('The original preview changed. Check the directory and preview again.')

    // Directory operations carry a durable operation identity. Publish the ordinary file last.
    const pending = items.filter(item => item.status === 'absent')
    for (const item of pending.sort((a, b) => Number(a.kind === 'file') - Number(b.kind === 'file'))) {
      try {
        const { path } = item
        await verifyParents()
        const { expected, observation } = await target(path)
        if (observation.entry.kind !== 'absent') {
          item.status = observation.entry.kind === item.kind ? 'exists' : 'failed'
          item.message = 'This path appeared after preview. Existing content was kept.'
        } else if (item.kind === 'directory') {
          await original(path)
          const request = { ...base, path, expectedResource: expected, operationId: operation(path),
            expected: { root: observation.root, parent: observation.parent }, expectedAbsent: true as const }
          const { result } = parseFileMkdirResult(await files.mkdir(request, { ...context, actor }), request)
          if (result.filesystem === 'created' && result.durability === 'confirmed' && result.createdWitness) {
            item.status = 'created'
            parents.set(path, result.createdWitness)
          } else {
            item.status = result.filesystem === 'not-applied' ? 'failed' : 'unknown'
            item.message = result.message ?? 'Inspect the original directory operation before continuing.'
          }
        } else {
          const request = { ...base, path, expectedResource: expected, content: readme, expectedRevision: null }
          const receipt = await files.create(request, {
            ...context, actor,
            ...(topicId ? { expectedCreateScope: { root: observation.root, parent: observation.parent } } : {}),
            beforeWrite: async () => {
              await context?.beforeWrite?.()
              await verifyParents()
              await target(path)
              await original(path)
            }
          })
          const { result } = parseFileCreateResult(receipt, request)
          item.status = result.status === 'written' ? 'created' : result.status === 'unknown' ? 'unknown' : 'failed'
          if (result.status !== 'written') item.message = result.status === 'conflict' ? 'A file already exists. The original was kept.' : result.message
          else if (topicId) {
            await verifyParents()
            if ((await target(path)).observation.entry.kind !== 'file')
              throw new Error('The original Topic file is no longer confirmed. Check the folder before continuing.')
          }
        }
      } catch (error) { item.status = 'unknown'; item.message = reason(error) }
      if (item.status !== 'created') {
        for (const remaining of pending) if (remaining.status === 'absent') remaining.message = 'Not attempted. Check the earlier result first.'
        return stopped(item.message ?? 'Inspect the original operation and remaining files.')
      }
    }
    return reply
  } catch (error) { return stopped(reason(error)) }
}
