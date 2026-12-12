import { useEffect, useMemo, type ReactElement } from 'react'
import type { ComposerSuggestion } from '@agentmux/client-ui/components/AgentComposer'
import { encodeSemanticReference } from '@agentmux/client-ui/composer-semantic-reference'
import { SemanticIcon, type SemanticIconId } from '@agentmux/client-ui/icons'
import type { AgentMuxRpcParams } from '@agentmux/core'
import type { CapsuleInspection } from '@agentmux/core/capsule'
import type { AgentMuxZoneFact } from '@agentmux/core/control'
import type { ProjectTopicFact } from '@agentmux/core/spatial-graph'
import { formatAmuxObjectLink, parseAmuxObjectLink } from '@agentmux/core/sharing'
import { noteContentInCatalogScope } from '@agentmux/core/notebook-observation'
import { zoneFileResource } from '@agentmux/host/file-resource-model'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { WorkspaceRecord } from '../../../shared/contracts'
import { ComposerBrowserPreview } from '../components/ComposerBrowserPreview'
import { materialGroupLimit, type MaterialFilter } from './composer-material-filter'
import { api } from './api'
import { desktopProjectCatalog } from './project-topic-navigation'
import { scratchTopicsForConfig } from './scratch-topic-snapshots'
import { workbenchNavigationSources } from './workbench-navigation-catalog'
import { useComposerDirectory } from './use-composer-directory'
import { useAppStoreWhen } from './use-observed-app-store'
import { useBrowserDirectory } from './use-browser-directory'

type Input = {
  active: boolean
  query: string
  filter?: MaterialFilter
  page?: number
  scope: string
  workspace: WorkspaceRecord | undefined
  recipientHostId?: string | undefined
}

type Group = Exclude<MaterialFilter, 'All' | 'Files / Folders'>
type Material = {
  group: Group
  id: string
  label: string
  description: string
  icon: SemanticIconId | ReactElement
  reference: string
  updatedAt?: number
  search?: string
  unavailable?: string | undefined
  resolve?: () => Promise<string>
}

type DesktopIdentity = { desktopHostId: string | undefined; desktopRuntimeId: string | undefined }
type Directory = { rows: Material[]; issue?: string | undefined }
const EMPTY: Material[] = []

// Keep the authoritative link intact. The adjacent JSON describes how to read it and
// which observations to check. Never turn a title or an object ID into shell syntax.
type ReadMethod = 'notebook.inspect' | 'browser.targets' | 'topic.knowledge.project' | 'topic.knowledge.ls' | 'file.list' | 'capsule.inspect' | 'capsule.asset.read'
function locator<M extends ReadMethod>(link: string, method: M, params: AgentMuxRpcParams<M>, expected: object) {
  return link + ' ' + JSON.stringify({ method, params, expected })
}

function topicReference(link: string, topic: ProjectTopicFact, original: DesktopIdentity, workspace?: WorkspaceRecord, zone?: AgentMuxZoneFact) {
  const { topicId, workspaceId, zoneId, hostId, ownerSpaceId } = topic
  if (!hostId || !workspace || workspace.hostId !== hostId || !zone?.directoryPath || zone.kind === 'unknown' ||
      topic.source === 'managed' && (workspaceId !== SCRATCH_WORKSPACE_ID || zone.kind !== 'home'))
    return { reference: link, unavailable: 'The original Topic workspace or Zone is unconfirmed.' }
  const expectedResource = { hostId, workspaceId, workspacePath: workspace.path }
  const expected = { ...original, ...expectedResource, zoneId, topicId }
  if (topic.source === 'managed') return {
    reference: locator(link, 'topic.knowledge.ls', { topicId, includeEntryResources: true }, { ...expected, zonePath: zone.directoryPath })
  }
  // A directory Topic shares its original Files Zone. A display binding cannot stand in for its owner.
  if (!ownerSpaceId) return { reference: link, unavailable: 'The original Project for this Topic is unconfirmed.' }
  try {
    const { directoryPath: zonePath } = zoneFileResource(workspace, zone, '.')
    return { reference: locator(link, 'file.list', { spaceId: ownerSpaceId, zoneId, mode: 'directory', path: '.', expectedResource },
      { ...expected, zonePath }) }
  } catch (error) {
    return { reference: link, unavailable: error instanceof Error ? error.message : 'The original Topic directory is unconfirmed.' }
  }
}

