import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { mintObjectId } from '@agentmux/core/object-id'
import { zoneFileResource } from '@agentmux/host/file-resource-model'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { TextInput } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { PROJECT_SECTION_MAX_BYTES, projectMarkdownSections, sameTopicKnowledgeResource, type ProjectKnowledgeListing, type ProjectKnowledgeSource, type TopicKnowledgeResource } from '@agentmux/core/control'
import type { WorkspaceRecord } from '../../../shared/contracts'
import { api } from '../lib/api'
import { spaceZoneMembership } from '../../../shared/space-addresses'
import { useAppStore } from '../store'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { workspaceZoneContext } from '../lib/workspace-zone-context'
import { openWorkspaceZoneFile } from '../lib/workspace-zone-file-actions'
import { desktopProjectCatalog, useDesktopProjectCatalog } from '../lib/project-topic-navigation'
import { workbenchNavigationSources } from '../lib/workbench-navigation-catalog'
import { scratchTopicsForConfig, scratchTopicsForWorkspace } from '../lib/scratch-topic-snapshots'
import { SelectionField } from './SelectionField'
import { ProjectKnowledgeTemplate } from './ProjectKnowledgeTemplate'
import { ProjectSections, type SectionFile } from './ProjectSections'
import './project-knowledge.css'

const Sections = semanticIconComponent('object.list')
const Refresh = semanticIconComponent('action.refresh')
const Close = semanticIconComponent('action.close')
const Remove = semanticIconComponent('action.remove')
const Search = semanticIconComponent('action.search')
const Copy = semanticIconComponent('action.copy')
const Submit = semanticIconComponent('navigation.return')
const Book = semanticIconComponent('object.bookmark')

function resourceLabel(r: TopicKnowledgeResource, path: string) {
  return r.hostId + ' · ' + r.zonePath.replace(/\/$/,'') + (path === '.' ? '' : '/' + path)
}

function sameDirectory(a: TopicKnowledgeResource, b: TopicKnowledgeResource) {
  return sameTopicKnowledgeResource(a, { ...b, zoneId: a.zoneId })
}

function mappedPath(spaceId: string, reference: TopicKnowledgeResource, path: string) {
  const state = useAppStore.getState()
  const sources = workbenchNavigationSources(state, scratchTopicsForConfig(state.config, state.scratchTopicSnapshots))
  const project = desktopProjectCatalog(state).projectsById.get(spaceId)
  const zone = sources.zones.find(zone => zone.zoneId === reference.zoneId)
  const target = state.config?.workspaces.find(value => value.id === reference.workspaceId)
  if (!project?.zoneIds.includes(reference.zoneId) || project.hostId !== reference.hostId ||
      !zone || !target || target.hostId !== reference.hostId ||
      target.path !== reference.workspacePath || zone.directoryPath !== reference.zonePath) {
    throw new Error('Check the original working directory before retrying: ' + resourceLabel(reference, path))
  }
  return zoneFileResource(target, zone, path, scratchTopicsForWorkspace(state.scratchTopicSnapshots, target) ?? []).path
}

function originalWorkspace(reference: TopicKnowledgeResource): WorkspaceRecord {
  const workspace = useAppStore.getState().config?.workspaces.find(value => value.id === reference.workspaceId)
  if (!workspace || workspace.hostId !== reference.hostId || workspace.path !== reference.workspacePath)
    throw new Error('Check the original working directory before retrying: ' + resourceLabel(reference, '.'))
  return workspace
}

function useSourceIncluded(listing: ProjectKnowledgeListing | undefined, add: ProjectKnowledgeSource | undefined, spaceId: string) {
  const matches = add ? listing?.sources.filter(s => sameDirectory(s.resource, add.resource) &&
    s.path === add.path && s.kind === add.kind) ?? [] : []
  const staleZone = matches.length === 1 ? matches[0]!.resource.zoneId : undefined
  // Re-selecting identical files can repair one transferred source. Unknown
  // membership cannot authorize replacing an existing source.
  const canRebind = useAppStore(state => staleZone !== undefined && !!add && staleZone !== add.resource.zoneId &&
    spaceZoneMembership(state.spaceZoneBindings[staleZone], spaceId) === false &&
    spaceZoneMembership(state.spaceZoneBindings[add.resource.zoneId], spaceId) === true)
  return matches.length > 0 && !canRebind
}

