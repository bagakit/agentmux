import { Button } from '@agentmux/client-ui/components/Button'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { ProjectOpenTabs, useProjectOpenTabs } from './ProjectOpenTabs'
import { ProjectPinnedBranches } from './ProjectPinnedBranches'
import { createHomeRegionSelector, projectHomeMembership, projectHomeRecovery, projectHomeWork, type HomeTopic } from '../lib/project-home-work'
import { retainedTaskTime } from '../lib/session-name-metadata'
import { createRecoveryCandidateSelector } from '../lib/session-recovery-candidates'
import { agentRegionsByZone } from '../lib/workspace-agent-scope'
import { workbenchSelectionCatalog } from '../lib/desktop-focus-navigation'
import { projectRailNavigation, projectWorkspaces } from '../lib/workspace-projects'
import { focusProjectZone, openDirectoryTopic, useDesktopProjectCatalog } from '../lib/project-topic-navigation'
import type { ProjectOverview } from '../lib/project-topic-navigation'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { ScratchTopicSnapshot, WorkspaceRecord } from '../../../shared/contracts'
import { projectOverviewIconTarget } from '../lib/space-object-appearance'
import { workspaceZoneId } from '../../../shared/space-addresses'
import { useScratchTopics, useTopicDirectorySnapshot } from '../hooks/useScratchTopics'
import { useTopicSessionPaths, useTopicSessions } from '../lib/topic-session-subscriptions'
import { openProjectBranches } from '../lib/project-branch-navigation'
import { openTopicDirectory } from '../lib/topic-directory-navigation'
import { useWorkspaceBranches } from '../hooks/useWorkspaceBranches'
import { usePathDisplay } from '../hooks/usePathDisplay'
import { agentRegionNameReference, currentCoreSpatialGraph, useAppStore, type AppState } from '../store'
import { newTopicTitle, useProjectTopicCreation } from '../hooks/useProjectTopicCreation'
import { WindowSidebarLayoutContext } from './TopRowChrome'
import { SpaceObjectIcon } from './SpaceObjectIcon'
import { topicCreationIssue } from '../lib/topic-creation-authorization'
import '../styles/project-home.css'

const TopicIcon = semanticIconComponent('object.topic')
const KnowledgeIcon = semanticIconComponent('object.bookmark')
const GitIcon = semanticIconComponent('object.repository')
const FolderIcon = semanticIconComponent('object.folder')
const ArrowIcon = semanticIconComponent('navigation.forward')
const AddIcon = semanticIconComponent('action.create-topic')
const ResumeIcon = semanticIconComponent('action.resume-session')

