import { useLayoutEffect, useRef, useState } from 'react'
import { mintObjectId } from '@agentmux/core/object-id'
import { projectLinkKey, projectLinkKeyForSpace, sameTopicKnowledgeResource, type AgentMuxZoneFact, type ProjectLinkShare, type ProjectLinks, type ProjectSessionLink, type TopicKnowledgeResource } from '@agentmux/core/control'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { zoneFileResource } from '@agentmux/host/file-resource-model'
import { workspaceTopicReferences } from '@agentmux/host/workspace-projects'
import type { WorkspaceRecord } from '../../../shared/contracts'
import { api } from '../lib/api'
import { workspaceZoneContext, type WorkspaceZoneContext } from '../lib/workspace-zone-context'
import { spatialSources } from '../../../shared/space-addresses'
import { useAppStore } from '../store'

const Refresh = semanticIconComponent('action.refresh')
type Resource = LinkTarget

type Props = { workspace: WorkspaceRecord; context: WorkspaceZoneContext; source: AgentMuxZoneFact }
type LinkTarget = TopicKnowledgeResource & { targetSpaceId: string }
type StoredLink = ProjectLinks['links'][number]
function isLinkTarget(value: Resource | StoredLink): value is Resource {
  return !('kind' in value)
}
function isStoredLink(value: Resource | StoredLink): value is StoredLink {
  return !isLinkTarget(value)
}
function address(zone: AgentMuxZoneFact, workspace: WorkspaceRecord | undefined, targetSpaceId: string): LinkTarget | null {
  if (!workspace || zone.kind !== 'directory' && zone.kind !== 'worktree') return null
  try {
    const { directoryPath } = zoneFileResource(workspace, zone)
    return { zoneId: zone.zoneId, zonePath: directoryPath, workspaceId: workspace.id, hostId: workspace.hostId, workspacePath: workspace.path, targetSpaceId }
  } catch { return null }
}

function describe(target: Resource) {
  return target.hostId + ' · ' + target.zonePath
}

