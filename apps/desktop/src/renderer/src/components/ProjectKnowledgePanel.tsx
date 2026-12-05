import { useEffect, useRef, useState } from 'react'
import { mintObjectId } from '@agentmux/core/object-id'
import { zoneFileResource } from '@agentmux/host/file-resource-model'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { TextInput } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { sameTopicKnowledgeResource, type ProjectKnowledgeListing, type ProjectKnowledgeSource, type TopicKnowledgeResource } from '@agentmux/core/control'
import type { WorkspaceRecord } from '../../../shared/contracts'
import { api } from '../lib/api'
import { useAppStore } from '../store'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { workspaceZoneContext } from '../lib/workspace-zone-context'
import { openWorkspaceZoneFile } from '../lib/workspace-zone-file-actions'
import { ProjectKnowledgeTemplate } from './ProjectKnowledgeTemplate'
import './project-knowledge.css'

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

function mappedPath(workspace: WorkspaceRecord, spaceId: string, reference: TopicKnowledgeResource, path: string) {
  const state = useAppStore.getState()
  const current = workspaceZoneContext(state, workspace)
  const zone = current.zones.find(zone => zone.zoneId === reference.zoneId)
  const target = state.config?.workspaces.find(value => value.id === reference.workspaceId)
  if (current.spaceId !== spaceId || !zone || !target || target.hostId !== reference.hostId ||
      target.path !== reference.workspacePath || zone.directoryPath !== reference.zonePath) {
    throw new Error('Check the original working directory before retrying: ' + resourceLabel(reference, path))
  }
  return zoneFileResource(target, zone, path).path
}

type Props = { workspace: WorkspaceRecord; spaceId: string; resource: TopicKnowledgeResource; candidate: ProjectKnowledgeSource | null
  onClear(): void; onClose(): void }