async function readDesktopRuntime() {
  const { owner } = await api.spatial.owner()
  if (!owner.runtimeId || owner.availability !== 'connected') throw new Error('The original Desktop Runtime is unconfirmed.')
  return { rows: [owner.runtimeId] }
}

async function readCapsules() {
  const { capsules, issues } = await api.capsules.call('capsule.ls', {})
  return { issue: issues[0]?.message, rows: [...capsules].sort((a, b) => b.record.updatedAt - a.record.updatedAt) }
}

function capsuleReference(link: string, { record, endpoint }: CapsuleInspection, owner: DesktopIdentity | { runtimeId: string }) {
  const { capsuleId, revision: expectedRevision } = record
  if (endpoint.status !== 'available') return locator(link, 'capsule.inspect', { capsuleId }, { ...owner, expectedRevision })
  // Same first page as the original service. The receiver continues with the returned assetStamp.
  return locator(link, 'capsule.asset.read', { capsuleId, expectedRevision, expectedInstanceId: endpoint.instanceId,
    path: '/', offset: 0, length: 65536 }, owner)
}

async function recallDirectory(): Promise<Directory> {
  const { state, libraryId } = await api.notebooks.readLibrary()
  if (!libraryId) return { rows: EMPTY, issue: 'The original Notes library is unconfirmed.' }
  const rows = Object.values(state.pages).filter(page => page.archivedAt === undefined).sort((a, b) => b.updatedAt - a.updatedAt).map((page): Material => {
    const { noteId, title, notebookId, resource } = page
    const link = formatAmuxObjectLink({ kind: 'recall', libraryId, noteId })
    return {
      group: 'Recall', id: link, label: title || noteId, icon: 'object.notebook',
      description: [state.notebooks[notebookId]?.name || notebookId, resource.hostId, resource.path].join(' · '),
      search: libraryId + ' ' + noteId, reference: link, updatedAt: page.updatedAt,
      // Never fetch the text of every matching Note. Only the chosen saved Note has a content revision.
      resolve: async () => {
        const result = await api.notebooks.content(noteId, { libraryId })
        if (result.status !== 'read') throw new Error(result.message)
        if (result.libraryId !== libraryId || result.noteId !== noteId || result.actualNoteId !== noteId ||
            !noteContentInCatalogScope(state, result) || !result.revision)
          throw new Error('This Note no longer matches the selected library and file. Reopen References to choose it again.')
        return locator(link, 'notebook.inspect', { libraryId, noteId, content: true }, { revision: result.revision })
      }
    }
  })
  return { rows }
}

function originalCapsuleLink(link: string, browserId: string, label: string): Material[] {
  // A remote Capsule is not the local carrier or a same-named local page.
  let target
  try { target = parseAmuxObjectLink(link) } catch { return [] }
  if (target.kind !== 'host' || !target.runtimeId || target.resource?.kind !== 'capsule') return []
  const { runtimeId } = target
  const { capsuleId } = target.resource
  return [{
    group: 'Capsule', id: link, label: label || capsuleId, description: target.alias + ' · ' + runtimeId + ' · ' + capsuleId,
    icon: 'object.capsule', reference: link,
    resolve: async () => {
      const observation = await api.capsulePages.call(browserId, 'capsule.inspect', { capsuleId })
      const { record, content } = observation
      if (record.capsuleId !== capsuleId || content.status !== 'available') throw new Error('The original Capsule is unavailable.')
      return capsuleReference(link, observation, { runtimeId })
    }
  }]
}

function browserSite(address: string) {
  try { return new URL(address).host } catch { return '' }
}

const noteDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
function match(groups: Material[][], query: string, filter: MaterialFilter, page: number) {
  const offset = page * materialGroupLimit, end = offset + materialGroupLimit
  const items: ComposerSuggestion[] = [], counts = new Map<Group, number>(), seen = new Set<string>()
  const word = query.toLocaleLowerCase()
  for (const rows of groups) for (const row of rows) {
    const { label, group, id, description, reference, resolve } = row
    if (filter !== 'All' && group !== filter || (counts.get(group) ?? 0) > end) continue
    const searchText = [group, label, description, id, row.search].join(' ')
    if (word && !searchText.toLocaleLowerCase().includes(word)) continue
    const key = group + ':' + id
    if (seen.has(key)) continue
    seen.add(key)
    const count = (counts.get(group) ?? 0) + 1
    counts.set(group, count)
    if (count <= offset || count > end) continue
    const text = '&' + label
    const encode = (value: string) => encodeSemanticReference({ kind: 'material', token: text, label, reference: value })
    items.push({ id: key, group, text, label, searchText,
      description: row.updatedAt ? noteDate.format(row.updatedAt) + ' · ' + description : description,
      icon: typeof row.icon === 'string' ? <SemanticIcon name={row.icon} size={15} /> : row.icon,
      ...(row.unavailable ? { unavailableReason: row.unavailable } : { insertText: encode(reference),
        ...(resolve ? { resolveInsertText: async () => encode(await resolve()) } : {}) }) })
  }
  return { items, more: [...counts].filter(([, count]) => count > end).map(([name]) => name) }
}