type Props = { workspace: WorkspaceRecord; spaceId: string; resource: TopicKnowledgeResource; candidate: ProjectKnowledgeSource | null
  onClear(): void; onClose(): void }

export function ProjectKnowledgePanel({ workspace, spaceId, resource, candidate, onClear, onClose }: Props) {
  const catalog = useDesktopProjectCatalog()
  const selected = catalog.byZone.get(resource.zoneId)
  const topic = selected?.ownerSpaceId === spaceId ? { id: selected.zoneId, title: selected.title ?? 'Original Topic' } : null
  const knowledgeSpaces = useMemo(() => catalog.projects
    .filter(value => value.hostId === resource.hostId)
    .sort((a, b) => a.name.localeCompare(b.name) || a.spaceId.localeCompare(b.spaceId)),
    [catalog.projects, resource.hostId])
  const resolveSection = useCallback((file: SectionFile) => mappedPath(file.targetSpaceId ?? spaceId, file.target, file.path), [spaceId])
  const [knowledgeSpaceId, setKnowledgeSpaceId] = useState(spaceId)
  const [selection,setSelection] = useState<{ zoneId: string; file: SectionFile }>()
  const [listing,setListing] = useState<ProjectKnowledgeListing>()
  const [query,setQuery] = useState('')
  const [request,setRequest] = useState<{ query: string; cursor?: string }>({ query:'' })
  const [issue,setIssue] = useState<string>()
  const [notice,setNotice] = useState<string>()
  const [saving,setSaving] = useState(false)
  const [reading,setReading] = useState(false)
  const alive = useRef(false)
  const opening = useRef(0)
  const currentProject = useRef(knowledgeSpaceId)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    currentProject.current = knowledgeSpaceId
    opening.current++
    setNotice(undefined)
  }, [knowledgeSpaceId])
  useEffect(() => {
    if (knowledgeSpaces.some(value => value.spaceId === knowledgeSpaceId) || knowledgeSpaceId === spaceId) return
    setKnowledgeSpaceId(spaceId)
  }, [knowledgeSpaceId, knowledgeSpaces, spaceId])
  const knowledgeSpace = knowledgeSpaces.find(value => value.spaceId === knowledgeSpaceId)
  const available = Boolean(knowledgeSpace)
  useEffect(() => {
    if (!available) {
      setListing(undefined)
      setIssue('The selected project is unavailable. Refresh the original project before reading its Markdown.')
      setReading(false)
      return
    }
    let live = true
    setReading(true)
    void api.topics.call('topic.knowledge.project',{ spaceId: knowledgeSpaceId, query: request.query, ...(request.cursor ? { cursor: request.cursor } : {}) }).then(value => {
      if (live) {
        setListing(previous => {
          if (!request.cursor || !previous || previous.spaceId !== value.spaceId || previous.revision !== value.revision) return value
          const documents = new Map(previous.documents.map(document => [`${document.sourceIndex}\0${document.path}`, document]))
          for (const document of value.documents) documents.set(`${document.sourceIndex}\0${document.path}`, document)
          return { ...value, documents: [...documents.values()], unavailable: [...new Set([...previous.unavailable, ...value.unavailable])] }
        })
        setIssue(undefined)
      }
    }).catch(error => { if (live) setIssue(presentError(error)) }).finally(() => { if (live) setReading(false) })
    return () => { live = false }
  }, [knowledgeSpaceId, available, knowledgeSpace?.hostId, knowledgeSpace?.directoryPath, request])
  const canEditKnowledge = knowledgeSpaceId === spaceId && Boolean(knowledgeSpace)
  const refresh = () => setRequest(current => ({ query: current.query }))
  const continueSearch = () => {
    if (!listing?.nextCursor || reading) return
    setRequest(current => ({ query: current.query, cursor: listing.nextCursor! }))
  }
  async function change(source: ProjectKnowledgeSource, action: 'add'|'remove') {
    if (!listing || saving || !canEditKnowledge) return
    setSaving(true); setNotice(undefined)
    try {
      const saved = await api.topics.call('topic.knowledge.source',{ spaceId: knowledgeSpaceId, source, action, expectedRevision:listing.revision })
      if (alive.current && currentProject.current === knowledgeSpaceId) {
        setListing({ ...saved, documents:[], unavailable:[] })
        setNotice(action === 'add' ? 'Source added' : 'Source removed. Files kept.')
        if (source === candidate) onClear()
        refresh()
      }
    } catch (cause) {
      const error = presentError(cause) + ' Refresh sources to check the saved references.'
      if (alive.current && currentProject.current === knowledgeSpaceId) setIssue(error)
      else useAppStore.getState().reportError(new Error(error))
    } finally { if (alive.current) setSaving(false) }
  }
  async function focusDirectory(original: TopicKnowledgeResource, path: string, targetSpaceId: string) {
    const expected = mappedPath(targetSpaceId, original, path)
    const result = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: mintObjectId(),
      operation: 'focus', target: { kind: 'space', spaceId: targetSpaceId, zoneId: original.zoneId }, inputPolicy: 'preserve' })
    if (result.operation !== 'focus' || result.navigation.state === 'rejected' || result.navigation.state === 'unconfirmed')
      throw new Error('Original working directory not confirmed. Refresh sources before retrying.')
    const current = useAppStore.getState()
    const selected = current.workbenchSpaceSelection
    const receipt = result.navigation.selection.space
    return !!receipt && selected?.spaceId === targetSpaceId && selected.zoneId === original.zoneId &&
      receipt.spaceId === targetSpaceId && receipt.zoneId === original.zoneId && receipt.workspaceId === selected.workspaceId &&
      receipt.tabId === selected.tabId && receipt.groupId === selected.groupId && receipt.regionId === selected.regionId &&
      result.navigation.selection.mainSurface === current.mainSurface && mappedPath(targetSpaceId, original, path) === expected
  }
  function rememberTopicReturn(targetSpaceId: string, targetZoneId: string, from: ReturnType<typeof useAppStore.getState>['workbenchSpaceSelection']) {
    if (!from || targetSpaceId === spaceId) return
    const state = useAppStore.getState()
    const last = state.projectViewTrail.at(-1)
    if (last?.spaceId === targetSpaceId && last.to === targetZoneId && last.from === from) return
    useAppStore.setState({
      projectViewTrail: [...state.projectViewTrail, {
        spaceId: targetSpaceId,
        to: targetZoneId,
        title: topic?.title ?? 'original Topic',
        from,
        resource
      }]
    })
  }
  async function open(original: TopicKnowledgeResource, path: string, heading: string | undefined, targetSpaceId: string) {
    const request = ++opening.current
    const initial = useAppStore.getState()
    const local = targetSpaceId === spaceId && sameDirectory(resource, original)
    try {
      const { zoneId, hostId, workspaceId, workspacePath } = original
      const read = await api.files.readPublic({ zoneId, spaceId: targetSpaceId, path, ...(heading ? { maxBytes: PROJECT_SECTION_MAX_BYTES } : {}), expectedResource:{ hostId, workspaceId, workspacePath } })
      const state = useAppStore.getState()
      if (!alive.current || request !== opening.current || state.workbenchSpaceSelection !== initial.workbenchSpaceSelection ||
          state.activeWorkspaceId !== initial.activeWorkspaceId || state.mainSurface !== initial.mainSurface) return
      const current = workspaceZoneContext(state, workspace)
      const expected = mappedPath(targetSpaceId, original, path)
      if (current.selectedZoneId !== resource.zoneId || (local && mappedPath(spaceId, resource, path) !== expected) ||
          !read.resource || !sameTopicKnowledgeResource(read.resource, original) || read.resource.path !== expected) {
        throw new Error('Check the original working directory to open this file: ' + resourceLabel(original, path))
      }
      if (read.result.status !== 'read') throw new Error('message' in read.result ? read.result.message : 'The original Markdown file is no longer readable.')
      if (!heading) {
        if (!local) {
          rememberTopicReturn(targetSpaceId, original.zoneId, initial.workbenchSpaceSelection)
          if (!await focusDirectory(original, path, targetSpaceId) || request !== opening.current) return
        }
        await openWorkspaceZoneFile(local ? workspace : originalWorkspace(original), expected)
        return
      }
      if (projectMarkdownSections(read.result.document.content).filter(section => section.heading === heading).length !== 1)
        throw new Error('The original heading is missing or repeated. Check the Markdown sections before opening.')
      if (!local) {
        rememberTopicReturn(targetSpaceId, original.zoneId, initial.workbenchSpaceSelection)
        if (!await focusDirectory(original, path, targetSpaceId) || request !== opening.current) return
      }
      await openWorkspaceZoneFile(originalWorkspace(original), expected, { heading })
    } catch (cause) {
      if (request !== opening.current) return
      if (alive.current) setIssue(presentError(cause))
      else useAppStore.getState().reportError(cause)
    }
  }
  // Reuse of an existing folder follows the original resource binding. Only the owner can create new materials.
  const location = selected?.materials
  const materials = canEditKnowledge && location && selected.spaceIds.includes(spaceId) &&
    selected.workspaceId === resource.workspaceId && selected.hostId === resource.hostId &&
    selected.directoryPath === resource.zonePath && (!location.template || selected.ownerSpaceId === spaceId && !selected.archived)
    ? location : null
  const folder = materials ? { resource, path: materials.path, kind: 'directory' as const } : undefined
  const folderIncluded = useSourceIncluded(listing, folder, spaceId)
  const add = candidate ?? (location?.path === '.' ? undefined : { resource, path: '.', kind: 'directory' as const })
  const included = useSourceIncluded(listing, add, spaceId)
  return <section className="topic-knowledge-panel project-knowledge" aria-label="Project knowledge">
    <header className="topic-knowledge-panel__header">
      <span className="topic-knowledge-scope"><Book size={14}/><strong>Project knowledge</strong></span>
      <IconButton type="button" title="Refresh sources" aria-label="Refresh sources" onClick={refresh}><Refresh size={14}/></IconButton>
      <IconButton type="button" title="Back to project" aria-label="Back to project" onClick={onClose}><Close size={14}/></IconButton>
    </header>
    <div className="project-knowledge__scope" title={knowledgeSpace?.directoryPath}>
      {knowledgeSpaces.length > 1 ? <SelectionField appearance="compact" label="Original project for Markdown"
        value={knowledgeSpaceId} searchable
        options={knowledgeSpaces.map(project => ({ value: project.spaceId, label: project.name,
          description: project.hostId + ' · ' + project.directoryPath }))}
        onValueChange={id => {
          if (id === knowledgeSpaceId) return
          setKnowledgeSpaceId(id)
          setListing(undefined)
          setSelection(undefined)
          setRequest({ query: query.trim() })
        }} /> : <strong>{knowledgeSpace?.name ?? 'Original project unavailable'}</strong>}
      <div className="project-knowledge__coverage" role="status">
        {!canEditKnowledge && knowledgeSpace ? <span>Read-only knowledge from the selected project</span> : null}
        {listing ? <span>{listing.sources.length} source{listing.sources.length === 1 ? '' : 's'}
          {' · '}{listing.documents.length} Markdown file{listing.documents.length === 1 ? '' : 's'}</span> : null}
        {listing?.nextCursor ? <span>Partial result</span> : listing?.unavailable.length ? <span>Coverage incomplete</span> : null}
      </div>
    </div>
    <form className="topic-knowledge-search" role="search" onSubmit={event=>{ event.preventDefault(); setRequest({query:query.trim()}) }}>
      <Search size={14}/>
      <TextInput aria-label="Search project Markdown" placeholder="Search Markdown" value={query} onChange={e=>setQuery(e.target.value)}/>
      <IconButton type="submit" aria-label="Search" title="Search"><Submit size={14}/></IconButton>
    </form>
    <div className="project-knowledge__body">
      {issue ? <div role="status" className="surface-inline-error">{issue}</div> : null}
      {selected && materials && folder ? <ProjectKnowledgeTemplate spaceId={spaceId} resource={resource} onCreated={refresh} onPreview={() => setNotice(undefined)}
        materials={{ ...materials, topicId: selected.topicId, title: selected.title ?? 'Original Topic',
          onOpen: path => void open(resource, path, undefined, spaceId),
          include: candidate?.kind === 'directory' && candidate.path === folder.path ? null : <button type="button" disabled={!listing || saving || folderIncluded} onClick={() => void change(folder, 'add')}>
            {folderIncluded ? 'Folder included' : 'Add folder to knowledge'}
          </button> }} /> : null}
      {notice ? <p role="status">{notice}</p> : null}
      <ProjectSections key={resource.zoneId} spaceId={spaceId} topic={topic} file={selection?.zoneId === resource.zoneId ? selection.file : undefined} refresh={request}
        resolve={resolveSection}
        local={target => sameDirectory(resource, target)}
        onOpen={link => void open(link.target, link.path, link.heading, link.targetSpaceId ?? spaceId)}
        onBack={()=>setSelection(undefined)} />
      {add && <div className="project-knowledge__line">
        <button className="topic-knowledge-row" type="button" disabled={!listing || saving || !canEditKnowledge || included}
          onClick={()=>void change(add,'add')} title={resourceLabel(add.resource,add.path)}>
          <strong>{included ? 'Already included' : candidate ? 'Add to knowledge' : 'Add working directory'}</strong>
          <small><span>{resourceLabel(add.resource,add.path)}</span></small>
        </button>
        {candidate ? <IconButton type="button" title="Cancel source" aria-label="Cancel source" onClick={onClear}><Close size={13}/></IconButton> : null}
      </div>}
      {canEditKnowledge && (!selected || location?.template) ? <ProjectKnowledgeTemplate spaceId={spaceId} resource={resource} onCreated={refresh} onPreview={() => setNotice(undefined)}/> : null}
      {listing?.sources.length ? <details open={!request.query}>
        <summary>Sources · {listing.sources.length}</summary>
        {listing.sources.map((s,i)=><div className="project-knowledge__line" key={i}>
          <span title={resourceLabel(s.resource,s.path)}>{resourceLabel(s.resource,s.path)}</span>
          {canEditKnowledge ? <IconButton type="button" disabled={saving} title="Remove reference, keep files" aria-label={'Remove source ' + s.path} onClick={()=>void change(s,'remove')}><Remove size={13}/></IconButton> : null}
        </div>)}
      </details> : null}
      {listing?.unavailable.map((message,i)=><p key={i} role="status" className="surface-inline-error">{message}</p>)}
      {reading ? <p role="status">Reading sources…</p> : listing && !listing.documents.length && !listing.unavailable.length ?
        <p>{listing.sources.length ? 'No matching Markdown files' : 'Choose a folder or Markdown file in Files to add a source.'}</p> : null}
      {listing?.documents.map(({path,snippet,sourceIndex})=>{
        const original = listing.sources[sourceIndex]!.resource
        const label = resourceLabel(original,path)
        const local = sameDirectory(resource, original)
        return <div key={JSON.stringify([sourceIndex,path])} className="project-knowledge__line">
          <button className="topic-knowledge-row" type="button" title={label} onClick={()=>void open(original,path,undefined,knowledgeSpaceId)}>
            {!local ? <span>Locate original directory</span> : null}
            <strong>{path}</strong>
            {snippet ? <span>{snippet}</span> : null}
            <small><span>{resourceLabel(original,'.')}</span></small>
          </button>
          <IconButton type="button" aria-label={'Markdown sections ' + path} title="Markdown sections"
            onClick={event=>{ setSelection({ zoneId:resource.zoneId, file:{target:original,targetSpaceId:knowledgeSpaceId,path} }); event.currentTarget.closest('.project-knowledge__body')?.scrollTo?.(0,0) }}><Sections size={13}/></IconButton>
          <IconButton type="button" aria-label={'Copy reference ' + path} title="Copy original file reference"
            onClick={()=>void copyTextToClipboard(JSON.stringify({kind:'file',hostId:original.hostId,path:original.zonePath.replace(/\/$/,'') + '/' + path}),error=>setIssue(presentError(error))).then(ok=>{if(ok)setNotice('Reference copied')})}><Copy size={13}/></IconButton>
        </div>
      })}
      {listing?.nextCursor ? <button type="button" aria-label="Load more Markdown" disabled={reading} onClick={continueSearch}>Load more Markdown</button> : null}
    </div>
  </section>
}