export function ProjectKnowledgePanel({ workspace, spaceId, resource, candidate, onClear, onClose }: Props) {
  const [listing,setListing] = useState<ProjectKnowledgeListing>()
  const [query,setQuery] = useState('')
  const [request,setRequest] = useState({ query:'' })
  const [issue,setIssue] = useState<string>()
  const [notice,setNotice] = useState<string>()
  const [saving,setSaving] = useState(false)
  const [reading,setReading] = useState(false)
  const alive = useRef(false)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    let live = true
    setReading(true)
    void api.topics.call('topic.knowledge.project',{ spaceId, query: request.query }).then(value => {
      if (live) { setListing(value); setIssue(undefined) }
    }).catch(error => { if (live) setIssue(presentError(error)) }).finally(() => { if (live) setReading(false) })
    return () => { live = false }
  },[spaceId,request])
  const refresh = () => setRequest(current => ({ ...current }))
  async function change(source: ProjectKnowledgeSource, action: 'add'|'remove') {
    if (!listing || saving) return
    setSaving(true); setNotice(undefined)
    try {
      const saved = await api.topics.call('topic.knowledge.source',{ spaceId, source, action, expectedRevision:listing.revision })
      if (alive.current) {
        setListing({ ...saved, documents:[], unavailable:[] })
        setNotice(action === 'add' ? 'Source added' : 'Source removed. Files kept.')
        if (source === candidate) onClear()
        refresh()
      }
    } catch (cause) {
      const error = presentError(cause) + ' Refresh sources to check the saved references.'
      if (alive.current) setIssue(error)
      else useAppStore.getState().reportError(new Error(error))
    } finally { if (alive.current) setSaving(false) }
  }
  async function locate(original: TopicKnowledgeResource, path: string) {
    try {
      mappedPath(workspace, spaceId, original, path)
      const result = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: mintObjectId(),
        operation: 'focus', target: { kind: 'space', spaceId, zoneId: original.zoneId }, inputPolicy: 'preserve' })
      if (result.operation !== 'focus' || result.navigation.state === 'rejected' || result.navigation.state === 'unconfirmed')
        throw new Error('Original working directory not confirmed. Refresh sources before retrying.')
    } catch (cause) { if (alive.current) setIssue(presentError(cause)); else useAppStore.getState().reportError(cause) }
  }
  async function open(original: TopicKnowledgeResource, path: string) {
    try {
      const { zoneId, hostId, workspaceId, workspacePath } = original
      const read = await api.files.readPublic({ zoneId, spaceId, path, expectedResource:{ hostId, workspaceId, workspacePath } })
      if (!alive.current) return
      const current = workspaceZoneContext(useAppStore.getState(), workspace)
      const expected = mappedPath(workspace, spaceId, original, path)
      if (current.selectedZoneId !== resource.zoneId || !sameDirectory(resource, original) ||
          mappedPath(workspace, spaceId, resource, path) !== expected ||
          !read.resource || !sameTopicKnowledgeResource(read.resource, original) || read.resource.path !== expected) {
        throw new Error('Check the original working directory to open this file: ' + resourceLabel(original, path))
      }
      if (read.result.status !== 'read') throw new Error('message' in read.result ? read.result.message : 'The original Markdown file is no longer readable.')
      await openWorkspaceZoneFile(workspace, expected)
    } catch (cause) { if (alive.current) setIssue(presentError(cause)) }
  }
  const add = candidate ?? { resource, path:'.', kind:'directory' as const }
  const included = listing?.sources.some(s => sameTopicKnowledgeResource(s.resource,add.resource) && s.path === add.path && s.kind === add.kind)
  return <section className="topic-knowledge-panel project-knowledge" aria-label="Project knowledge">
    <header className="topic-knowledge-panel__header">
      <span className="topic-knowledge-scope"><Book size={14}/><strong>Project knowledge</strong></span>
      <IconButton type="button" title="Refresh sources" aria-label="Refresh sources" onClick={refresh}><Refresh size={14}/></IconButton>
      <IconButton type="button" title="Back to project" aria-label="Back to project" onClick={onClose}><Close size={14}/></IconButton>
    </header>
    <form className="topic-knowledge-search" role="search" onSubmit={event=>{ event.preventDefault(); setRequest({query:query.trim()}) }}>
      <Search size={14}/>
      <TextInput aria-label="Search project Markdown" placeholder="Search Markdown" value={query} onChange={e=>setQuery(e.target.value)}/>
      <IconButton type="submit" aria-label="Search" title="Search"><Submit size={14}/></IconButton>
    </form>
    <div className="project-knowledge__body">
      {issue ? <div role="status" className="surface-inline-error">{issue}</div> : null}
      {notice ? <p role="status">{notice}</p> : null}
      <div className="project-knowledge__line">
        <button className="topic-knowledge-row" type="button" disabled={!listing || saving || included}
          onClick={()=>void change(add,'add')} title={resourceLabel(add.resource,add.path)}>
          <strong>{included ? 'Already included' : candidate ? 'Add to knowledge' : 'Add working directory'}</strong>
          <small><span>{resourceLabel(add.resource,add.path)}</span></small>
        </button>
        {candidate ? <IconButton type="button" title="Cancel source" aria-label="Cancel source" onClick={onClear}><Close size={13}/></IconButton> : null}
      </div>
      <ProjectKnowledgeTemplate spaceId={spaceId} resource={resource} onCreated={refresh}/>
      {listing?.sources.length ? <details open={!request.query}>
        <summary>Sources · {listing.sources.length}</summary>
        {listing.sources.map((s,i)=><div className="project-knowledge__line" key={i}>
          <span title={resourceLabel(s.resource,s.path)}>{resourceLabel(s.resource,s.path)}</span>
          <IconButton type="button" disabled={saving} title="Remove reference, keep files" aria-label={'Remove source ' + s.path} onClick={()=>void change(s,'remove')}><Remove size={13}/></IconButton>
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
          <button className="topic-knowledge-row" type="button" title={label} onClick={()=>void (local ? open : locate)(original,path)}>
            {!local ? <span>Locate original directory</span> : null}
            <strong>{path}</strong>
            {snippet ? <span>{snippet}</span> : null}
            <small><span>{resourceLabel(original,'.')}</span></small>
          </button>
          <IconButton type="button" aria-label={'Copy reference ' + path} title="Copy original file reference"
            onClick={()=>void copyTextToClipboard(JSON.stringify({kind:'file',hostId:original.hostId,path:original.zonePath.replace(/\/$/,'') + '/' + path}),error=>setIssue(presentError(error))).then(ok=>{if(ok)setNotice('Reference copied')})}><Copy size={13}/></IconButton>
        </div>
      })}
    </div>
  </section>
}