/** Only read metadata while the shared References surface is open. These are locators, never credentials. */
export function useComposerMaterialSources({ active, query, scope, workspace, recipientHostId, filter = 'All', page = 0 }: Input) {
  const config = useAppStoreWhen(active, state => active ? state.config : null)
  const local = config?.hosts.find(host => host.kind === 'local')
  const observed = useAppStoreWhen(active, state => {
    const transport = active && local ? state.hostTransports?.[local.id] : undefined
    return transport?.state === 'connected' ? transport.runtimeId : undefined
  })
  const catalog = useAppStoreWhen(active, state => active ? desktopProjectCatalog(state) : null)
  const sources = useAppStoreWhen(active, state => active ?
    workbenchNavigationSources(state, scratchTopicsForConfig(state.config, state.scratchTopicSnapshots)) : null)
  const ownerScope = active ? JSON.stringify([scope, local?.id, observed, recipientHostId]) : null
  // Local Unix connections have no remote transport observation. Only a remote addressee needs that pin.
  const needsRuntime = !!recipientHostId && recipientHostId !== local?.id && !observed
  const desktop = useComposerDirectory(needsRuntime ? ownerScope : null, readDesktopRuntime)
  const runtimeId = observed ?? (desktop.result?.received ? desktop.result.rows[0] : undefined)
  const unbound = needsRuntime && !runtimeId
    ? 'The original Desktop Runtime is unconfirmed for this receiver.' : undefined
  const original = useMemo(() => ({ desktopHostId: local?.id, desktopRuntimeId: runtimeId }), [local?.id, runtimeId])
  const browser = useBrowserDirectory(active)
  const pages = useMemo(() => !active ? EMPTY : [...browser.rows]
    .sort((a, b) => Number(b.target.workspaceId === workspace?.id) - Number(a.target.workspaceId === workspace?.id))
    .flatMap(({ target, current }): Material[] => {
      if (!current || target.status === 'closed') return []
      if (target.objectLink) return originalCapsuleLink(target.objectLink, target.id, target.title)
      const { id, navigationId, title } = target
      const site = browserSite(target.url)
      return [{ group: 'Browser', id: JSON.stringify([id, navigationId]), label: title || site || id, icon: <ComposerBrowserPreview target={target} />,
        description: [site, target.profile?.label ?? target.source, id].filter(Boolean).join(' · '),
        // The title, URL (which may carry credentials) and current focus are not part of the read identity.
        reference: locator('Browser', 'browser.targets', {}, { ...original, browserId: id, navigationId }),
        unavailable: unbound || (target.status !== 'ready' || !navigationId ? 'The original document is not confirmed.' : undefined) }]
    }), [active, browser.rows, workspace?.id, original, unbound])

  const capsules = useComposerDirectory(ownerScope, readCapsules)
  const localCapsules = useMemo(() => capsules.result?.rows.map((observation): Material => {
    const { record, content } = observation
    const { capsuleId, title, revision, entry } = record
    const link = formatAmuxObjectLink({ kind: 'capsule', capsuleId })
    return { group: 'Capsule', id: capsuleId, label: title || capsuleId, icon: 'object.capsule',
      description: ['Revision ' + revision, entry, capsuleId].filter(Boolean).join(' · '),
      reference: capsuleReference(link, observation, original),
      unavailable: unbound || (content.status === 'unavailable' ? content.issue.message : undefined) }
  }) ?? EMPTY, [capsules.result?.rows, original, unbound])
  const notes = useComposerDirectory(ownerScope, recallDirectory)
  useEffect(() => active ? api.notebooks.onChange(notes.retry) : undefined, [active, notes.retry])

  const knowledge = useMemo(() => {
    if (!catalog || !sources) return EMPTY
    const rows: Material[] = []
    for (const { name, hostId, spaceId, directoryPath } of catalog.projects) {
      const link = formatAmuxObjectLink({ kind: 'space', spaceId })
      rows.push({ group: 'Knowledge', id: link, label: name || spaceId, icon: 'object.project',
        description: ['Project', hostId, directoryPath].join(' · '),
        reference: locator(link, 'topic.knowledge.project', { spaceId }, { ...original, hostId, spaceId }), unavailable: unbound })
    }
    const projectNames = new Map(catalog.projects.map(project => [project.spaceId, project.name]))
    const workspaces = new Map(config?.workspaces.map(item => [item.id, item]))
    const zones = new Map(sources.zones.map(zone => [zone.zoneId, zone]))
    for (const topic of catalog.topics) {
      if (topic.archived) continue
      const { topicId, workspaceId, zoneId, hostId, directoryPath, title } = topic
      const link = formatAmuxObjectLink({ kind: 'zone', zoneId })
      const target = topicReference(link, topic, original, workspaces.get(workspaceId), zones.get(zoneId))
      rows.push({ group: 'Knowledge', id: link, label: title || topicId, icon: 'object.topic', search: topicId,
        description: ['Topic', topic.ownerSpaceId && projectNames.get(topic.ownerSpaceId), hostId, directoryPath || workspaceId, topicId].filter(Boolean).join(' · '),
        reference: target.reference, unavailable: target.unavailable || unbound })
    }
    return rows
  }, [catalog, sources, config, original, unbound])
  const { items, more } = useMemo(() => match([pages, localCapsules, notes.result?.rows ?? EMPTY, knowledge], query, filter, page),
    [pages, localCapsules, notes.result?.rows, knowledge, query, filter, page])
  if (!active) return { items, more: false, feedback: null }
  const show = (name: Group) => filter === 'All' || filter === name
  const needsDesktop = show('Browser') || show('Capsule') || show('Knowledge')
  const pending = ((show('Browser') || show('Capsule')) && browser.pending) ||
    (show('Capsule') && (!capsules.result || capsules.result.pending)) ||
    (show('Recall') && (!notes.result || notes.result.pending)) ||
    (needsDesktop && needsRuntime && (!desktop.result || desktop.result.pending))
  const failures = [
    { label: 'Desktop', issue: needsDesktop && desktop.result?.issue, retry: desktop.retry },
    { label: 'Browser', issue: (show('Browser') || show('Capsule')) && browser.notice, retry: browser.refresh },
    { label: 'Capsule', issue: show('Capsule') && capsules.result?.issue, retry: capsules.retry },
    { label: 'Recall', issue: show('Recall') && notes.result?.issue, retry: notes.retry }
  ].filter(source => source.issue)
  const overflow = filter === 'All' && more.length > 0
  return { items, more: more.length > 0, feedback: pending || failures.length || overflow ? <>
    {pending ? <span role="status">Reading references…</span> : null}
    {failures.map(({ label, issue, retry }) => <span role="status" key={label}>{label}: {issue} <button type="button" onClick={retry}>Retry</button></span>)}
    {overflow ? <span role="status">More in {more.join(', ')}. Type more or select a type to browse.</span> : null}
  </> : null }
}
