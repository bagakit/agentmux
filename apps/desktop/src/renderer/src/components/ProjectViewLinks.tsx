import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { mintObjectId } from '@agentmux/core/object-id'
import { addProjectTopic, projectTopicZoneId } from '@agentmux/core/spatial-graph'
import { projectLinkKey, projectLinkKeyForSpace, sameTopicKnowledgeResource, type AgentMuxZoneFact, type ProjectLinkShare, type ProjectLinks, type ProjectSessionLink, type TopicKnowledgeResource } from '@agentmux/core/control'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { zoneFileResource } from '@agentmux/host/file-resource-model'
import { scratchTopicDirectoryName, SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { AppConfig, ScratchTopicSnapshot, WorkspaceRecord } from '../../../shared/contracts'
import { api } from '../lib/api'
import { desktopBindingsFromSpatial } from '../lib/desktop-spatial-state'
import { defaultWorktreePath, workspaceProjectId } from '../lib/workspace-projects'
import { workbenchSelectionCatalog } from '../lib/desktop-focus-navigation'
import { projectWorkfaceLocations, type ProjectLocationChoice } from '../lib/project-navigation'
import { workspaceZoneContext, type WorkspaceZoneContext } from '../lib/workspace-zone-context'
import { workspaceZoneId } from '../../../shared/space-addresses'
import { desktopProjectCatalog, useDesktopProjectCatalog } from '../lib/project-topic-navigation'
import { scratchTopicsForConfig } from '../lib/scratch-topic-snapshots'
import { workbenchNavigationSources } from '../lib/workbench-navigation-catalog'
import { selectedAgentSession, uniqueSessionPresentation } from '../lib/session-presentation'
import { useAppStore } from '../store'

const Refresh = semanticIconComponent('action.refresh')
type Resource = LinkTarget

type Props = { workspace: WorkspaceRecord; context: WorkspaceZoneContext; source: AgentMuxZoneFact; observedRepoPath: string | null }
type LinkTarget = TopicKnowledgeResource & { targetSpaceId: string }
type StoredLink = ProjectLinks['links'][number]
function isLinkTarget(value: Resource | StoredLink): value is Resource {
  return !('kind' in value)
}
function isStoredLink(value: Resource | StoredLink): value is StoredLink {
  return !isLinkTarget(value)
}
type TrialState = {
  repoPath: string
  branch: string
  title: string
  intent?: {
    branch: string
    title: string
    topicId: string
  }
  topicId?: string
  workspace?: WorkspaceRecord
  resource?: {
    projectId: string | null
    sourceWorkspaceId: string | null
    hostId: string
    path: string
    workspaceId: string | null
    kind: 'worktree'
    branch: string | null
  }
}

type TrialResourceExpectation = {
  projectId: string
  sourceWorkspaceId: string
  hostId: string
  repoPath: string
  path: string
  branch: string
}

type PendingProjectLocation = {
  destination: Resource
  share: 'workface'
  choices: ProjectLocationChoice[]
  linkKey?: string
  revision?: number
}

function assertTrialResource(resource: TrialState['resource'], expected: TrialResourceExpectation): asserts resource is NonNullable<TrialState['resource']> {
  if (!resource ||
      resource.kind !== 'worktree' ||
      resource.projectId !== expected.projectId ||
      resource.sourceWorkspaceId !== expected.sourceWorkspaceId ||
      resource.hostId !== expected.hostId ||
      resource.path !== expected.path ||
      resource.branch !== expected.branch) {
    throw new Error('The Worktree resource identity changed. Its original branch, repository, Host, and path are retained.')
  }
}

function assertTrialWorkspace(workspace: WorkspaceRecord | null, expected: TrialResourceExpectation): asserts workspace is WorkspaceRecord {
  if (!workspace ||
      workspace.kind !== 'worktree' ||
      workspace.hostId !== expected.hostId ||
      workspace.path !== expected.path ||
      workspace.repoPath !== expected.repoPath ||
      workspace.branch !== expected.branch) {
    throw new Error('The Worktree Workspace identity changed. Its original branch, repository, Host, and path are retained.')
  }
}

function assertTrialSource(config: AppConfig | null, source: WorkspaceRecord, expected: TrialResourceExpectation): void {
  const current = config?.workspaces.find(item => item.id === source.id)
  if (!current || current.hostId !== expected.hostId || current.path !== source.path ||
      workspaceProjectId(current) !== expected.projectId) {
    throw new Error('The original Worktree source Workspace changed. Its Topic and resource are retained.')
  }
}

type State = ReturnType<typeof useAppStore.getState>

/** Index only the observed project memberships and confirmed Files addresses, never Session state. */
function linkTargets(state: State) {
  const catalog = desktopProjectCatalog(state)
  const snapshots = scratchTopicsForConfig(state.config, state.scratchTopicSnapshots)
  const sources = workbenchNavigationSources(state, snapshots)
  const zones = new Map(sources.zones.map(zone => [zone.zoneId, zone]))
  const workspaces = new Map(state.config?.workspaces.map(item => [item.id, item]))
  const members = new Map(catalog.projects.map(item => [item.spaceId, new Set(item.zoneIds)]))
  const homes = new Map<string, ScratchTopicSnapshot[]>()
  for (const snapshot of snapshots ?? []) {
    for (const path of snapshot.confirmedDirectoryPaths ?? []) {
      const entries = homes.get(path)
      if (entries) entries.push(snapshot)
      else homes.set(path, [snapshot])
    }
  }
  function address(targetSpaceId: string, zoneId: string): LinkTarget | null {
    const zone = zones.get(zoneId)
    if (!zone?.directoryPath || !members.get(targetSpaceId)?.has(zoneId) ||
        catalog.projectsById.get(targetSpaceId)?.hostId !== zone.hostId) return null
    const workspace = workspaces.get(zone.workspaceId)
    if (!workspace) return null
    const topic = catalog.byZone.get(zoneId)
    if (zone.kind === 'home') {
      if (topic?.source !== 'managed' || workspace.id !== SCRATCH_WORKSPACE_ID) return null
    } else if (zone.kind !== 'directory' && zone.kind !== 'worktree') return null
    try {
      const { directoryPath, relativeDirectory } = zoneFileResource(workspace, zone, '', homes.get(zone.directoryPath))
      if (topic?.source === 'managed' && relativeDirectory !== scratchTopicDirectoryName(topic.topicId)) return null
      return { zoneId, zonePath: directoryPath, workspaceId: workspace.id, hostId: workspace.hostId, workspacePath: workspace.path, targetSpaceId }
    } catch { return null }
  }
  return { address, workspaces, members }
}

function describe(target: Resource) {
  return target.hostId + ' · ' + target.zonePath
}

function sharedSession(state: ReturnType<typeof useAppStore.getState>, link: ProjectSessionLink, spaceId: string) {
  const target = link.target
  const catalog = desktopProjectCatalog(state)
  const project = catalog.projectsById.get(link.targetSpaceId ?? spaceId)
  if (!project?.zoneIds.includes(target.zoneId) || project.hostId !== catalog.projectsById.get(spaceId)?.hostId) return
  const surface = state.tabs[target.tabId]?.regions[target.regionId]
  if (surface?.kind !== 'agent' || surface.phase !== 'attached') return
  const session = selectedAgentSession(state.sessions, {
    hostId: target.hostId, sessionId: target.agentSessionId, presentationSessionId: surface.sessionId
  })
  if (session?.control.run.runId !== target.runId) return
  const placed = workbenchSelectionCatalog(state).locations.some(location =>
    location.spaceId === (link.targetSpaceId ?? spaceId) && location.zoneId === target.zoneId &&
    location.tabId === target.tabId && location.regionId === target.regionId &&
    location.displayWorkspaceId === target.displayWorkspaceId && location.groupId === target.groupId)
  return placed ? session : undefined
}

// Only the expanded selector reads references. All focus changes go through the existing navigation owner.
export function ProjectViewLinks({ workspace, context, source, observedRepoPath }: Props) {
  const { spaceId } = context
  const trail = useAppStore(state => state.projectViewTrail)
  const selection = useAppStore(state => state.workbenchSpaceSelection)
  const back = trail.at(-1)
  const returning = back && selection?.spaceId === back.spaceId && selection.zoneId === back.to ? back : null
  const resources = useAppStore(state => state.config?.workspaces)
  const catalog = useDesktopProjectCatalog()
  const sourceTopic = catalog.byZone.get(source.zoneId)
  const owned = sourceTopic?.ownerSpaceId === spaceId
  const topicTitle = sourceTopic?.title ?? sourceTopic?.topicId ?? workspace.name
  const [expanded, setExpanded] = useState(false)
  const [listing, setListing] = useState<ProjectLinks>()
  const [issue, setIssue] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<string>()
  const [trial, setTrial] = useState<TrialState>()
  const [trialSaving, setTrialSaving] = useState(false)
  const [pendingLocation, setPendingLocation] = useState<PendingProjectLocation>()
  const active = useRef(false)
  const navigationSequence = useRef(0)
  useLayoutEffect(() => {
    active.current = true
    return () => {
      active.current = false
      navigationSequence.current++
    }
  }, [])
  useEffect(() => {
    if (!pendingLocation?.linkKey || !listing) return
    if (listing.revision !== pendingLocation.revision ||
        !listing.links.some(link => projectLinkKey(link) === pendingLocation.linkKey)) {
      setPendingLocation(undefined)
    }
  }, [listing, pendingLocation])
  const scope = { spaceId, topicZoneId: source.zoneId }
  function verify(target?: Resource, back = false) {
    const state = useAppStore.getState()
    const current = workspaceZoneContext(state, workspace)
    const canReturn = returning && state.workbenchSpaceSelection?.spaceId === returning.spaceId &&
      state.workbenchSpaceSelection.zoneId === returning.to
    if (!canReturn && (current.spaceId !== spaceId || current.selectedZoneId !== source.zoneId))
      throw new Error('Selection changed. Return to the original view to continue.')
    const live = desktopProjectCatalog(state)
    const topic = live.byZone.get(source.zoneId)
    if (!back && owned && (topic?.ownerSpaceId !== spaceId || topic.topicId !== sourceTopic.topicId))
      throw new Error('The original Topic owner changed. Refresh the Project before continuing.')
    if (target) {
      const original = linkTargets(state).address(target.targetSpaceId, target.zoneId)
      if (!original || source.hostId !== original.hostId || !sameTopicKnowledgeResource(original, target))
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
      const message = [topicTitle, action, targetText, presentError(cause),
        'Refresh links to check what was saved.'].filter(Boolean).join(' · ')
      if (active.current) setIssue(message)
      else if (action) useAppStore.getState().reportError(new Error(message))
    } finally {
      if (active.current) setSaving(false)
    }
  }

  function locationChoices(state: ReturnType<typeof useAppStore.getState>, destination: Resource): ProjectLocationChoice[] {
    return projectWorkfaceLocations(workbenchSelectionCatalog(state), {
      spaceId: destination.targetSpaceId,
      zoneId: destination.zoneId
    })
  }

  function locationChoiceLabel(choice: ProjectLocationChoice): string {
    const state = useAppStore.getState()
    const tab = state.tabs[choice.tabId]
    const workspace = state.config?.workspaces.find(item => item.id === choice.displayWorkspaceId)
    return [workspace?.name ?? choice.displayWorkspaceId, `Group ${choice.groupId}`, tab?.name ?? `Tab ${choice.tabId}`].join(' · ')
  }

  async function jump(destination?: Resource, share: 'files' | 'workface' = 'workface',
    exactLocation?: ProjectLocationChoice, linkKey?: string, expectedRevision?: number): Promise<boolean> {
    try {
      const navigationId = ++navigationSequence.current
      const state = verify(destination, !destination)
      const from = state.workbenchSpaceSelection
      const origin = destination ? null : returning?.from
      const zoneId = destination?.zoneId ?? origin?.zoneId
      const destinationSpaceId = destination?.targetSpaceId ?? origin?.spaceId ?? spaceId
      if (!zoneId || !from || from.zoneId !== source.zoneId && !returning)
        throw new Error('Select the original view before navigating.')
      const exactLocations = destination && share === 'workface' ? locationChoices(state, destination) : []
      if (destination && share === 'workface' && !exactLocation && exactLocations.length > 1) {
        setPendingLocation({
          destination, share, choices: exactLocations,
          ...(linkKey ? { linkKey } : {}), ...(expectedRevision === undefined ? {} : { revision: expectedRevision })
        })
        return false
      }
      if (destination && share === 'workface' && exactLocation) {
        const currentLocations = locationChoices(state, destination)
        const exactKey = JSON.stringify([exactLocation.displayWorkspaceId, exactLocation.groupId, exactLocation.tabId, exactLocation.regionId])
        if (!currentLocations.some(location => JSON.stringify([location.displayWorkspaceId, location.groupId, location.tabId, location.regionId]) === exactKey))
          throw new Error('The selected workface location changed. Its original link is kept; open the link again to choose a confirmed location.')
      }
      if (destination && linkKey) {
        const current = listing?.links.find(link => projectLinkKey(link) === linkKey)
        if (!listing || listing.revision !== expectedRevision || !current || current.kind !== 'workface' ||
            projectLinkKey(current) !== linkKey || (current.share ?? 'workface') !== share) {
          setPendingLocation(undefined)
          throw new Error('The linked workface changed or was removed. Refresh links before choosing a location again.')
        }
      }
      const currentTrail = useAppStore.getState().projectViewTrail
      const history = returning ? currentTrail : []
      const resource = linkTargets(state).address(spaceId, source.zoneId)
      const next = destination ? [...history, {
        spaceId: destinationSpaceId, from, to: zoneId, title: topicTitle, resource
      }] : history.slice(0, -1)
      // The exact selection can change before the renderer confirms its presentation.
      // Expose the way back as soon as the target is selected, even if observation fails.
      const remember = () => {
        if (!active.current || navigationId !== navigationSequence.current) return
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
          { tabId: origin.tabId, regionId: origin.regionId, displayWorkspaceId: origin.workspaceId, groupId: origin.groupId } :
          exactLocation ? { ...exactLocation } : {}) } })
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
      setPendingLocation(undefined)
      return true
    } catch (error) { useAppStore.getState().reportError(error); return false }
  }

  async function jumpSession(link: Extract<StoredLink, { kind: 'session' }>) {
    try {
      const state = verify()
      const destinationSpaceId = link.targetSpaceId ?? spaceId
      const from = state.workbenchSpaceSelection
      if (!from) throw new Error('Select the original view before navigating.')
      if (!sharedSession(state, link, spaceId))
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
          title: topicTitle,
          resource: linkTargets(state).address(spaceId, source.zoneId)
        }]
      })
    } catch (error) { useAppStore.getState().reportError(error) }
  }

  async function showSessionHere(link: ProjectSessionLink) {
    if (saving) return
    setSaving(true)
    setNotice(undefined)
    const requestId = mintObjectId()
    try {
      const state = verify()
      const from = state.workbenchSpaceSelection
      const groupId = from && (from.groupId ?? state.layouts[from.workspaceId]?.activeGroupId)
      if (!from || !groupId || from.sourceRuntimeId)
        throw new Error('Select a display group in the destination Topic.')
      const destination = { spaceId, zoneId: source.zoneId, displayWorkspaceId: from.workspaceId, groupId, newTab: true }
      const authorize = () => {
        const current = useAppStore.getState()
        const selected = current.workbenchSpaceSelection
        const zone = workspaceZoneContext(current, workspace).zones.find(item => item.zoneId === source.zoneId)
        const topic = desktopProjectCatalog(current).byZone.get(source.zoneId)
        return active.current && selected?.spaceId === spaceId && selected.zoneId === source.zoneId && !selected.sourceRuntimeId &&
          selected.workspaceId === from.workspaceId && selected.tabId === from.tabId && selected.regionId === from.regionId &&
          (selected.groupId ?? current.layouts[from.workspaceId]?.activeGroupId) === groupId &&
          topic?.ownerSpaceId === spaceId && topic.topicId === sourceTopic?.topicId && zone?.workspaceId === source.workspaceId &&
          zone.hostId === source.hostId && zone.directoryPath === source.directoryPath &&
          Boolean(sharedSession(current, link, spaceId))
      }
      const key = projectLinkKeyForSpace(link, spaceId)
      const latest = await api.topics.call('topic.project.links', scope)
      if (!latest.links.some(item => projectLinkKeyForSpace(item, spaceId) === key) || !authorize())
        throw new Error('The link, original Session or destination Topic has changed.')
      const { agentSessionId, hostId, runId } = link.target
      const result = await state.executeControl({
        schemaVersion: 5, requestId, operation: 'agent.open', content: { kind: 'agent-session', agentSessionId },
        destination, focus: true
      }, undefined, { authorize, expectedAgentHostId: hostId, expectedAgentRunId: runId })
      if (result.operation !== 'agent.open' || result.outcome !== 'opened' || result.agent?.agentSessionId !== agentSessionId ||
          result.agent.hostId !== hostId || result.agent.runId !== runId || result.to?.spaceId !== spaceId ||
          result.to.zoneId !== source.zoneId || result.to.displayWorkspaceId !== from.workspaceId || result.to.groupId !== groupId ||
          result.to.regionId === link.target.regionId) {
        throw new Error(result.operation === 'agent.open' && result.issues[0]?.message || 'The new Session view is unconfirmed.')
      }
      setNotice('New Tab opened. Both views use the same Session.')
    } catch (cause) {
      const message = [presentError(cause), 'Refresh links and check the Topic tabs before retrying.', requestId].join(' ')
      if (active.current) setNotice(message)
      else useAppStore.getState().reportError(new Error(message))
    } finally {
      if (active.current) setSaving(false)
    }
  }

  const locationPicker = pendingLocation && <div className="project-link-location-picker" role="group" aria-label="Choose exact workface">
    <p>Choose the exact saved workface for this Zone.</p>
    {pendingLocation.choices.map(choice => <button type="button" className="project-link-target"
      key={JSON.stringify([choice.displayWorkspaceId, choice.groupId, choice.tabId, choice.regionId])}
      onClick={() => void jump(pendingLocation.destination, pendingLocation.share, choice,
        pendingLocation.linkKey, pendingLocation.revision)}>
      <strong>{locationChoiceLabel(choice)}</strong>
      <small>{choice.regionId}</small>
    </button>)}
  </div>

  if (!owned && !returning) {
    if (sourceTopic || source.kind === 'home' ||
        !catalog.directories.some(topic => topic.workspaceId === source.workspaceId && topic.ownerSpaceId)) return null
    const { address } = linkTargets(useAppStore.getState())
    const reverseTopics = catalog.directories.flatMap(topic => {
      if (topic.workspaceId !== source.workspaceId || !topic.ownerSpaceId) return []
      const target = address(topic.ownerSpaceId, topic.zoneId)
      return target ? [{ target, title: topic.title, spaceId: topic.ownerSpaceId }] : []
    })
    if (!reverseTopics.length) return null
    return <div className="project-view-links">
      <div className="project-link-heading"><span>Topics using this {source.kind === 'worktree' ? 'Worktree' : 'directory'}</span></div>
      <div className="project-link-list">
        {locationPicker}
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
  if (expanded && owned) {
    const state = useAppStore.getState()
    const { address, workspaces, members } = linkTargets(state)
    const occurrences = new Map<string, number>()
    for (const project of catalog.projects) {
      if (project.hostId !== source.hostId) continue
      for (const zoneId of project.zoneIds) {
        if (zoneId === source.zoneId) continue
        const target = address(project.spaceId, zoneId)
        if (!target) continue
        const topic = catalog.byZone.get(zoneId)
        const label = topic?.title ?? topic?.topicId ?? workspaces.get(target.workspaceId)!.name
        const title = project.spaceId === spaceId || project.name === label ? label : project.name + ' · ' + label
        const index = (occurrences.get(title) ?? 0) + 1
        occurrences.set(title, index)
        const name = index === 1 ? title : title + ' (' + index + ')'
        candidates.set(JSON.stringify([project.spaceId, zoneId]), { target, name })
      }
    }
    for (const location of workbenchSelectionCatalog(state).locations) {
      const { spaceId: targetSpaceId, zoneId, tabId, regionId, groupId, displayWorkspaceId } = location
      if (!zoneId || !targetSpaceId || zoneId === source.zoneId) continue
      const project = catalog.projectsById.get(targetSpaceId)
      if (!project || project.hostId !== source.hostId || !members.get(targetSpaceId)?.has(zoneId)) continue
      const tab = state.tabs[tabId]
      const topic = catalog.byZone.get(zoneId)
      // A managed Tab can retain its content address or only its Topic ID.
      // The exact displayed Zone and its owner come from the spatial catalog.
      const managed = topic?.source === 'managed' && topic.ownerSpaceId === targetSpaceId &&
        (tab?.space?.zoneId === zoneId || !tab?.space && tab?.topicId === topic.topicId)
      if (!managed && (tab?.space?.zoneId !== zoneId || tab.space.spaceId !== targetSpaceId)) continue
      const surface = tab?.regions[regionId]
      if (surface?.kind !== 'agent' || surface.phase !== 'attached') continue
      const session = uniqueSessionPresentation(state.sessions, surface.sessionId)
      if (session?.kind !== 'agent' || session.hostId !== session.control.hostId) continue
      const { hostId, agentSessionId, run } = session.control
      const link: ProjectSessionLink = { kind: 'session', targetSpaceId, share: 'session',
        target: { hostId, agentSessionId, runId: run.runId, zoneId, tabId, regionId, displayWorkspaceId, groupId } }
      sessionCandidates.set(projectLinkKeyForSpace(link, spaceId), { link, name: session.label })
    }
  }
  const links = listing?.links.filter(link => link.kind === 'workface') ?? []
  const sessionLinks = listing?.links.filter(link => link.kind === 'session') ?? []
  const linked = new Set(listing?.links.map(link => projectLinkKeyForSpace(link, spaceId)))
  const sourceWorkspace = resources?.find(item => item.id === source.workspaceId)
  const trialRoot = owned && sourceTopic.source === 'directory' && sourceWorkspace &&
    sourceWorkspace.hostId === source.hostId && sourceWorkspace.path === source.directoryPath
    ? sourceWorkspace.repoPath ?? observedRepoPath : null
  const trialBranch = trial?.branch.trim() ?? ''
  const trialTitle = trial?.title.trim() ?? ''
  async function createTrial() {
    const draft = trial
    if (!owned || sourceTopic.source !== 'directory' || !sourceWorkspace || !draft || trialSaving || !trialBranch || !trialTitle) return
    setTrialSaving(true)
    setIssue(undefined)
    try {
      const current = verify()
      const expectedRepoPath = draft.repoPath
      if (!draft.resource && trialRoot !== expectedRepoPath)
        throw new Error('The Git checkout is unconfirmed. Refresh directories and worktrees before creating the trial.')
      const intent = draft.intent ?? {
        branch: trialBranch,
        title: trialTitle,
        topicId: draft.topicId ?? mintObjectId()
      }
      const expectedBranch = draft.resource?.branch ?? intent.branch
      const expectedPath = draft.resource?.path ?? defaultWorktreePath(expectedRepoPath, expectedBranch)
      const expected: TrialResourceExpectation = {
        projectId: workspaceProjectId(sourceWorkspace),
        sourceWorkspaceId: sourceWorkspace.id,
        hostId: sourceWorkspace.hostId,
        repoPath: expectedRepoPath,
        path: expectedPath,
        branch: expectedBranch
      }
      assertTrialSource(current.config, sourceWorkspace, expected)
      setTrial(currentTrial => currentTrial
        ? { ...currentTrial, branch: intent.branch, title: intent.title, topicId: intent.topicId, intent }
        : currentTrial)
      let before = await api.spatial.read()
      if (!before) throw new Error('The original project graph is unavailable. The existing Topic and workfaces are kept.')
      let workspace = draft.workspace
      let resource = draft.resource
      let config = current.config
      if (!workspace) {
        const created = await api.workspaces.createZoneResource({
          spaceId,
          resource: resource
            ? { kind: 'worktree', projectId: expected.projectId, sourceWorkspaceId: expected.sourceWorkspaceId,
              path: expected.path, branch: expected.branch, createBranch: false, registerExisting: true }
            : { kind: 'worktree', projectId: expected.projectId, sourceWorkspaceId: expected.sourceWorkspaceId,
              path: expected.path, branch: expected.branch, createBranch: true }
        })
        const createdResource = { ...created.resource, kind: 'worktree' as const }
        assertTrialResource(createdResource, expected)
        resource = createdResource
        const selectedWorkspace = created.workspace
        if (!selectedWorkspace) {
          setTrial(currentTrial => currentTrial ? { ...currentTrial, intent, resource: createdResource } : currentTrial)
          throw new Error((created.issue?.message ?? 'The Worktree was created but its Workspace registration is unconfirmed.') +
            ' Continue registration to adopt the same confirmed Worktree.')
        }
        assertTrialWorkspace(selectedWorkspace, expected)
        config = created.config
        assertTrialSource(config, sourceWorkspace, expected)
        const configuredWorkspace = config.workspaces.find(item => item.id === selectedWorkspace.id)
        if (!configuredWorkspace) throw new Error('The Worktree Workspace is unconfirmed. Continue registration with the original branch.')
        assertTrialWorkspace(configuredWorkspace, expected)
        const confirmedWorkspace = configuredWorkspace
        const confirmedResource = { ...createdResource, path: confirmedWorkspace.path, workspaceId: confirmedWorkspace.id,
          branch: confirmedWorkspace.branch ?? expected.branch }
        workspace = confirmedWorkspace
        resource = confirmedResource
        assertTrialResource(confirmedResource, expected)
        setTrial(currentTrial => currentTrial
          ? { ...currentTrial, intent, resource: confirmedResource, workspace: confirmedWorkspace }
          : currentTrial)
      }
      if (!workspace) throw new Error('The Worktree Workspace is unconfirmed. Continue registration with the original branch.')
      if (!config) throw new Error('The current Desktop configuration is unavailable. The existing Worktree is kept.')
      assertTrialWorkspace(workspace, expected)
      assertTrialSource(config, sourceWorkspace, expected)
      current.setConfig(config, workspace.id)
      current.prepareWorkbenchLayout(workspace.id)
      const topicId = intent.topicId
      const zoneId = workspaceZoneId(spaceId, workspace.id)
      const existingZone = before.graph.zones.find(zone => zone.zoneId === zoneId)
      if (existingZone && (existingZone.workspaceId !== workspace.id || existingZone.hostId !== workspace.hostId || existingZone.directoryPath !== workspace.path))
        throw new Error('The Worktree Zone identity conflicts with an existing Zone. Inspect the original project before retrying.')
      let graph = before.graph
      if (!existingZone) graph = { ...graph,
        zones: [...graph.zones, { zoneId, workspaceId: workspace.id, kind: 'worktree', hostId: workspace.hostId,
          directoryPath: workspace.path, branch: workspace.branch ?? trialBranch }],
        bindings: [...graph.bindings, { spaceId, zoneId }] }
      const topicZone = projectTopicZoneId(topicId)
      const existingTopic = graph.zones.find(zone => zone.zoneId === topicZone)
      if (existingTopic) {
        if (existingTopic.projectTopic?.topicId !== topicId || existingTopic.projectTopic.title !== intent.title ||
            existingTopic.workspaceId !== workspace.id || !graph.bindings.some(binding => binding.spaceId === spaceId && binding.zoneId === topicZone))
          throw new Error('The trial Topic identity conflicts with an existing Zone. Inspect the original project before retrying.')
      } else {
        const next = addProjectTopic(graph, { spaceId, sourceZoneId: zoneId, topicId, title: intent.title, expectedRevision: before.revision })
        await api.spatial.commit({ expectedRevision: before.revision, graph: next })
        graph = next
      }
      useAppStore.setState({ spaceZoneBindings: desktopBindingsFromSpatial(graph, config) })
      const target: LinkTarget = { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: workspace.path,
        zoneId: projectTopicZoneId(topicId), zonePath: workspace.path, targetSpaceId: spaceId }
      const savedLinks = await api.topics.call('topic.project.links', { spaceId, topicZoneId: source.zoneId })
      const { targetSpaceId, ...linkResource } = target
      const link = { kind: 'workface' as const, target: linkResource, targetSpaceId, share: 'workface' as const }
      if (!savedLinks.links.some(item => projectLinkKeyForSpace(item, spaceId) === projectLinkKeyForSpace(link, spaceId)))
        await api.topics.call('topic.project.link', { spaceId, topicZoneId: source.zoneId, action: 'add', expectedRevision: savedLinks.revision, link })
      // Only an empty trial needs its first Launcher. Reopening the link continues the saved workface.
      const opened = await jump(target, locationChoices(useAppStore.getState(), target).length ? 'workface' : 'files')
      if (opened) {
        setTrial(undefined)
        setNotice('Independent Worktree trial created. Its files are shared, its workface is separate.')
      }
    } catch (cause) {
      const message = [topicTitle, 'trial', presentError(cause), 'The original Topic and any created Worktree are kept. Inspect links before retrying.'].join(' · ')
      setIssue(message)
    } finally {
      setTrialSaving(false)
    }
  }
  return <div className="project-view-links">
    {returning && <button type="button" className="project-view-back" onClick={() => void jump()}>← Back to {returning.title}</button>}
    {owned && <div className="project-link-heading">
      <button type="button" aria-expanded={expanded} aria-label="Linked views" onClick={() => {
        setExpanded(!expanded)
        if (!expanded) void request()
      }}>{expanded ? '▾' : '▸'} Linked views · {topicTitle}</button>
      {expanded && <button type="button" aria-label="Refresh links" title="Refresh links" disabled={saving} onClick={() => void request()}><Refresh size={13}/></button>}
    </div>}
      {expanded && owned && <div className="project-link-list" aria-busy={saving || trialSaving}>
      {issue ? <p role="status" className="project-link-issue">{issue}</p> :
        <p role="status">{saving || trialSaving ? 'Checking links…' : notice ?? 'Share files, reuse a workface, or link an existing Session.'}</p>}
      {trialRoot && !trial && <button type="button" disabled={saving || trialSaving} onClick={() => setTrial({
        repoPath: trialRoot,
        branch: `trial/${topicTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'topic'}`,
        title: `${topicTitle} trial`
      })}>Start independent Worktree trial</button>}
      {trial && <form className="project-worktree-trial" onSubmit={event => { event.preventDefault(); void createTrial() }}>
        <label>Branch<input aria-label="Trial branch" value={trial.branch} onChange={event => setTrial({ ...trial, branch: event.target.value })} /></label>
        <label>Topic title<input aria-label="Trial Topic title" value={trial.title} onChange={event => setTrial({ ...trial, title: event.target.value })} /></label>
        <button type="submit" disabled={saving || trialSaving || !trialBranch || !trialTitle}>{trialSaving ? 'Continuing…' : trial.resource && !trial.workspace ? 'Continue registration' : 'Create trial'}</button>
        <button type="button" disabled={trialSaving} onClick={() => setTrial(undefined)}>Cancel</button>
      </form>}
      {locationPicker}
      {links.map(link => {
        const target = { ...link.target, targetSpaceId: link.targetSpaceId ?? spaceId } as LinkTarget
        const candidate = candidates.get(JSON.stringify([target.targetSpaceId, target.zoneId]))
        const matched = candidate && sameTopicKnowledgeResource(candidate.target, target) && candidate.target.targetSpaceId === target.targetSpaceId
        const share = (link.share ?? 'workface') as Exclude<ProjectLinkShare, 'session'>
        const linkKey = projectLinkKey(link)
        return <div className="project-linked-view" key={projectLinkKey(link)}>
          <button type="button" className="project-link-target" disabled={!matched} title={describe(target) + ' · ' + target.zoneId}
            onClick={() => void jump(target, share, undefined, linkKey, listing?.revision)}><strong>{matched ? `Open ${candidate.name} · ${share} →` : 'Original view unavailable'}</strong><small>{describe(target)}</small></button>
          <button type="button" disabled={saving || !!issue} title="Remove this link and keep the view"
          onClick={() => {
            setPendingLocation(current => current?.linkKey === linkKey ? undefined : current)
            void request('remove', link)
          }}>Unlink</button>
        </div>
      })}
      {sessionLinks.map(link =>
        <div className="project-linked-view" key={projectLinkKey(link)}>
          <div className="project-session-actions">
            <button type="button" className="project-link-target" onClick={() => void jumpSession(link)}
              title={`${link.target.hostId} · ${link.target.agentSessionId} · Run ${link.target.runId}`}>
              <strong>Open shared Session →</strong>
              <small>{sessionCandidates.get(projectLinkKeyForSpace(link, spaceId))?.name ?? link.target.agentSessionId} · {link.target.hostId}</small>
            </button>
            <button type="button" className="project-session-add" disabled={saving}
              title="Open a new Tab here. Both views use the same conversation and execution directory."
              onClick={() => void showSessionHere(link)}>Show in this Topic</button>
          </div>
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
