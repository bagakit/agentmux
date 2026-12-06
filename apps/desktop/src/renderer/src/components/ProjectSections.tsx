import { useEffect, useRef, useState } from 'react'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import {
  PROJECT_SECTION_MAX_BYTES, projectLinkKeyForSpace, projectMarkdownSections, sameTopicKnowledgeResource,
  type ProjectLinks, type ProjectSectionLink, type TopicKnowledgeResource
} from '@agentmux/core/control'
import { api } from '../lib/api'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { useAppStore } from '../store'

const Copy = semanticIconComponent('action.copy')
const Link = semanticIconComponent('object.link')
const Unlink = semanticIconComponent('action.unlink')
const Close = semanticIconComponent('action.close')

export type SectionFile = Pick<ProjectSectionLink, 'target' | 'targetSpaceId' | 'path'>
type Props = {
  spaceId: string
  topic: { id: string; title: string } | null
  file: SectionFile | undefined
  refresh: object
  resolve(file: SectionFile): string
  local(resource: TopicKnowledgeResource): boolean
  onOpen(link: ProjectSectionLink): void
  onBack(): void
}
type Heading = { heading: string; line: number; repeated: boolean }

async function outline(file: SectionFile, spaceId: string, resolve: Props['resolve']): Promise<Heading[]> {
  const { target, path } = file
  const { zoneId, hostId, workspaceId, workspacePath } = target
  const read = await api.files.readPublic({ zoneId, spaceId: file.targetSpaceId ?? spaceId, path, maxBytes: PROJECT_SECTION_MAX_BYTES, expectedResource: { hostId, workspaceId, workspacePath } })
  if (read.result.status !== 'read') throw new Error('message' in read.result ? read.result.message : 'Cannot read the original Markdown file.')
  if (!read.resource || !sameTopicKnowledgeResource(read.resource, target) || read.resource.path !== resolve(file))
    throw new Error('The original directory changed. Check the file before using a section.')
  const sections = projectMarkdownSections(read.result.document.content)
  const counts = new Map<string, number>()
  for (const {heading} of sections) counts.set(heading, (counts.get(heading) ?? 0) + 1)
  return sections.map(({ heading, line }) => ({ heading, line, repeated: counts.get(heading)! > 1 }))
}

export function ProjectSections({ spaceId, topic, file, refresh, resolve, local, onOpen, onBack }: Props) {
  const topicZoneId = topic?.id
  const [links, setLinks] = useState<ProjectLinks>()
  const [headings, setHeadings] = useState<Heading[]>()
  const [readError, setReadError] = useState<string>()
  const [issue, setIssue] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState<string>()
  const active = useRef(false)
  const generation = useRef(0)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  useEffect(() => {
    if (!topicZoneId) return
    const request = ++generation.current
    void api.topics.call('topic.project.links', { spaceId, topicZoneId }).then(value => {
      if (request === generation.current) { setLinks(value); setIssue(undefined) }
    }).catch(error => { if (request === generation.current) setIssue(presentError(error)) })
    return () => { generation.current++ }
  }, [spaceId, topicZoneId, refresh])
  useEffect(() => {
    let current = true
    setHeadings(undefined); setReadError(undefined); setCopied(undefined)
    if (file) void outline(file, spaceId, resolve).then(result => {
      if (current) setHeadings(result)
    }).catch(error => { if (current) setReadError(presentError(error)) })
    return () => { current = false }
  }, [file, spaceId, refresh, resolve])
  async function change(link: ProjectSectionLink, action: 'add' | 'remove') {
    if (!topicZoneId || !links || busy) return
    setBusy(true)
    try {
      const saved = await api.topics.call('topic.project.link', { spaceId, topicZoneId, link, action, expectedRevision:links.revision })
      generation.current++
      if (active.current) { setLinks(saved); setIssue(undefined) }
    } catch (error) {
      const message = presentError(error) + ' Refresh sources to check the original Topic before retrying.'
      if (active.current) setIssue(message)
      else useAppStore.getState().reportError(new Error(message))
    } finally { if (active.current) setBusy(false) }
  }
  const attached = links?.links?.filter((link): link is ProjectSectionLink => link.kind === 'section') ?? []
  const linked = new Map(attached.map(link => [projectLinkKeyForSpace(link, spaceId), link]))
  if (!file && !attached.length && !issue) return null
  function row(link: ProjectSectionLink, entry?: Heading) {
    const { heading, target, path } = link
    const key = projectLinkKeyForSpace(link, spaceId)
    const saved = linked.get(key)
    const location = target.hostId + ' · ' + target.zonePath.replace(/\/$/,'') + '/' + path
    const inPlace = (link.targetSpaceId ?? spaceId) === spaceId && local(target)
    const Action = saved ? Unlink : Link
    return <div className="project-knowledge__line" key={entry?.line ?? key}>
      <button type="button" className="topic-knowledge-row" disabled={entry?.repeated}
        aria-label={(inPlace ? 'Edit original section ' : 'Locate and edit original section ') + heading}
        title={location} onClick={()=>onOpen(link)}>
        <strong>{heading}</strong>
        <small><span>{entry ? 'L' + entry.line : location} · {entry?.repeated ? 'Repeated heading' : inPlace ? 'Edit original' : 'Locate and edit'}</span></small>
      </button>
      {!entry?.repeated && <IconButton type="button" aria-label={'Copy section ' + heading} title="Copy section reference"
        onClick={()=>void copyTextToClipboard(JSON.stringify(link),error=>setIssue(presentError(error))).then(ok=>{ if (ok) setCopied(heading) })}>
        <Copy size={13}/>
      </IconButton>}
      {links && (!entry?.repeated || saved) && <IconButton type="button" disabled={busy}
        title={saved ? 'Unlink from this Topic' : 'Link to this Topic'} aria-label={(saved ? 'Unlink section ' : 'Link section ') + heading}
        onClick={()=>void change(saved ?? link, saved ? 'remove' : 'add')}><Action size={13}/></IconButton>}
    </div>
  }
  return <section className="project-sections" aria-label="Markdown sections">
    <div className="project-knowledge__line">
      <span><strong>{file?.path ?? 'Linked sections'}</strong></span>
      {file && <IconButton type="button" title="Close sections" aria-label="Close sections" onClick={onBack}><Close size={14}/></IconButton>}
    </div>
    <small>{topic ? 'Topic · ' + topic.title : 'Choose a project Topic to link sections.'}</small>
    {file && <small>{file.target.hostId} · {file.target.zonePath}</small>}
    {issue && <p role="status" className="surface-inline-error">{issue}</p>}
    {readError && <p role="status" className="surface-inline-error">{readError}</p>}
    {copied && <p role="status">Copied section · {copied}</p>}
    {file ? headings ? headings.length ? headings.map(entry=>row({kind:'section', ...file, heading:entry.heading}, entry))
      : <p>No Markdown headings in this file.</p> : !readError && <p role="status">Reading headings…</p>
      : attached.map(link=>row(link))}
  </section>
}
