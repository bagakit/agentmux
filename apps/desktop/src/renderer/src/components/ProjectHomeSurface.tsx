import { Button } from '@agentmux/client-ui/components/Button'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { projectWorkspaces } from '../lib/workspace-projects'
import { focusProjectZone, openDirectoryTopic, useDesktopProjectCatalog } from '../lib/project-topic-navigation'
import type { ProjectOverview } from '../lib/project-topic-navigation'
import { isTopicVisibleInBinding } from '@agentmux/host/topic-categories'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { ScratchTopicSnapshot, WorkspaceRecord } from '../../../shared/contracts'
import { projectOverviewIconTarget } from '../lib/space-object-appearance'
import { originalTopicAddress, workspaceZoneId } from '../../../shared/space-addresses'
import { scratchTopicsForWorkspace } from '../lib/scratch-topic-snapshots'
import { useTopicSessionPaths } from '../lib/topic-session-subscriptions'
import { openProjectBranches } from '../lib/project-branch-navigation'
import { openTopicDirectory } from '../lib/topic-directory-navigation'
import { useWorkspaceBranches } from '../hooks/useWorkspaceBranches'
import { useAppStore } from '../store'
import { useProjectTopicCreation } from '../hooks/useProjectTopicCreation'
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
const ACTIVE_SESSION_STATES = new Set(['starting', 'running', 'working'])

// The global directory has no selected Project and no implicit write target.
export function AllTopicsHome({ scratchWorkspace }: { scratchWorkspace: WorkspaceRecord }) {
  const catalog = useDesktopProjectCatalog()
  const config = useAppStore(state => state.config)
  const reportError = useAppStore(state => state.reportError)
  const sidebars = useContext(WindowSidebarLayoutContext)
  const folders = new Map(projectWorkspaces(config?.workspaces ?? []).map(project => [project.id, project]))
  const projects = catalog.projects.filter(project => project.topicZoneIds.length)
  return <section className="project-home-surface" aria-label="Projects with Topics">
    <header className="project-home__hero">
      <div className="project-home__hero-copy">
        <span className="project-home__eyebrow">Topic overview</span>
        <h1>Projects</h1>
        <div className="project-home__hero-meta">Choose a project to explore its work and knowledge.</div>
      </div>
    </header>
    {projects.length ? <div className="project-home__grid">
      {projects.map(project => {
        const { spaceId, name, topicZoneIds } = project
        const workspaceId = folders.get(spaceId)?.preferredWorkspaceId
        const zoneId = workspaceId && workspaceZoneId(spaceId, workspaceId)
        const open = () => {
          if (catalog.overviewById.has(spaceId)) void openTopicDirectory(scratchWorkspace, 'topics', spaceId, sidebars?.revealTools).catch(reportError)
          else if (zoneId && project.zoneIds.includes(zoneId)) void focusProjectZone(spaceId, zoneId)
          else reportError(new Error('The original project directory is unavailable. Choose a confirmed Topic from the directory.'))
        }
        return <section className="project-home__card" key={spaceId} aria-label={name}>
          <div className="project-home__card-heading"><span><FolderIcon size={14} />{project.hostId}</span>
            <small>{topicZoneIds.length} {topicZoneIds.length === 1 ? 'Topic' : 'Topics'}</small>
          </div>
          <button type="button" className="project-home__recent-item" onClick={open} title={project.directoryPath}>
            <span className="project-home__recent-icon"><TopicIcon size={13} /></span>
            <span><strong>{name}</strong><small>{project.directoryPath}</small></span>
            <ArrowIcon size={13} aria-hidden="true" />
          </button>
        </section>
      })}
    </div> : <p className="project-home__notice">Choose a Topic in the directory or start one from its Project.</p>}
  </section>
}

type ProjectHomeSurfaceProps = {
  category: ProjectOverview
  scratchWorkspace: WorkspaceRecord
  visible?: boolean
}

function categoryTopics(
  topics: readonly ScratchTopicSnapshot[] | null | undefined,
  category: ProjectOverview,
  bindings: ReturnType<typeof useAppStore.getState>['spaceZoneBindings'],
  workspace: WorkspaceRecord
): ScratchTopicSnapshot[] {
  return (topics ?? []).filter(topic => {
    const address = originalTopicAddress(workspace, topic, bindings)
    return Boolean(address && isTopicVisibleInBinding(topic, bindings[address.zoneId], bindings, category.spaceId))
  })
}

