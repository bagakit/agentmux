import { useLayoutEffect, useRef, useState } from 'react'
import { mintObjectId } from '@agentmux/core/object-id'
import { projectLinkKey, sameTopicKnowledgeResource, type AgentMuxZoneFact, type ProjectLinks, type TopicKnowledgeResource } from '@agentmux/core/control'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { zoneFileResource } from '@agentmux/host/file-resource-model'
import type { WorkspaceRecord } from '../../../shared/contracts'
import { api } from '../lib/api'
import { workspaceZoneContext, type WorkspaceZoneContext } from '../lib/workspace-zone-context'
import { useAppStore } from '../store'

const Refresh = semanticIconComponent('action.refresh')
type Resource = TopicKnowledgeResource

type Props = { workspace: WorkspaceRecord; context: WorkspaceZoneContext; source: AgentMuxZoneFact }

function address(zone: AgentMuxZoneFact, workspace?: WorkspaceRecord): Resource | null {
  if (!workspace || zone.kind !== 'directory' && zone.kind !== 'worktree') return null
  try {
    const { directoryPath } = zoneFileResource(workspace, zone)
    return { zoneId: zone.zoneId, zonePath: directoryPath, workspaceId: workspace.id, hostId: workspace.hostId, workspacePath: workspace.path }
  } catch { return null }
}

function describe(target: Resource) {
  return target.hostId + ' · ' + target.zonePath
}

