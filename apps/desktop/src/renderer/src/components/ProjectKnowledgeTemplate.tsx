import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { mintObjectId } from '@agentmux/core/object-id'
import { parseTopicResult, projectTemplateEntries, type ProjectTemplateParams, type ProjectTemplateResult, type TopicKnowledgeResource } from '@agentmux/core/control'
import type { ProjectTopicMaterials } from '@agentmux/core/spatial-graph'
import { usePathDisplay } from '../hooks/usePathDisplay'
import { api } from '../lib/api'
import '../styles/project-knowledge-template.css'

type Target = { spaceId: string; resource: TopicKnowledgeResource }
type Materials = ProjectTopicMaterials & {
  topicId: string
  title: string
  onOpen(path: string): void
  include: ReactNode
}
type Props = Target & {
  onPreview?(): void
  onCreated(): void
  materials?: Materials
}

function MaterialsFrame({ resource, materials, children, busy }: {
  resource: TopicKnowledgeResource; materials: Materials; children: ReactNode; busy?: boolean
}) {
  const display = usePathDisplay()
  const root = materials.path === '.'
  const path = root ? resource.zonePath : resource.zonePath.replace(/\/$/, '') + '/' + materials.path
  return <div className="project-knowledge-template project-knowledge-template--materials"
    role="group" aria-label="Topic materials" aria-busy={busy}>
    <div className="project-knowledge-template__heading">
      <strong title={materials.title}>{materials.title}</strong><span>Topic materials</span>
    </div>
    <code title={path}>{root ? display(path, resource.hostId) : materials.path + '/'}</code>
    {children}
  </div>
}

// Retain only a lookup handle while this window changes panels. Files owns operation history.
const unconfirmed = new Map<string, string>()

export function ProjectKnowledgeTemplate(props: Props) {
  const { spaceId, resource, materials } = props
  if (materials && !materials.template) return <MaterialsFrame resource={resource} materials={materials}>
    <div className="project-knowledge-template-actions">
      <button type="button" onClick={() => materials.onOpen(materials.overview)}>Open {materials.overview}</button>
      {materials.include}
    </div>
  </MaterialsFrame>
  const key = JSON.stringify([spaceId, resource.hostId, resource.workspaceId, resource.workspacePath, resource.zoneId, resource.zonePath, materials?.topicId])
  return <Template key={key} targetKey={key} {...props} />
}

function complete(result: ProjectTemplateResult) {
  if (result.action !== 'apply' || result.issue) return false
  const entries = projectTemplateEntries(result.topicId)
  return result.items.every((item, index) => item.status === 'created' || (item.status === 'exists' && entries[index]!.reusable))
}