// The global directory has no selected Project and no implicit write target.
export function AllTopicsHome({ scratchWorkspace }: { scratchWorkspace: WorkspaceRecord }) {
  const displayPath = usePathDisplay()
  const catalog = useDesktopProjectCatalog()
  const config = useAppStore(state => state.config)
  const reportError = useAppStore(state => state.reportError)
  const sidebars = useContext(WindowSidebarLayoutContext)
  const { complete, status, discoveryError } = useScratchTopics(scratchWorkspace.id)
  const refresh = useAppStore(state => state.refreshScratchTopics)
  const folders = new Map(projectWorkspaces(config?.workspaces ?? []).map(project => [project.id, project]))
  const hostLabels = new Map(config?.hosts.map(host => [host.id, host.label]))
  const projects = catalog.projects.flatMap(project => {
    const count = catalog.topicCount(project.spaceId)
    return count || !complete && project.topicZoneIds.length ? [{ project, count }] : []
  })
  let summary = 'Choose a project to explore its work and knowledge.'
  if (!projects.length) {
    if (!complete) summary = 'Projects with Topics appear here.'
    else if (catalog.members().size) summary = 'Project membership is unconfirmed. You can still open these Topics from the list.'
    else summary = 'No Topics yet. Start one in a project to group related discussions and files.'
  }
  return <section className="project-home-surface" aria-label="Projects with Topics">
    <header className="project-home__hero">
      <div className="project-home__hero-copy">
        <span className="project-home__eyebrow">Topic overview</span>
        <h1>Projects</h1>
        <div className="project-home__hero-meta">{summary}</div>
      </div>
    </header>
    {!complete ? <p className="project-home__notice" role="status" data-directory-feedback>
      {discoveryError ? <>Topic list incomplete. {discoveryError}{' '}
        <Button type="button" onClick={() => void refresh(scratchWorkspace.id, true)}>Retry Topics</Button></>
        : status === 'loading' ? 'Loading Topics…' : 'Topics not confirmed'}
    </p> : null}
    {projects.length ? <div className="project-home__grid">
      {projects.map(({ project, count }) => {
        const { spaceId, name } = project
        const workspaceId = folders.get(spaceId)?.preferredWorkspaceId
        const zoneId = workspaceId && workspaceZoneId(spaceId, workspaceId)
        const open = () => {
          if (catalog.overviewById.has(spaceId)) void openTopicDirectory(scratchWorkspace, 'topics', spaceId, sidebars?.revealTools).catch(reportError)
          else if (zoneId && project.zoneIds.includes(zoneId)) void focusProjectZone(spaceId, zoneId)
          else reportError(new Error('The original project directory is unavailable. Choose a confirmed Topic from the directory.'))
        }
        const location = `${hostLabels.get(project.hostId) || project.hostId} · ${displayPath(project.directoryPath, project.hostId)}`
        return <section className="project-home__card" key={spaceId} aria-label={name}>
          <button type="button" className="project-home__recent-item" onClick={open} title={location}>
            <span className="project-home__recent-icon"><FolderIcon size={15} aria-hidden="true" /></span>
            <span><strong>{name}</strong><small>{location}</small></span>
            {complete && count > 0 ? <small>{count} {count === 1 ? 'Topic' : 'Topics'}</small> : null}
            <ArrowIcon size={13} aria-hidden="true" />
          </button>
        </section>
      })}
    </div> : null}
  </section>
}

const TOPIC_PREVIEW_LIMIT = 4
const NO_TOPICS: readonly ScratchTopicSnapshot[] = []

type ProjectHomeSurfaceProps = {
  category: ProjectOverview
  scratchWorkspace: WorkspaceRecord
  visible?: boolean
}