// Only the expanded selector reads references. All focus changes go through the existing navigation owner.
export function ProjectViewLinks({ workspace, context, source }: Props) {
  const { spaceId, zones } = context
  const trail = useAppStore(state => state.projectViewTrail)
  const selection = useAppStore(state => state.workbenchSpaceSelection)
  const back = trail.at(-1)
  const returning = back && selection?.spaceId === back.spaceId && selection.zoneId === back.to ? back : null
  const resources = useAppStore(state => state.config?.workspaces)
  const spatialBindings = useAppStore(state => state.spaceZoneBindings)
  const [expanded, setExpanded] = useState(false)
  const [listing, setListing] = useState<ProjectLinks>()
  const [issue, setIssue] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<string>()
  const active = useRef(false)
  useLayoutEffect(() => { active.current = true; return () => { active.current = false } }, [])
  const scope = { spaceId, topicZoneId: source.zoneId }
  const currentState = useAppStore.getState()
  const currentSources = spatialSources(currentState.config, [], spatialBindings)
  const currentWorkspaces = new Map(resources?.map(item => [item.id, item]))
  const reverseTopics = workspaceTopicReferences(currentSources.zones, currentSources.bindings)
    .filter(reference => reference.workspaceId === source.workspaceId && reference.zoneId !== source.zoneId)
    .flatMap(reference => {
      const zone = currentSources.zones.find(value => value.zoneId === reference.zoneId)
      const target = zone && address(zone, currentWorkspaces.get(zone.workspaceId), reference.spaceId)
      return target ? [{ target, title: reference.title, spaceId: reference.spaceId }] : []
    })

  function verify(target?: Resource) {
    const state = useAppStore.getState()
    const current = workspaceZoneContext(state, workspace)
    const canReturn = returning && state.workbenchSpaceSelection?.spaceId === returning.spaceId &&
      state.workbenchSpaceSelection.zoneId === returning.to
    if (!canReturn && (current.spaceId !== spaceId || current.selectedZoneId !== source.zoneId))
      throw new Error('Selection changed. Return to the original view to continue.')
    if (target) {
      const sources = spatialSources(state.config, [], state.spaceZoneBindings)
      const binding = sources.bindings.find(value => value.zoneId === target.zoneId && value.spaceId === target.targetSpaceId)
      const zone = binding && sources.zones.find(value => value.zoneId === binding.zoneId)
      const original = zone && address(zone, state.config?.workspaces.find(value => value.id === zone.workspaceId), target.targetSpaceId)
      if (!original || original.targetSpaceId !== target.targetSpaceId || !sameTopicKnowledgeResource(original, target))
        throw new Error('The original directory is unconfirmed. Check its saved location in Directories.')
    }
    return state
  }

  async function request(action?: 'add' | 'remove', target?: Resource | StoredLink, share: 'files' | 'workface' = 'workface') {
    if (saving) return
    setSaving(true)
    setNotice(undefined)
    try {
      let resource: LinkTarget | undefined
      if (target && isLinkTarget(target)) resource = target
      else if (target && isStoredLink(target) && target.kind !== 'session')
        resource = { ...target.target, targetSpaceId: target.targetSpaceId ?? spaceId }
      verify(action === 'add' ? resource : undefined)
      const linkTarget = resource && (({ targetSpaceId, ...original }) => ({ targetSpaceId, resource: original }))(resource)
      const savedLink = action === 'remove' && target && isStoredLink(target) ? target
        : action === 'add' && target && isStoredLink(target) && target.kind === 'session' ? target
        : action === 'add' && linkTarget ? { kind: 'workface' as const, target: linkTarget.resource, targetSpaceId: linkTarget.targetSpaceId, share }
        : undefined
      const saved = action && savedLink && listing
        ? await api.topics.call('topic.project.link', { ...scope, action, expectedRevision: listing.revision,
          link: savedLink })
        : await api.topics.call('topic.project.links', scope)
      if (active.current) {
        setListing(saved)
        setIssue(undefined)
        if (action) setNotice(action === 'add' ? 'Linked. Open to switch views.' : 'Link removed. The original view is kept.')
      }
    } catch (cause) {
      const targetText = target && isStoredLink(target)
        ? target.kind === 'session' ? target.target.agentSessionId : describe({ ...target.target, targetSpaceId: target.targetSpaceId ?? spaceId })
        : target && isLinkTarget(target) ? describe(target) : undefined
      const message = [source.projectTopic?.title, action, targetText, presentError(cause),
        'Refresh links to check what was saved.'].filter(Boolean).join(' · ')
      if (active.current) setIssue(message)
      else if (action) useAppStore.getState().reportError(new Error(message))
    } finally {
      if (active.current) setSaving(false)
    }
  }

  async function jump(destination?: Resource, share: 'files' | 'workface' = 'workface'): Promise<boolean> {
    try {
      const state = verify(destination)
      const from = state.workbenchSpaceSelection
      const origin = destination ? null : returning?.from
      const zoneId = destination?.zoneId ?? origin?.zoneId
      const destinationSpaceId = destination?.targetSpaceId ?? origin?.spaceId ?? spaceId
      if (!zoneId || !from || from.zoneId !== source.zoneId && !returning)
        throw new Error('Select the original view before navigating.')
      const currentTrail = useAppStore.getState().projectViewTrail
      const history = returning ? currentTrail : []
      const resource = address(source, state.config?.workspaces.find(value => value.id === source.workspaceId), spaceId)
      const next = destination ? [...history, {
        spaceId: destinationSpaceId, from, to: zoneId, title: source.projectTopic?.title ?? workspace.name, resource
      }] : history.slice(0, -1)
      // The exact selection can change before the renderer confirms its presentation.
      // Expose the way back as soon as the target is selected, even if observation fails.
      const remember = () => {
        const current = useAppStore.getState()
        const selected = current.workbenchSpaceSelection
        if (selected?.spaceId !== destinationSpaceId || selected.zoneId !== zoneId) return
        if (!destination && origin &&
            (selected.workspaceId !== origin.workspaceId || selected.tabId !== origin.tabId ||
              selected.groupId !== origin.groupId || selected.regionId !== origin.regionId)) return
        useAppStore.setState({ projectViewTrail: next })
      }
      if (destination && share === 'files') {
        const targetWorkspace = state.config?.workspaces.find(value => value.id === destination.workspaceId)
        if (!targetWorkspace) throw new Error('The original file Workspace is unavailable. Its files and link are kept.')
        const tabId = state.openLauncher({
          workspaceId: destination.workspaceId, displayWorkspaceId: targetWorkspace.id, zoneId,
          targetSpaceId: destination.targetSpaceId, reveal: true
        })
        const selected = useAppStore.getState().workbenchSpaceSelection
        if (!tabId || !selected || selected.workspaceId !== targetWorkspace.id ||
            selected.spaceId !== destination.targetSpaceId || selected.zoneId !== zoneId || selected.tabId !== tabId) {
          throw new Error('The original file Workspace could not be opened at its confirmed Zone. Its files and link are kept.')
        }
        remember()
        return true
      }
      const navigation = state.executeControl({ schemaVersion: 5, requestId: mintObjectId(), operation: 'focus', inputPolicy: 'preserve',
        target: { kind: 'space', spaceId: destinationSpaceId, zoneId, ...(origin?.tabId && origin.regionId && origin.groupId ?
          { tabId: origin.tabId, regionId: origin.regionId, displayWorkspaceId: origin.workspaceId, groupId: origin.groupId } : {}) } })
      remember()
      const result = await navigation.finally(remember)
      if (!destination && origin) {
        const selected = useAppStore.getState().workbenchSpaceSelection
        if (!selected || selected.spaceId !== origin.spaceId || selected.zoneId !== origin.zoneId ||
            selected.workspaceId !== origin.workspaceId || selected.tabId !== origin.tabId ||
            selected.groupId !== origin.groupId || selected.regionId !== origin.regionId) {
          throw new Error('The original Worktree workface could not be restored at its confirmed Tab and Region.')
        }
      }
      if (result.operation !== 'focus' || result.navigation.state === 'rejected' || result.navigation.state === 'unconfirmed') {
        const detail = result.operation === 'focus' ? result.issues.map(issue => issue.message + ' ' + issue.recovery).join(' ') : ''
        throw new Error(detail || 'Navigation unconfirmed. Check the original view.')
      }
      return true
    } catch (error) { useAppStore.getState().reportError(error); return false }
  }

  async function jumpSession(link: Extract<StoredLink, { kind: 'session' }>) {
    try {
      const state = verify()
      const destinationSpaceId = link.targetSpaceId ?? spaceId
      const from = state.workbenchSpaceSelection
      if (!from) throw new Error('Select the original view before navigating.')
      const session = state.sessions.find(value => value.id === link.target.agentSessionId)
      if (session?.kind !== 'agent' || session.control.run.runId !== link.target.runId)
        throw new Error('The shared Session occurrence changed. Its original Session and Run remain available.')
      const result = await state.executeControl({
        schemaVersion: 5,
        requestId: mintObjectId(),
        operation: 'focus',
        inputPolicy: 'preserve',
        target: {
          kind: 'space',
          spaceId: destinationSpaceId,
          zoneId: link.target.zoneId,
          tabId: link.target.tabId,
          regionId: link.target.regionId,
          displayWorkspaceId: link.target.displayWorkspaceId,
          groupId: link.target.groupId
        },
        expectedAgentSessionId: link.target.agentSessionId,
        expectedAgentHostId: link.target.hostId
      }, undefined, { expectedAgentRunId: link.target.runId })
      if (result.operation !== 'focus' || result.navigation.state === 'rejected' || result.navigation.state === 'unconfirmed') {
        throw new Error('The shared Session location is unconfirmed. Its original Session and Run remain available.')
      }
      const selected = useAppStore.getState().workbenchSpaceSelection
      if (!selected || selected.spaceId !== destinationSpaceId || selected.zoneId !== link.target.zoneId ||
          selected.workspaceId !== link.target.displayWorkspaceId || selected.tabId !== link.target.tabId ||
          selected.regionId !== link.target.regionId) {
        throw new Error('The shared Session location could not be opened at its confirmed Region. Its original Session and Run remain available.')
      }
      const currentTrail = useAppStore.getState().projectViewTrail
      useAppStore.setState({
        projectViewTrail: [...currentTrail, {
          spaceId: destinationSpaceId,
          from,
          to: link.target.zoneId,
          title: source.projectTopic?.title ?? workspace.name,
          resource: address(source, state.config?.workspaces.find(value => value.id === source.workspaceId), spaceId)
        }]
      })
    } catch (error) { useAppStore.getState().reportError(error) }
  }

  if (!source.projectTopic && !returning) {
    if (!reverseTopics.length) return null
    return <div className="project-view-links">
      <div className="project-link-heading"><span>Topics using this Worktree</span></div>
      <div className="project-link-list">
        {reverseTopics.map(({ target, title, spaceId: targetSpaceId }) =>
          <div className="project-linked-view" key={JSON.stringify([targetSpaceId, target.zoneId])}>
            <button type="button" className="project-link-target" title={describe(target)}
              onClick={() => void jump(target, 'workface')}>
              <strong>Open Topic {title} →</strong>
              <small>{describe(target)}</small>
            </button>
          </div>)}
      </div>
    </div>
  }

  const candidates = new Map<string, { target: Resource; name: string }>()
  const sessionCandidates = new Map<string, { link: ProjectSessionLink; name: string }>()
  if (expanded) {
    const state = useAppStore.getState()
    const sources = spatialSources(state.config, [], spatialBindings)
    const byId = new Map(resources?.map(item => [item.id, item]))
    const topicRefs = workspaceTopicReferences(sources.zones, sources.bindings)
    const topicsByWorkspace = new Map<string, string[]>()
    for (const reference of topicRefs) {
      const values = topicsByWorkspace.get(reference.workspaceId)
      if (values) values.push(reference.title)
      else topicsByWorkspace.set(reference.workspaceId, [reference.title])
    }
    const occurrences = new Map<string, number>()
    for (const binding of sources.bindings) {
      const zone = sources.zones.find(value => value.zoneId === binding.zoneId)
      if (!zone || binding.spaceId !== spaceId && !sources.spaces.some(value => value.spaceId === binding.spaceId && value.kind === 'folder')) continue
      const title = zone.projectTopic?.title
      const index = title ? (occurrences.get(title) ?? 0) + 1 : 0
      if (title) occurrences.set(title, index)
      if (zone.zoneId === source.zoneId) continue
      const original = byId.get(zone.workspaceId)
      const target = address(zone, original, binding.spaceId)
      if (target && original) {
        const topics = topicsByWorkspace.get(original.id) ?? []
        const name = title ? title + (index > 1 ? ' (' + index + ')' : '') :
          topics.length ? `${original.name} · ${[...new Set(topics)].join(', ')}` : original.name
        candidates.set(JSON.stringify([binding.spaceId, zone.zoneId]), { target, name })
      }
    }
    for (const tab of Object.values(state.tabs)) {
      if (!tab.space || tab.space.zoneId === source.zoneId && tab.space.spaceId === spaceId) continue
      const layout = state.layouts[tab.workspaceId]
      const group = layout?.groups.find(value => value.tabOrder.includes(tab.id))
      if (!group) continue
      for (const surface of Object.values(tab.regions)) {
        if (surface.kind !== 'agent') continue
        const session = state.sessions.find(value => value.kind === 'agent' && value.id === surface.sessionId)
        if (!session) continue
        const link: ProjectSessionLink = { kind: 'session', targetSpaceId: tab.space.spaceId, share: 'session',
          target: { hostId: session.control.hostId, agentSessionId: session.id, runId: session.control.run.runId,
            zoneId: tab.space.zoneId, tabId: tab.id, regionId: surface.regionId, displayWorkspaceId: tab.workspaceId, groupId: group.id } }
        sessionCandidates.set(projectLinkKeyForSpace(link, spaceId), { link, name: session.label })
      }
    }
  }
  const links = listing?.links.filter(link => link.kind === 'workface') ?? []
  const sessionLinks = listing?.links.filter(link => link.kind === 'session') ?? []
  const linked = new Set(listing?.links.map(link => projectLinkKeyForSpace(link, spaceId)))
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
        <p role="status">{saving ? 'Checking links…' : notice ?? 'Choose shared files or a saved workface.'}</p>}
      {links.map(link => {
        const target = { ...link.target, targetSpaceId: link.targetSpaceId ?? spaceId } as LinkTarget
        const candidate = candidates.get(JSON.stringify([target.targetSpaceId, target.zoneId]))
        const matched = candidate && sameTopicKnowledgeResource(candidate.target, target) && candidate.target.targetSpaceId === target.targetSpaceId
        const share = (link.share ?? 'workface') as Exclude<ProjectLinkShare, 'session'>
        return <div className="project-linked-view" key={projectLinkKey(link)}>
          <button type="button" className="project-link-target" disabled={!matched} title={describe(target) + ' · ' + target.zoneId}
            onClick={() => void jump(target, share)}><strong>{matched ? `Open ${candidate.name} · ${share} →` : 'Original view unavailable'}</strong><small>{describe(target)}</small></button>
          <button type="button" disabled={saving || !!issue} title="Remove this link and keep the view"
          onClick={() => void request('remove', link)}>Unlink</button>
        </div>
      })}
      {sessionLinks.map(link =>
        <div className="project-linked-view" key={projectLinkKey(link)}>
          <button type="button" className="project-link-target" onClick={() => void jumpSession(link)}>
            <strong>Open shared Session · session →</strong>
            <small>{link.target.hostId} · {link.target.agentSessionId} · Run {link.target.runId}</small>
          </button>
          <button type="button" disabled={saving || !!issue} title="Remove this link and keep the Session"
            onClick={() => void request('remove', link)}>Unlink</button>
        </div>
      )}
      {listing && [...candidates.values()].filter(({target}) => {
        const filesKey = projectLinkKeyForSpace({kind:'workface', target, targetSpaceId: target.targetSpaceId, share: 'files'}, spaceId)
        const workfaceKey = projectLinkKeyForSpace({kind:'workface', target, targetSpaceId: target.targetSpaceId, share: 'workface'}, spaceId)
        return !linked.has(filesKey) && !linked.has(workfaceKey)
      }).map(({ target, name }) =>
        <div className="project-linked-view" key={projectLinkKey({kind:'workface', target, targetSpaceId: target.targetSpaceId, share: 'workface'})}>
          <div className="project-link-target" title={describe(target) + ' · ' + target.zoneId}><strong>{name}</strong><small>{describe(target)}</small></div>
          <button type="button" disabled={saving || !!issue} onClick={() => void request('add', target, 'files')}>Share files</button>
          <button type="button" disabled={saving || !!issue} onClick={() => void request('add', target, 'workface')}>Reuse workface</button>
        </div>)}
      {[...sessionCandidates.values()].filter(({link}) => !linked.has(projectLinkKeyForSpace(link, spaceId))).map(({ link, name }) =>
        <div className="project-linked-view" key={projectLinkKeyForSpace(link, spaceId)}>
          <div className="project-link-target" title={`${link.target.hostId} · ${link.target.agentSessionId}`}><strong>{name}</strong><small>{link.target.hostId} · Run {link.target.runId}</small></div>
          <button type="button" disabled={saving || !!issue} onClick={() => void request('add', link)}>Share Session</button>
        </div>)}
    </div>}
  </div>
}