function Template({ spaceId, resource, onPreview, onCreated, targetKey, materials }: Props & { targetKey: string }) {
  const [result, setResult] = useState<ProjectTemplateResult>()
  const [error, setError] = useState<string>()
  const [pending, setPending] = useState<ProjectTemplateParams>()
  const [operation, setOperation] = useState(() => unconfirmed.get(targetKey))
  const active = useRef(true)
  const busy = useRef(false)
  const target = { spaceId, resource, ...(materials && { topicId: materials.topicId }) }
  useLayoutEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  const request = async (params: ProjectTemplateParams) => {
    if (busy.current) return
    busy.current = true
    if (params.action === 'preview') onPreview?.()
    setPending(params)
    setError(undefined)
    setResult(undefined)
    if (params.action === 'apply') {
      unconfirmed.set(targetKey, params.operationId)
      setOperation(params.operationId)
    }
    let response: ProjectTemplateResult
    try {
      const receipt = await api.topics.call('topic.knowledge.template', params)
      response = parseTopicResult('topic.knowledge.template', receipt, params)
    } catch (cause) {
      if (active.current) setError(presentError(cause))
      return
    } finally {
      busy.current = false
      if (active.current) setPending(undefined)
    }
    if (params.action === 'apply' && complete(response) && unconfirmed.get(targetKey) === params.operationId) unconfirmed.delete(targetKey)
    if (!active.current) return
    setResult(response)
    if (response.action === 'apply' && response.items.some(item => item.status === 'created')) onCreated()
  }
  const preview = result?.preview
  const created = result && complete(result)
  const present = result?.items.filter(item => item.status === 'exists' || item.status === 'created')
  // An inspection reports observations. Only a fresh preview or a completed creation can offer the folder.
  const existing = materials && result?.action === 'preview' && result.items.every(item =>
    item.status === 'exists' || item.status === 'absent') && present?.some(item => item.path === materials.path)
  const ready = materials && (existing || created)
  const readme = ready && present?.find(item => item.path === materials.overview)
  const prefix = materials && materials.path + '/'
  const plan = preview && prefix && result.items.filter(item => item.path.startsWith(prefix))
    .map(item => item.path.slice(prefix.length) + (item.kind === 'directory' ? '/' : '')).join(' · ')
  const details = result && !plan && !ready && <ul>{result.items.map(item =>
    <li key={item.path}><code>{prefix && item.path.startsWith(prefix) ? item.path.slice(prefix.length) : item.path}{item.kind === 'directory' ? '/' : ''}</code>
      <span>{preview ? 'New' : item.status}</span>
      {item.message && item.message !== result.issue && <div>{item.message}</div>}
    </li>)}</ul>
  const content = <>
    {!pending && !result && !error && !operation ?
      <button type="button" onClick={() => void request({ ...target, action: 'preview' })}>
        {materials ? 'Preview Topic folder' : 'Preview knowledge template'}
      </button> :
      <>
        {!materials && <><strong>{created ? 'Knowledge files created' : 'Knowledge template'}</strong>
          <div>{resource.zonePath}</div>{details}
          {preview && <div>Creates a Markdown overview and two folders in this empty directory.</div>}</>}
        {plan && <code>{plan}</code>}
        {materials && created && <div role="status">Topic folder created</div>}
        {pending && <div role="status">{pending.action === 'apply' ? 'Creating files…' : 'Checking directory…'}</div>}
        {!pending && <div className="project-knowledge-template-actions">
          {preview && <button type="button" title={materials ? 'Create files only. Add the folder to knowledge separately.' : undefined}
            onClick={() => void request({ ...target, action: 'apply', expectedPreview: preview, operationId: mintObjectId() })}>
            {materials ? 'Create Topic folder' : 'Create files'}
          </button>}
          {materials && readme && <button type="button" onClick={() => materials.onOpen(readme.path)}>Open README</button>}
          {ready && materials.include}
          {operation && !created && <button type="button" onClick={() => void request({ ...target,
            action: 'inspect', operationId: operation })}>Check files</button>}
          <button type="button" onClick={() => { if (operation && unconfirmed.get(targetKey) === operation) unconfirmed.delete(targetKey)
            setResult(undefined); setError(undefined); setOperation(undefined) }}>
            {preview ? 'Cancel' : 'Close'}
          </button>
        </div>}
        {existing && !readme && <div>There is no README.md in this folder.</div>}
        {(error || result?.issue) && <div role="status">{error ?? result?.issue}</div>}
        {operation && !created && !pending && <div>Operation <code>{operation}</code>. {materials && result?.action === 'inspect'
          ? 'Close and preview the folder to use the current files.' : 'Check the files before continuing.'}</div>}
        {materials && details && <details><summary>File details</summary>{details}</details>}
      </>}
    {materials && !operation && !existing && !error && !result?.issue && <span>Agents keep their current working directory.</span>}
  </>
  return materials ? <MaterialsFrame resource={resource} materials={materials} busy={!!pending}>{content}</MaterialsFrame>
    : <div className="project-knowledge-template" aria-busy={!!pending}>{content}</div>
}