export function ProjectHomeSurface({ category, scratchWorkspace, visible = true }: ProjectHomeSurfaceProps) {
  const displayPath = usePathDisplay()
  const config = useAppStore(state => state.config)
  const { topics, complete: topicsKnown, discoveryError: topicDiscoveryError } = useTopicDirectorySnapshot(scratchWorkspace)
  const { creating, createTopic: requestCreation } = useProjectTopicCreation(scratchWorkspace, category.spaceId)
  const openScratchTopic = useAppStore(state => state.openScratchTopic)
  const recoverSession = useAppStore(state => state.recoverSession)
  const reportError = useAppStore(state => state.reportError)
  const catalog = useDesktopProjectCatalog()
  const project = catalog.projectsById.get(category.spaceId)
  const members = catalog.bySpace.get(category.spaceId)
  const directories = members?.filter(topic => topic.source === 'directory') ?? []
  const topicList = useMemo(() => topics ? Array.from(catalog.members(category.spaceId).values()) : [],
    [catalog, topics, category.spaceId])
  const sidebars = useContext(WindowSidebarLayoutContext)
  const topicReadErrors = topicList.flatMap(topic => topic.readError ? [topic.readError] : [])
  const creationIssue = topicCreationIssue(category, scratchWorkspace, config, true, topicDiscoveryError)
  const creationTitle = creationIssue ?? (topicsKnown ? newTopicTitle(category.title) : 'Waiting for Topics')
  const creationDisabled = creating || !topicsKnown || Boolean(creationIssue)
  const topicPaths = useTopicSessionPaths(scratchWorkspace, topics ?? NO_TOPICS)
  const regions = useAppStore(state => members?.length ? agentRegionsByZone(workbenchSelectionCatalog(state)) : null)
  const selectRegions = useMemo(() => createHomeRegionSelector(category.hostId, members ?? [], regions, agentRegionNameReference),
    [category.hostId, members, regions])
  const identities = useAppStore(useShallow(state => visible ? selectRegions(state.sessions, currentCoreSpatialGraph()) : null))
  const membership = useMemo(() => projectHomeMembership(category.hostId, topicList, topicPaths, members ?? [], regions, identities),
    [category.hostId, topicList, topicPaths, members, regions, identities])
  const sessions = useTopicSessions(category.hostId, membership.paths, membership.ids, visible)
  const selectTimes = useMemo(() => {
    let previous: AppState['sessionNameMetadata'] | undefined
    let times: (number | undefined)[] = []
    return ({ sessionNameMetadata }: AppState) => {
      if (visible && previous !== sessionNameMetadata) {
        previous = sessionNameMetadata
        const now = Date.now()
        times = sessions.map(session => session.kind === 'agent' ? retainedTaskTime(sessionNameMetadata, session.control, now) : undefined)
      }
      return times
    }
  }, [sessions, visible])
  const retained = useAppStore(useShallow(selectTimes))
  const selectCandidates = useMemo(() => createRecoveryCandidateSelector(category.hostId, membership.paths, membership.ids),
    [category.hostId, membership])
  const candidates = useAppStore(useShallow(state => visible ? selectCandidates(state) : null))
  const recovery = useMemo(() => candidates ? projectHomeRecovery(membership, candidates) : undefined, [membership, candidates])
  const folder = useMemo(() => projectRailNavigation(config?.workspaces ?? []).projects.find(item =>
    item.id === category.spaceId && item.hostId === category.hostId && item.repoPath === category.directoryPath),
    [config?.workspaces, category.spaceId, category.hostId, category.directoryPath])
  const workspaceId = folder?.preferredWorkspaceId
  const hostLabel = config?.hosts.find(host => host.id === category.hostId)?.label || category.hostId
  const target = projectOverviewIconTarget(category)
  const manualIcon = useAppStore(state => state.spaceObjectIcons[target.key] ?? null)
  const { lead, recent } = useMemo(() => projectHomeWork(membership, sessions, recovery, retained, Date.now()),
    [membership, sessions, recovery, retained])
  const recoveryCandidate = recovery?.candidate
  const positions = useProjectOpenTabs(project)
  const hasPins = useAppStore(state => Boolean(folder && state.pinnedItems[folder.id]?.length))
  const { snapshot: branchSnapshot, error: branchError, refresh: refreshBranches } = useWorkspaceBranches(workspaceId ?? null, visible)
  const hasGit = branchSnapshot?.kind === 'git-repository'
  const count = topicList.length + directories.length
  const hasTopics = count > 0
  const chooseTopic = hasTopics && !lead && !recovery
  const waitingForTopics = !topicsKnown && !hasTopics && !recovery
  const firstTopic = topicsKnown && !hasTopics && !positions.length && !hasPins &&
    (!workspaceId || !branchError && branchSnapshot?.kind === 'not-a-git-repository')
  const leadState = waitingForTopics ? (topicDiscoveryError ? 'error' : 'unknown') :
    recovery ? 'recovery' : lead ? (lead.active ? 'active' : 'recent') : firstTopic ? 'empty' : null
  const recoveryKey = recoveryCandidate && JSON.stringify([recoveryCandidate.hostId, recoveryCandidate.workspacePath,
    recoveryCandidate.agentSessionId, recoveryCandidate.run.runId])
  const [resumeOperation, setResumeOperation] = useState<{ key: string; state: 'resuming' | 'unconfirmed' | 'failed' } | null>(null)
  const resumeGenerationRef = useRef(0)
  const recoveryKeyRef = useRef(recoveryKey)
  recoveryKeyRef.current = recoveryKey
  useEffect(() => {
    if (resumeOperation && resumeOperation.key !== recoveryKey) {
      resumeGenerationRef.current += 1
      setResumeOperation(null)
    }
  }, [recoveryKey, resumeOperation])

  async function createTopic(): Promise<void> {
    if (creationDisabled) return
    try {
      await requestCreation()
    } catch (cause) {
      reportError(cause)
    }
  }

  async function retryTopicDiscovery(): Promise<void> {
    try {
      await useAppStore.getState().refreshScratchTopics(scratchWorkspace.id, true)
    } catch (cause) {
      reportError(cause)
    }
  }

  function showDirectory(view: 'topics' | 'knowledge') {
    void openTopicDirectory(scratchWorkspace, view, category.spaceId, sidebars?.revealTools).catch(reportError)
  }

  async function resumeCandidate(): Promise<void> {
    if (!recoveryCandidate || !recoveryKey) return
    const generation = ++resumeGenerationRef.current
    const stillSelected = () => recoveryKeyRef.current === recoveryKey && resumeGenerationRef.current === generation
    setResumeOperation({ key: recoveryKey, state: 'resuming' })
    try {
      const recovered = await recoverSession(recoveryCandidate.agentSessionId, undefined, { candidate: recoveryCandidate })
      if (stillSelected()) setResumeOperation(recovered ? null : { key: recoveryKey, state: 'unconfirmed' })
    } catch (cause) {
      if (stillSelected()) {
        reportError(cause)
        setResumeOperation({ key: recoveryKey, state: 'failed' })
      }
    }
  }

  const openTopic = (id: string) => void openScratchTopic(id, SCRATCH_WORKSPACE_ID, { displaySpaceId: category.spaceId }).catch(reportError)
  const continueTopic = ({ target }: HomeTopic) => 'zoneId' in target
    ? void openDirectoryTopic(target, category.spaceId) : openTopic(target.id)
  const showTotal = chooseTopic && topicsKnown && count > TOPIC_PREVIEW_LIMIT
  const browseTopics = hasTopics ? <Button type="button" className="project-home__browse"
    aria-label={showTotal ? `View all ${count} Topics` : undefined} onClick={() => showDirectory('topics')}>
    {chooseTopic ? null : <TopicIcon size={14} />}
    {showTotal ? `View all ${count}` : 'Browse Topics'}
  </Button> : null
  const leadTitle = waitingForTopics ? (topicDiscoveryError ? 'Topics unavailable' : 'Checking Topics…')
    : recovery ? recovery.candidate.label || 'Previous session'
    : lead ? lead.topic.title : 'Start your first Topic'
  const leadDescription = waitingForTopics
    ? topicDiscoveryError ? `Topics could not be refreshed: ${topicDiscoveryError}. Existing Topics and drafts remain available.` : 'You can browse project knowledge while the directory loads.'
    : recovery ? `Topic · ${recovery.topic.title}`
    : lead ? lead.topic.summary : 'Keep a discussion and its files together in this project.'
  const currentResumeState = resumeOperation && resumeOperation.key === recoveryKey
    ? resumeOperation.state : null

  return <section className="project-home-surface" data-project-home data-project-home-space={category.spaceId}>
    <header className="project-home__hero">
      <div className="project-home__mark" aria-hidden="true">
        <span className="project-home__paper project-home__paper--back" />
        <span className="project-home__paper project-home__paper--middle" />
        <span className="project-home__paper project-home__paper--front">
          <SpaceObjectIcon workspaceId={workspaceId ?? null} folderIdentityKey={target.key} kind={target.kind} name={category.title} manualIcon={manualIcon} imageTarget={target.imageTarget} visible={visible} />
        </span>
      </div>
      <div className="project-home__hero-copy">
        <span className="project-home__eyebrow">Project home</span>
        <h1>{category.title}</h1>
        <div className="project-home__hero-meta">
          <span>{hostLabel}</span>
          <span title={category.directoryPath}>{displayPath(category.directoryPath, category.hostId)}</span>
          {!topicsKnown && !waitingForTopics ? <span>Topic count unavailable</span> : null}
          {topicsKnown && hasTopics ? <span>{count} {count === 1 ? 'Topic' : 'Topics'}</span> : null}
        </div>
      </div>
    </header>
    {category.readError ? <p className="project-home__notice" role="status">Project description is temporarily unavailable. Existing Topics and drafts remain available.</p> : null}
    {branchError ? <p className="project-home__notice" role="status">
      Git status unavailable. {branchError}{' '}
      <Button type="button" aria-label="Retry Git discovery" onClick={() => void refreshBranches()}>Retry Git</Button>
    </p> : null}
    {topicDiscoveryError && !waitingForTopics ? <p className="project-home__notice" role="status" data-directory-feedback>Topics could not be refreshed: {topicDiscoveryError}. Existing Topics and drafts remain available. <Button type="button" aria-label="Retry Topics" onClick={() => void retryTopicDiscovery()}>Retry Topics</Button></p> : null}
    {topicReadErrors.length && !topicDiscoveryError ? <p className="project-home__notice" role="status">
      {topicReadErrors.length === 1 ? `A Topic directory could not be confirmed: ${topicReadErrors[0]}.` : `${topicReadErrors.length} Topic directories could not be confirmed.`}
      {' '}Existing Topics and drafts remain available. <Button type="button" aria-label="Retry Topics" onClick={() => void retryTopicDiscovery()}>Retry Topics</Button>
    </p> : null}
    {!topicsKnown && !waitingForTopics && !topicDiscoveryError && !category.readError ? <p className="project-home__notice" role="status">Topics are still being checked. Existing work remains available.</p> : null}
    {creationIssue && !topicDiscoveryError && !category.readError && topicsKnown ? <p className="project-home__notice" role="status">{creationIssue}</p> : null}

    {leadState ? <section className={`project-home__lead project-home__lead--${leadState}`} aria-label="Next step" data-home-state={leadState} data-directory-feedback={waitingForTopics || undefined}
      aria-busy={currentResumeState === 'resuming' || undefined}>
      <div className="project-home__lead-copy">
        {recovery || lead ? <span className="project-home__lead-kicker">
          {recovery ? <ResumeIcon size={14} /> : <TopicIcon size={14} />}
          {recovery ? 'Resume session' : lead?.active ? 'In progress' : 'Last active Topic'}
        </span> : null}
        <h2>{leadTitle}</h2>
        {leadDescription ? <p role={waitingForTopics ? 'status' : undefined}>{leadDescription}</p> : null}
        {currentResumeState === 'resuming' ? <p className="project-home__lead-status" role="status">Restoring the original workface…</p> : null}
        {currentResumeState === 'unconfirmed' ? <p className="project-home__lead-status" role="status">The original workface is kept. Recovery is not confirmed yet.</p> : null}
        {currentResumeState === 'failed' ? <p className="project-home__lead-status" role="status">The original workface is kept. Recovery needs another review.</p> : null}
      </div>
      {waitingForTopics && topicDiscoveryError ? <div className="project-home__lead-action">
        <Button type="button" aria-label="Retry Topics" onClick={() => void retryTopicDiscovery()}>Retry Topics</Button>
      </div> : null}
      {!waitingForTopics ? <div className="project-home__lead-action">
        {recoveryCandidate
          ? <Button type="button" variant="primary" aria-label={`Resume ${recoveryCandidate.label || 'your previous work'}`} disabled={currentResumeState === 'resuming'} onClick={() => void resumeCandidate()}><ResumeIcon size={15} />{currentResumeState === 'resuming' ? 'Restoring…' : 'Resume'}</Button>
          : lead
            ? <Button type="button" variant="primary" aria-label={`Continue ${lead.topic.title}`} onClick={() => continueTopic(lead.topic)}><ArrowIcon size={15} />Continue</Button>
            : <Button type="button" variant="primary" aria-label="Create first Topic" title={creationTitle} disabled={creationDisabled} aria-busy={creating || undefined} onClick={() => void createTopic()}><AddIcon size={15} />{creating ? 'Creating…' : 'New Topic'}</Button>}
      </div> : null}
    </section> : null}

    {chooseTopic && !positions.length && !hasPins ? <p className="project-home__guide">
      Choose a Topic from the list to open its conversations and files.
    </p> : null}
    <div className="project-home__actions" role="group" aria-label="Project actions">
      {!firstTopic && !waitingForTopics ? <Button type="button" disabled={creationDisabled} aria-busy={creating || undefined} title={creationTitle} onClick={() => void createTopic()}><AddIcon size={14} />{creating ? 'Creating…' : 'New Topic'}</Button> : null}
      {!chooseTopic ? browseTopics : null}
      <Button type="button" className="project-home__knowledge" aria-label="Open project Knowledge" onClick={() => showDirectory('knowledge')}><KnowledgeIcon size={14} />Knowledge</Button>
      {hasGit && workspaceId ? <Button type="button" aria-label="Open branches and worktrees"
        onClick={() => void openProjectBranches(workspaceId, sidebars?.revealTools).catch(reportError)}>
        <GitIcon size={14} />Branches &amp; worktrees
      </Button> : null}
    </div>

    <div className="project-home__work">
      <ProjectOpenTabs spaceId={category.spaceId} positions={positions} />
      {folder && hasPins ? <ProjectPinnedBranches project={folder} visible={visible} snapshot={branchSnapshot} /> : null}
      {recent.length ? <section className="project-home__card" aria-label="Recent work">
        <div className="project-home__card-heading"><span><TopicIcon size={14} />Recent work</span></div>
        <div className="project-home__recent-list">
          {recent.map(({ topic, active }) => <TopicLink key={'zoneId' in topic.target ? topic.target.zoneId : topic.target.id} title={topic.title}
            detail={active ? 'In progress' : topic.summary} onOpen={() => continueTopic(topic)} />)}
        </div>
      </section> : null}
      {chooseTopic ? <section className="project-home__card" aria-label="Topics" data-home-state="existing">
        <div className="project-home__card-heading"><span><TopicIcon size={14} />Topics</span>
          {browseTopics}
        </div>
        <div className="project-home__recent-list">
          {topicList.slice(0, TOPIC_PREVIEW_LIMIT).map(topic =>
            <TopicLink key={topic.id} title={topic.title} detail={topic.summary} onOpen={() => openTopic(topic.id)} />)}
          {directories.slice(0, Math.max(0, TOPIC_PREVIEW_LIMIT - topicList.length)).map(topic =>
            <TopicLink key={topic.zoneId} title={topic.title || topic.topicId} detail={topic.archived ? 'Archived' : topic.directoryPath}
              onOpen={() => void openDirectoryTopic(topic, category.spaceId)} />)}
        </div>
      </section> : null}
    </div>
  </section>
}

function TopicLink({ title, detail, onOpen }: { title: string; detail: string | null | undefined; onOpen(): void }) {
  return <button type="button" className="project-home__recent-item" aria-label={`Open ${title}`} onClick={onOpen} title={title}>
    <span className="project-home__recent-icon"><TopicIcon size={13} /></span>
    <span><strong>{title}</strong>{detail ? <small>{detail}</small> : null}</span>
    <ArrowIcon size={13} aria-hidden="true" />
  </button>
}