export function ProjectHomeSurface({ category, scratchWorkspace, visible = true }: ProjectHomeSurfaceProps) {
  const config = useAppStore(state => state.config)
  const bindings = useAppStore(state => state.spaceZoneBindings)
  const topicsSnapshot = useAppStore(state => scratchTopicsForWorkspace(state.scratchTopicSnapshots, scratchWorkspace))
  const topicSnapshot = useAppStore(state => state.scratchTopicSnapshots[scratchWorkspace.id])
  const sessions = useAppStore(state => state.sessions)
  const recoveryCandidates = useAppStore(state => state.recoveryCandidates)
  const { creating, createTopic: requestCreation } = useProjectTopicCreation(scratchWorkspace, category.spaceId)
  const openScratchTopic = useAppStore(state => state.openScratchTopic)
  const recoverSession = useAppStore(state => state.recoverSession)
  const reportError = useAppStore(state => state.reportError)
  const catalog = useDesktopProjectCatalog()
  const directories = (catalog.bySpace.get(category.spaceId) ?? []).filter(topic => topic.source === 'directory')
  const topicList = useMemo(() => categoryTopics(topicsSnapshot, category, bindings, scratchWorkspace),
    [topicsSnapshot, category, bindings, scratchWorkspace])
  const topicScopeMatches = topicSnapshot?.scope === JSON.stringify([scratchWorkspace.hostId, scratchWorkspace.path])
  const sidebars = useContext(WindowSidebarLayoutContext)
  const topicDiscoveryError = topicScopeMatches ? topicSnapshot?.discoveryError ?? null : null
  const topicsKnown = topicScopeMatches && topicSnapshot?.topics !== null && topicSnapshot?.topics !== undefined && !topicDiscoveryError
  const topicReadErrors = topicList.flatMap(topic => topic.readError ? [topic.readError] : [])
  const creationIssue = topicCreationIssue(category, scratchWorkspace, config, true) ??
    (topicDiscoveryError ? 'Topics could not be refreshed. Retry Topics before creating a Topic.' :
      !topicsKnown ? 'Topics are not confirmed yet. Refresh Topics before creating a Topic.' : null)
  const topicPaths = useTopicSessionPaths(scratchWorkspace, topicList)
  const projectWorkspace = config?.workspaces.find(item => item.hostId === category.hostId && item.path === category.directoryPath)
  const target = projectOverviewIconTarget(category)
  const manualIcon = useAppStore(state => state.spaceObjectIcons[target.key] ?? null)
  // Multiple directory Topics may share a cwd. Only confirmed managed aliases identify work here.
  const activity = useMemo(() => {
    const byPath = new Map<string, { latest: number; active: boolean }>()
    let activeSessions = 0
    for (const paths of topicPaths.values()) for (const path of paths) byPath.set(path, { latest: 0, active: false })
    for (const session of sessions) {
      if (session.hostId !== category.hostId) continue
      const item = byPath.get(session.workspacePath)
      if (!item) continue
      item.latest = Math.max(item.latest, session.updatedAt)
      if (session.processState === 'running' && ACTIVE_SESSION_STATES.has(session.status.state)) {
        item.active = true
        activeSessions++
      }
    }
    const work = topicList.map(topic => {
      let latest = 0, active = false
      for (const path of topicPaths.get(topic.id) ?? []) {
        const item = byPath.get(path)!
        latest = Math.max(latest, item.latest)
        active ||= item.active
      }
      return { topic, active, latest }
    })
    return { activeSessions, activeTopic: work.find(item => item.active)?.topic, byPath,
      recent: work.filter(item => item.latest > 0).sort((a, b) => b.latest - a.latest || a.topic.title.localeCompare(b.topic.title)).slice(0, 3) }
  }, [category.hostId, sessions, topicList, topicPaths])
  const { recent, activeSessions, activeTopic } = activity
  const recoveryCandidate = recoveryCandidates
    .filter(candidate => candidate.hostId === category.hostId && activity.byPath.has(candidate.workspacePath))
    .sort((left, right) => right.updatedAt - left.updatedAt)[0]
  const { snapshot: branchSnapshot } = useWorkspaceBranches(projectWorkspace?.id ?? null, visible)
  const hasGit = branchSnapshot?.kind === 'git-repository'
  const latestTopic = recent[0]?.topic
  const existingTopic = topicList[0]
  const firstDirectory = directories.find(topic => !topic.archived) ?? directories[0]
  const count = topicList.length + directories.length
  const hasTopics = count > 0
  const leadState = !topicsKnown ? (topicDiscoveryError ? 'error' : 'unknown') :
    recoveryCandidate ? 'recovery' : activeTopic ? 'active' : latestTopic ? 'recent' : hasTopics ? 'existing' : 'empty'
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
    if (creationIssue || creating) return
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

  const leadTopic = activeTopic ?? latestTopic ?? existingTopic
  const existing = existingTopic ?? firstDirectory
  const leadAction = activeTopic || latestTopic ? 'Continue' : 'Open Topic'
  const leadButtonLabel = leadAction === 'Continue' ? 'Continue' : 'Open Topic'
  const waitingForTopics = !topicsKnown && !existing && !recoveryCandidate
  const leadTitle = waitingForTopics
    ? topicDiscoveryError ? 'Topics unavailable' : 'Checking Topics…'
    : recoveryCandidate
    ? recoveryCandidate.label || 'Resume your previous work'
    : activeTopic
      ? `Continue ${activeTopic.title}`
      : latestTopic
        ? `Return to ${latestTopic.title}`
        : existing
          ? `Open ${existing.title}`
        : 'Start your first Topic'
  const leadDescription = waitingForTopics
    ? topicDiscoveryError ? `Topics could not be refreshed: ${topicDiscoveryError}. Existing Topics and drafts remain available.` : 'You can browse project knowledge while the directory loads.'
    : recoveryCandidate
    ? 'Your original session is available for an explicit recovery attempt.'
    : activeTopic
      ? 'An active session is already moving this project forward.'
      : latestTopic
        ? 'Pick up the latest thread with its files and notes close by.'
        : existing
          ? 'Open the existing Topic and continue from its saved discussion and files.'
        : 'Create one durable Topic for the next decision, question or piece of work.'
  const currentResumeState = resumeOperation && resumeOperation.key === recoveryKey
    ? resumeOperation.state : null

  return <section className="project-home-surface" data-project-home data-project-home-space={category.spaceId}>
    <header className="project-home__hero">
      <div className="project-home__mark" aria-hidden="true">
        <span className="project-home__paper project-home__paper--back" />
        <span className="project-home__paper project-home__paper--middle" />
        <span className="project-home__paper project-home__paper--front">
          <SpaceObjectIcon workspaceId={projectWorkspace?.id ?? null} folderIdentityKey={target.key} kind={target.kind} name={category.title} manualIcon={manualIcon} imageTarget={target.imageTarget} visible={visible} />
        </span>
      </div>
      <div className="project-home__hero-copy">
        <span className="project-home__eyebrow">Project home</span>
        <h1>{category.title}</h1>
        <div className="project-home__hero-meta">
          <span>{category.hostId}</span>
          <span title={category.directoryPath}>{category.directoryPath}</span>
          {!topicsKnown && !waitingForTopics ? <span>Topic count unavailable</span> : null}
          {topicsKnown && hasTopics ? <span>{count} {count === 1 ? 'Topic' : 'Topics'}</span> : null}
          {activeSessions ? <span>{activeSessions} active</span> : null}
        </div>
      </div>
    </header>
    {category.readError ? <p className="project-home__notice" role="status">Project description is temporarily unavailable. Existing Topics and drafts remain available.</p> : null}
    {topicDiscoveryError && !waitingForTopics ? <p className="project-home__notice" role="status">Topics could not be refreshed: {topicDiscoveryError}. Existing Topics and drafts remain available. <Button type="button" aria-label="Retry Topics" onClick={() => void retryTopicDiscovery()}>Retry Topics</Button></p> : null}
    {topicReadErrors.length && !topicDiscoveryError ? <p className="project-home__notice" role="status">
      {topicReadErrors.length === 1 ? `A Topic directory could not be confirmed: ${topicReadErrors[0]}.` : `${topicReadErrors.length} Topic directories could not be confirmed.`}
      {' '}Existing Topics and drafts remain available. <Button type="button" aria-label="Retry Topics" onClick={() => void retryTopicDiscovery()}>Retry Topics</Button>
    </p> : null}
    {!topicsKnown && !waitingForTopics && !topicDiscoveryError && !category.readError ? <p className="project-home__notice" role="status">Topics are still being checked. Existing work remains available.</p> : null}
    {creationIssue && !topicDiscoveryError && !category.readError && topicsKnown ? <p className="project-home__notice" role="status">{creationIssue}</p> : null}

    <section className={`project-home__lead project-home__lead--${leadState}`} aria-label="Next step" data-home-state={leadState}
      aria-busy={currentResumeState === 'resuming' || undefined}>
      <div className="project-home__lead-copy">
        <span className="project-home__lead-kicker">
          {recoveryCandidate ? <ResumeIcon size={14} /> : activeTopic ? <TopicIcon size={14} /> : existing ? <TopicIcon size={14} /> : <ArrowIcon size={14} />}
          {recoveryCandidate ? 'Resume your work' : activeTopic ? 'In progress' : latestTopic ? 'Continue working' : existing ? 'Existing Topic' : 'Next step'}
        </span>
        <h2>{leadTitle}</h2>
        <p role={waitingForTopics ? 'status' : undefined}>{leadDescription}</p>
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
          : leadTopic
            ? <Button type="button" variant="primary" aria-label={`${leadAction === 'Open Topic' ? 'Open' : leadAction} ${leadTopic.title}`} onClick={() => void openScratchTopic(leadTopic.id, SCRATCH_WORKSPACE_ID, { displaySpaceId: category.spaceId }).catch(reportError)}><ArrowIcon size={15} />{leadButtonLabel}</Button>
            : firstDirectory
            ? <Button type="button" variant="primary" aria-label={`Open ${firstDirectory.title}`}
                onClick={() => void openDirectoryTopic(firstDirectory, category.spaceId)}><ArrowIcon size={15} />Open Topic</Button>
            : <Button type="button" variant="primary" aria-label="Create first Topic" disabled={creating || Boolean(creationIssue)} aria-busy={creating || undefined} onClick={() => void createTopic()}><AddIcon size={15} />{creating ? 'Creating…' : 'New Topic'}</Button>}
      </div> : null}
    </section>

    <div className="project-home__grid">
      {recent.length ? <section className="project-home__card project-home__card--recent" aria-label="Recent work">
        <div className="project-home__card-heading"><span><TopicIcon size={14} />Recent work</span><small>{activeSessions ? `${activeSessions} active` : 'Start anywhere'}</small></div>
        <div className="project-home__recent-list">
          {recent.map(({ topic }) => <button type="button" className="project-home__recent-item" key={topic.id}
            aria-label={`Open ${topic.title}`} onClick={() => void openScratchTopic(topic.id, SCRATCH_WORKSPACE_ID, { displaySpaceId: category.spaceId }).catch(reportError)}>
            <span className="project-home__recent-icon"><TopicIcon size={13} /></span>
            <span><strong>{topic.title}</strong><small>{topic.summary || 'Open its discussion and files'}</small></span>
            <ArrowIcon size={13} aria-hidden="true" />
          </button>)}
        </div>
      </section>
      : null}

      {hasTopics ? <section className="project-home__card" aria-label="Start a Topic">
        <div className="project-home__card-heading"><span><AddIcon size={14} />Start a Topic</span></div>
        <p>Turn the next decision into a durable discussion with its own files and knowledge.</p>
        <div className="project-home__actions">
          <Button type="button" disabled={creating || Boolean(creationIssue)} aria-busy={creating || undefined} title={creationIssue ?? `Create a Topic in ${category.title}`} onClick={() => void createTopic()}><AddIcon size={14} />{creating ? 'Creating…' : 'New Topic'}</Button>
          <Button type="button" className="project-home__browse" onClick={() => showDirectory('topics')}>Browse Topics</Button>
        </div>
      </section> : null}

      <section className="project-home__card" aria-label="Project knowledge">
        <div className="project-home__card-heading"><span><KnowledgeIcon size={14} />Knowledge</span></div>
        <p>Search this project’s Topics and Markdown files, then add verified sources to a Topic.</p>
        <button type="button" className="project-home__text-action" aria-label="Open project Knowledge" onClick={() => showDirectory('knowledge')}>
          <FolderIcon size={13} />Open Knowledge<ArrowIcon size={13} aria-hidden="true" />
        </button>
      </section>

      {hasGit ? <section className="project-home__card" aria-label="Git worktrees">
        <div className="project-home__card-heading"><span><GitIcon size={14} />Branches &amp; worktrees</span></div>
        <p>{projectWorkspace ? 'Inspect the project repository, branches and saved worktrees.' : 'Register the original project folder to inspect Git branches and worktrees.'}</p>
        <button type="button" className="project-home__text-action" aria-label="Open branches and worktrees" onClick={() => projectWorkspace && void openProjectBranches(projectWorkspace.id, sidebars?.revealTools).catch(reportError)}>
          <GitIcon size={13} />Open branches &amp; worktrees<ArrowIcon size={13} aria-hidden="true" />
        </button>
      </section> : null}
    </div>
  </section>
}
