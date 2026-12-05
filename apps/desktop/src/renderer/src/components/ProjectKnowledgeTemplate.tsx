import { useLayoutEffect, useRef, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { mintObjectId } from '@agentmux/core/object-id'
import type { ProjectTemplateParams, ProjectTemplateResult, TopicKnowledgeResource } from '@agentmux/core/control'
import { api } from '../lib/api'
import '../styles/project-knowledge-template.css'

type Target = { spaceId: string; resource: TopicKnowledgeResource }
type Props = Target & { onCreated(): void }

// Retain only a lookup handle while this window changes panels. Files owns operation history.
const unconfirmed = new Map<string, string>()

export function ProjectKnowledgeTemplate(props: Props) {
  const { spaceId, resource } = props
  const key = JSON.stringify([spaceId, resource.hostId, resource.workspaceId, resource.workspacePath, resource.zoneId, resource.zonePath])
  return <Template key={key} targetKey={key} {...props} />
}

function Template({ spaceId, resource, onCreated, targetKey }: Props & { targetKey: string }) {
  const [result, setResult] = useState<ProjectTemplateResult>()
  const [error, setError] = useState<string>()
  const [pending, setPending] = useState<ProjectTemplateParams>()
  const [operation, setOperation] = useState(() => unconfirmed.get(targetKey))
  const active = useRef(true)
  const busy = useRef(false)
  useLayoutEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  const request = async (params: ProjectTemplateParams) => {
    if (busy.current) return
    busy.current = true
    setPending(params)
    setError(undefined)
    setResult(undefined)
    if (params.action === 'apply') {
      unconfirmed.set(targetKey, params.operationId)
      setOperation(params.operationId)
    }
    let response: ProjectTemplateResult
    try {
      response = await api.topics.call('topic.knowledge.template', params)
    } catch (cause) {
      if (active.current) setError(presentError(cause))
      return
    } finally {
      busy.current = false
      if (active.current) setPending(undefined)
    }
    if (params.action === 'apply' && !response.issue && response.items.every(item => item.status === 'created')
        && unconfirmed.get(targetKey) === params.operationId) unconfirmed.delete(targetKey)
    if (!active.current) return
    setResult(response)
    if (response.action === 'apply' && response.items.some(item => item.status === 'created')) onCreated()
  }
  const preview = result?.preview
  const complete = result?.action === 'apply' && result.items.every(item => item.status === 'created') && !result.issue
  return <div className="project-knowledge-template" aria-busy={!!pending}>
    {!pending && !result && !error && !operation ?
      <button type="button" onClick={() => void request({ spaceId, resource, action: 'preview' })}>Preview knowledge template</button> :
      <>
        <strong>{complete ? 'Knowledge files created' : 'Knowledge template'}</strong>
        <div>{resource.zonePath}</div>
        {pending && <div role="status">{pending.action === 'apply' ? 'Creating files…' : 'Checking directory…'}</div>}
        {result && <ul>{result.items.map(item =>
          <li key={item.path}><code>{item.path}{item.kind === 'directory' ? '/' : ''}</code>
            <span>{preview ? 'New' : item.status}</span>
            {item.message && <div>{item.message}</div>}
          </li>)}</ul>}
        {preview && <div>Creates a Markdown overview and two folders in this empty directory.</div>}
        {(error || result?.issue) && <div role="status">{error ?? result?.issue}</div>}
        {operation && !complete && !pending && <div>Operation <code>{operation}</code>. Check the files before continuing.</div>}
        {!pending && <div className="project-knowledge-template-actions">
          {preview && <button type="button" onClick={() => void request({ spaceId, resource, action: 'apply',
            expectedPreview: preview, operationId: mintObjectId() })}>Create files</button>}
          {operation && !complete && <button type="button" onClick={() => void request({ spaceId, resource,
            action: 'inspect', operationId: operation })}>Check files</button>}
          <button type="button" onClick={() => { if (operation && unconfirmed.get(targetKey) === operation) unconfirmed.delete(targetKey)
            setResult(undefined); setError(undefined); setOperation(undefined) }}>
            {preview ? 'Cancel' : 'Close'}
          </button>
        </div>}
      </>}
  </div>
}