// Only the expanded selector reads references. All focus changes go through the existing navigation owner.
export function ProjectViewLinks({ workspace, context, source }: Props) {
  const { spaceId, zones } = context
  const trail = useAppStore(state => state.projectViewTrail)
  const back = trail.at(-1)
  const returning = back?.spaceId === spaceId && back.to === source.zoneId ? back : null
  const resources = useAppStore(state => state.config?.workspaces)
  const [expanded, setExpanded] = useState(false)
  const [listing, setListing] = useState<ProjectLinks>()
  const [issue, setIssue] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<string>()
  const active = useRef(false)
  useLayoutEffect(() => { active.current = true; return () => { active.current = false } }, [])
  if (!source.projectTopic && !returning) return null
  const scope = { spaceId, topicZoneId: source.zoneId }

  function verify(target?: Resource) {
    const state = useAppStore.getState()
    const current = workspaceZoneContext(state, workspace)
    if (current.spaceId !== spaceId || current.selectedZoneId !== source.zoneId)
      throw new Error('Selection changed. Return to the original view to continue.')
    if (target) {
      const zone = current.zones.find(value => value.zoneId === target.zoneId)
      const original = zone && address(zone, state.config?.workspaces.find(value => value.id === zone.workspaceId))
      if (!original || !sameTopicKnowledgeResource(original, target))
        throw new Error('The original directory is unconfirmed. Check its saved location in Directories.')
    }
    return state
  }

  async function request(action?: 'add' | 'remove', target?: Resource) {
    if (saving) return
    setSaving(true)
    setNotice(undefined)
    try {
      verify(action === 'add' ? target : undefined)
      const saved = action && target && listing
        ? await api.topics.call('topic.project.link', { ...scope, action, expectedRevision: listing.revision, link: { kind: 'workface', target } })
        : await api.topics.call('topic.project.links', scope)
      if (active.current) {
        setListing(saved)
        setIssue(undefined)
        if (action) setNotice(action === 'add' ? 'Linked. Open to switch views.' : 'Link removed. The original view is kept.')
      }
    } catch (cause) {
      const message = [source.projectTopic?.title, action, target && describe(target), presentError(cause),
        'Refresh links to check what was saved.'].filter(Boolean).join(' · ')
      if (active.current) setIssue(message)
      else if (action) useAppStore.getState().reportError(new Error(message))
    } finally {
      if (active.current) setSaving(false)
    }
  }

  async function jump(destination?: Resource) {
    try {
      const state = verify(destination ?? returning?.resource ?? undefined)
      const from = state.workbenchSpaceSelection
      const origin = destination ? null : returning?.from
      const zoneId = destination?.zoneId ?? origin?.zoneId
      if (!zoneId || !from || from.spaceId !== spaceId || from.zoneId !== source.zoneId)
        throw new Error('Select the original view before navigating.')
      const history = returning ? trail : []
      const resource = address(source, resources?.find(value => value.id === source.workspaceId))
      const next = destination ? [...history, { spaceId, from, to: zoneId, title: source.projectTopic!.title, resource }] : history.slice(0, -1)
      // The exact selection can change before the renderer confirms its presentation.
      // Expose the way back as soon as the target is selected, even if observation fails.
      const remember = () => {
        const current = useAppStore.getState()
        const selected = current.workbenchSpaceSelection
        if (current.projectViewTrail === trail && selected?.spaceId === spaceId && selected.zoneId === zoneId)
          useAppStore.setState({ projectViewTrail: next })
      }
      const navigation = state.executeControl({ schemaVersion: 5, requestId: mintObjectId(), operation: 'focus', inputPolicy: 'preserve',
        target: { kind: 'space', spaceId, zoneId, ...(origin?.tabId && origin.regionId && origin.groupId ?
          { tabId: origin.tabId, regionId: origin.regionId, displayWorkspaceId: origin.workspaceId, groupId: origin.groupId } : {}) } })
      remember()
      const result = await navigation.finally(remember)
      if (result.operation !== 'focus' || result.navigation.state === 'rejected' || result.navigation.state === 'unconfirmed') {
        const detail = result.operation === 'focus' ? result.issues.map(issue => issue.message + ' ' + issue.recovery).join(' ') : ''
        throw new Error(detail || 'Navigation unconfirmed. Check the original view.')
      }
    } catch (error) { useAppStore.getState().reportError(error) }
  }

  const candidates = new Map<string, { target: Resource; name: string }>()
  if (expanded) {
    const byId = new Map(resources?.map(item => [item.id, item]))
    const occurrences = new Map<string, number>()
    for (const zone of zones) {
      const title = zone.projectTopic?.title
      const index = title ? (occurrences.get(title) ?? 0) + 1 : 0
      if (title) occurrences.set(title, index)
      if (zone.zoneId === source.zoneId) continue
      const original = byId.get(zone.workspaceId)
      const target = address(zone, original)
      if (target && original) {
        const name = title ? title + (index > 1 ? ' (' + index + ')' : '') : original.name
        candidates.set(zone.zoneId, { target, name })
      }
    }
  }
  const links = listing?.links.filter(link => link.kind === 'workface') ?? []
  const linked = new Set(links.map(projectLinkKey))
  return <div className="project-view-links">
    {returning && <button type="button" className="project-view-back" onClick={() => void jump()}>← Back to {returning.title}</button>}
    {source.projectTopic && <div className="project-link-heading">
      <button type="button" aria-expanded={expanded} aria-label="Linked views" onClick={() => {
        setExpanded(!expanded)
        if (!expanded) void request()
      }}>{expanded ? '▾' : '▸'} Linked views · {source.projectTopic.title}</button>
      {expanded && <button type="button" aria-label="Refresh links" title="Refresh links" disabled={saving} onClick={() => void request()}><Refresh size={13}/></button>}
    </div>}
    {expanded && <div className="project-link-list" aria-busy={saving}>
      {issue ? <p role="status" className="project-link-issue">{issue}</p> :
        <p role="status">{saving ? 'Checking links…' : notice ?? 'Link an existing view. Its tabs and agents stay in place.'}</p>}
      {links.map(({target}) => {
        const candidate = candidates.get(target.zoneId)
        const matched = candidate && sameTopicKnowledgeResource(candidate.target, target)
        return <div className="project-linked-view" key={projectLinkKey({kind:'workface', target})}>
          <button type="button" className="project-link-target" disabled={!matched} title={describe(target) + ' · ' + target.zoneId}
            onClick={() => void jump(target)}><strong>{matched ? 'Open ' + candidate.name + ' →' : 'Original view unavailable'}</strong><small>{describe(target)}</small></button>
          <button type="button" disabled={saving || !!issue} title="Remove this link and keep the view"
            onClick={() => void request('remove', target)}>Unlink</button>
        </div>
      })}
      {listing && [...candidates.values()].filter(({target}) => !linked.has(projectLinkKey({kind:'workface', target}))).map(({ target, name }) =>
        <div className="project-linked-view" key={projectLinkKey({kind:'workface', target})}>
          <div className="project-link-target" title={describe(target) + ' · ' + target.zoneId}><strong>{name}</strong><small>{describe(target)}</small></div>
          <button type="button" disabled={saving || !!issue} onClick={() => void request('add', target)}>Link</button>
        </div>)}
    </div>}
  </div>
}
