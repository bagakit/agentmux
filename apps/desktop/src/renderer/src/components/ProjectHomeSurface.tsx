import { Button } from '@agentmux/client-ui/components/Button'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useRef, useState } from 'react'
import type { TopicCategory } from '@agentmux/core/control'
import { isKnowledgeTopicInBindings } from '@agentmux/host/topic-categories'
import { SCRATCH_WORKSPACE_ID, scratchTopicPhysicalPath } from '@agentmux/host/mote-model'
import type { ScratchTopicSnapshot, WorkspaceRecord } from '../../../shared/contracts'
import { categorySpaceIconTarget } from '../lib/space-object-appearance'
import { originalTopicAddress } from '../../../shared/space-addresses'
import { scratchTopicsForWorkspace } from '../lib/scratch-topic-snapshots'
import { useTopicSessionPaths } from '../lib/topic-session-subscriptions'
import { openTopicDirectory } from '../lib/topic-directory-navigation'
import { useWorkspaceBranches } from '../hooks/useWorkspaceBranches'
import { useAppStore } from '../store'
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

type ProjectHomeSurfaceProps = {
  category: TopicCategory
  scratchWorkspace: WorkspaceRecord
  visible?: boolean
}

function categoryTopics(
  topics: readonly ScratchTopicSnapshot[] | null | undefined,
  category: TopicCategory,
  bindings: ReturnType<typeof useAppStore.getState>['spaceZoneBindings'],
  workspace: WorkspaceRecord
): ScratchTopicSnapshot[] {
  return (topics ?? []).filter(topic => {
    if (!isKnowledgeTopicInBindings(topic, bindings)) return false
    const address = originalTopicAddress(workspace, topic, bindings)
    return Boolean(address && bindings[address.zoneId]?.relations?.[category.spaceId] === true)
  })
}

export function ProjectHomeSurface({ category, scratchWorkspace, visible = true }: ProjectHomeSurfaceProps) {
  const config = useAppStore(state => state.config)
  const bindings = useAppStore(state => state.spaceZoneBindings)
  const topicsSnapshot = useAppStore(state => scratchTopicsForWorkspace(state.scratchTopicSnapshots, scratchWorkspace))
  const topicSnapshot = useAppStore(state => state.scratchTopicSnapshots[scratchWorkspace.id])
  const sessions = useAppStore(state => state.sessions)
  const recoveryCandidates = useAppStore(state => state.recoveryCandidates)
  const createScratchTopic = useAppStore(state => state.createScratchTopic)
  const openScratchTopic = useAppStore(state => state.openScratchTopic)
  const recoverSession = useAppStore(state => state.recoverSession)
  const reportError = useAppStore(state => state.reportError)
  const topicList = categoryTopics(topicsSnapshot, category, bindings, scratchWorkspace)
  const topicScopeMatches = topicSnapshot?.scope === JSON.stringify([scratchWorkspace.hostId, scratchWorkspace.path])
  const topicsReading = topicScopeMatches && Boolean(topicSnapshot?.reading)
  const topicDiscoveryError = topicScopeMatches ? topicSnapshot?.discoveryError ?? null : null
  const topicsKnown = topicScopeMatches && topicSnapshot?.topics !== null && topicSnapshot?.topics !== undefined && !topicDiscoveryError
  const topicReadErrors = topicList.flatMap(topic => topic.readError ? [topic.readError] : [])
  const creationIssue = topicCreationIssue(category, scratchWorkspace, config, true) ??
    (topicDiscoveryError ? 'Topics could not be refreshed. Retry Topics before creating a Topic.' :
      topicsReading ? 'Topics are being refreshed. Existing Topics remain available.' :
        !topicsKnown ? 'Topics are not confirmed yet. Refresh Topics before creating a Topic.' : null)
  const topicPaths = useTopicSessionPaths(scratchWorkspace, topicList)
  const projectWorkspace = config?.workspaces.find(item => item.hostId === category.hostId && item.path === category.directoryPath)
  const target = categorySpaceIconTarget(category)
  const manualIcon = useAppStore(state => state.spaceObjectIcons[target.key] ?? null)
  const recent = topicList.map(topic => {
    const paths = new Set(topicPaths.get(topic.id) ?? [scratchTopicPhysicalPath(scratchWorkspace, topic)])
    const latest = sessions
      .filter(session => session.hostId === category.hostId && paths.has(session.workspacePath))
      .reduce((value, session) => Math.max(value, session.updatedAt), 0)
    return { topic, latest }
  }).filter(item => item.latest > 0).sort((a, b) => b.latest - a.latest || a.topic.title.localeCompare(b.topic.title)).slice(0, 3)
  const activeSessions = sessions.filter(session => session.hostId === category.hostId && session.processState === 'running' &&
    ACTIVE_SESSION_STATES.has(session.status.state) &&
    topicList.some(topic => (topicPaths.get(topic.id) ?? []).includes(session.workspacePath))).length
  const activeTopic = topicList
    .map(topic => ({ topic, active: sessions.some(session => session.hostId === category.hostId && session.processState === 'running' &&
      ACTIVE_SESSION_STATES.has(session.status.state) && (topicPaths.get(topic.id) ?? []).includes(session.workspacePath)) }))
    .find(item => item.active)?.topic
  const recoveryCandidate = recoveryCandidates
    .filter(candidate => candidate.hostId === category.hostId && topicList.some(topic => (topicPaths.get(topic.id) ?? []).includes(candidate.workspacePath)))
    .sort((left, right) => right.updatedAt - left.updatedAt)[0]
  const { snapshot: branchSnapshot } = useWorkspaceBranches(projectWorkspace?.id ?? null, visible)
  const hasGit = branchSnapshot?.kind === 'git-repository'
  const latestTopic = recent[0]?.topic
  const existingTopic = topicList[0]
  const hasTopics = topicList.length > 0
  const leadState = !topicsKnown ? (topicDiscoveryError ? 'error' : 'unknown') :
    recoveryCandidate ? 'recovery' : activeTopic ? 'active' : latestTopic ? 'recent' : existingTopic ? 'existing' : 'empty'
  const [resumeOperation, setResumeOperation] = useState<{ sessionId: string; generation: number; state: 'resuming' | 'unconfirmed' | 'failed' } | null>(null)
  const resumeGenerationRef = useRef(0)
  const recoveryCandidateIdRef = useRef<string | undefined>(undefined)
  recoveryCandidateIdRef.current = recoveryCandidate?.agentSessionId
  useEffect(() => {
    if (resumeOperation && resumeOperation.sessionId !== recoveryCandidate?.agentSessionId) {
      resumeGenerationRef.current += 1
      setResumeOperation(null)
    }
  }, [recoveryCandidate?.agentSessionId, resumeOperation])

  async function createTopic(): Promise<void> {
    if (creationIssue || !topicsKnown) {
      reportError(new Error(creationIssue ?? 'Topics are still being checked. Refresh Topics before creating a Topic.'))
      return
    }
    try {
      await createScratchTopic(undefined, undefined, { categoryId: category.categoryId })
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

  async function openProjectTool(view: 'files' | 'git'): Promise<void> {
    if (view === 'files') {
      await openTopicDirectory(scratchWorkspace, 'knowledge', category.spaceId)
      return
    }
    if (!projectWorkspace || !hasGit) return
    const state = useAppStore.getState()
    await state.selectWorkspace(projectWorkspace.id)
    state.setWorkspaceTool(view === 'git' ? 'git' : 'files-branches')
    if (view === 'git') state.setWorkspaceGitView('branches')
  }

  async function resumeCandidate(): Promise<void> {
    if (!recoveryCandidate) return
    const sessionId = recoveryCandidate.agentSessionId
    const generation = resumeGenerationRef.current + 1
    resumeGenerationRef.current = generation
    setResumeOperation({ sessionId, generation, state: 'resuming' })
    try {
      const recovered = await recoverSession(sessionId)
      if (recoveryCandidateIdRef.current === sessionId && resumeGenerationRef.current === generation)
        setResumeOperation(recovered ? null : { sessionId, generation, state: 'unconfirmed' })
    } catch (cause) {
      if (recoveryCandidateIdRef.current === sessionId && resumeGenerationRef.current === generation) {
        reportError(cause)
        setResumeOperation({ sessionId, generation, state: 'failed' })
      }
    }
  }

  const leadTopic = activeTopic ?? latestTopic ?? existingTopic
  const leadAction = activeTopic || latestTopic ? 'Continue' : 'Open Topic'
  const leadButtonLabel = leadAction === 'Continue' ? 'Continue' : 'Open Topic'
  const leadTitle = recoveryCandidate
    ? recoveryCandidate.label || 'Resume your previous work'
    : activeTopic
      ? `Continue ${activeTopic.title}`
      : latestTopic
        ? `Return to ${latestTopic.title}`
        : existingTopic
          ? `Open ${existingTopic.title}`
        : 'Start with one clear next step'
  const leadDescription = recoveryCandidate
    ? 'Your original session is available for an explicit recovery attempt.'
    : activeTopic
      ? 'An active session is already moving this project forward.'
      : latestTopic
        ? 'Pick up the latest thread with its files and notes close by.'
        : existingTopic
          ? 'Open the existing Topic and continue from its saved discussion and files.'
        : 'Create one durable Topic for the next decision, question or piece of work.'
  const currentResumeState = resumeOperation && recoveryCandidate && resumeOperation.sessionId === recoveryCandidate.agentSessionId
    ? resumeOperation.state : null

  return <section className="project-home-surface" data-project-home data-project-home-space={category.spaceId}>
    <header className="project-home__hero">
      <div className="project-home__mark" aria-hidden="true">
        <span className="project-home__paper project-home__paper--back" />
        <span className="project-home__paper project-home__paper--middle" />
        <span className="project-home__paper project-home__paper--front">
          <SpaceObjectIcon kind="category" name={category.title} manualIcon={manualIcon} imageTarget={target.imageTarget} visible={visible} />
        </span>
      </div>
      <div className="project-home__hero-copy">
        <span className="project-home__eyebrow">Project home</span>
        <h1>{category.title}</h1>
        <div className="project-home__hero-meta">
          <span>{category.hostId}</span>
          <span title={category.directoryPath}>{category.directoryPath}</span>
          <span>{topicsKnown ? `${topicList.length} ${topicList.length === 1 ? 'Topic' : 'Topics'}` : 'Topic count unavailable'}</span>
          {activeSessions ? <span>{activeSessions} active</span> : null}
        </div>
      </div>
    </header>
    {category.readError ? <p className="project-home__notice" role="status">Project description is temporarily unavailable. Existing Topics and drafts remain available.</p> : null}
    {topicDiscoveryError ? <p className="project-home__notice" role="status">Topics could not be refreshed: {topicDiscoveryError}. Existing Topics and drafts remain available. <Button type="button" aria-label="Retry Topics" onClick={() => void retryTopicDiscovery()}>Retry Topics</Button></p> : null}
    {topicReadErrors.length && !topicDiscoveryError ? <p className="project-home__notice" role="status">
      {topicReadErrors.length === 1 ? `A Topic directory could not be confirmed: ${topicReadErrors[0]}.` : `${topicReadErrors.length} Topic directories could not be confirmed.`}
      {' '}Existing Topics and drafts remain available. <Button type="button" aria-label="Retry Topics" onClick={() => void retryTopicDiscovery()}>Retry Topics</Button>
    </p> : null}
    {!topicsKnown && !topicDiscoveryError && !category.readError ? <p className="project-home__notice" role="status">Topics are still being checked. Existing work remains available.</p> : null}
    {creationIssue && !topicDiscoveryError && !topicsReading ? <p className="project-home__notice" role="status">{creationIssue}</p> : null}

    <section className={`project-home__lead project-home__lead--${leadState}`} aria-label="Next step" data-home-state={leadState}
      aria-busy={currentResumeState === 'resuming' || undefined}>
      <div className="project-home__lead-copy">
        <span className="project-home__lead-kicker">
          {recoveryCandidate ? <ResumeIcon size={14} /> : activeTopic ? <TopicIcon size={14} /> : existingTopic ? <TopicIcon size={14} /> : <ArrowIcon size={14} />}
          {recoveryCandidate ? 'Resume your work' : activeTopic ? 'In progress' : latestTopic ? 'Continue working' : existingTopic ? 'Existing Topic' : 'Next step'}
        </span>
        <h2>{leadTitle}</h2>
        <p>{leadDescription}</p>
        {currentResumeState === 'resuming' ? <p className="project-home__lead-status" role="status">Restoring the original workface…</p> : null}
        {currentResumeState === 'unconfirmed' ? <p className="project-home__lead-status" role="status">The original workface is kept. Recovery is not confirmed yet.</p> : null}
        {currentResumeState === 'failed' ? <p className="project-home__lead-status" role="status">The original workface is kept. Recovery needs another review.</p> : null}
      </div>
      <div className="project-home__lead-action">
        {!topicsKnown && !leadTopic
          ? <p className="project-home__lead-status" role="status">{topicDiscoveryError ? 'Topic discovery failed. Retry above to inspect the original directory.' : 'Topic discovery is still in progress.'}</p>
          : recoveryCandidate
          ? <Button type="button" variant="primary" aria-label={`Resume ${recoveryCandidate.label || 'your previous work'}`} disabled={currentResumeState === 'resuming'} onClick={() => void resumeCandidate()}><ResumeIcon size={15} />{currentResumeState === 'resuming' ? 'Restoring…' : 'Resume'}</Button>
          : leadTopic
            ? <Button type="button" variant="primary" aria-label={`${leadAction === 'Open Topic' ? 'Open' : leadAction} ${leadTopic.title}`} onClick={() => void openScratchTopic(leadTopic.id, SCRATCH_WORKSPACE_ID)}><ArrowIcon size={15} />{leadButtonLabel}</Button>
            : <Button type="button" variant="primary" aria-label="Create first Topic" disabled={Boolean(creationIssue)} onClick={() => void createTopic()}><AddIcon size={15} />New Topic</Button>}
      </div>
    </section>

    <div className="project-home__grid">
      {recent.length ? <section className="project-home__card project-home__card--recent" aria-label="Recent work">
        <div className="project-home__card-heading"><span><TopicIcon size={14} />Recent work</span><small>{activeSessions ? `${activeSessions} active` : 'Start anywhere'}</small></div>
        <div className="project-home__recent-list">
          {recent.map(({ topic }) => <button type="button" className="project-home__recent-item" key={topic.id}
            aria-label={`Open ${topic.title}`} onClick={() => void openScratchTopic(topic.id, SCRATCH_WORKSPACE_ID)}>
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
          <Button type="button" variant="primary" disabled={Boolean(creationIssue)} onClick={() => void createTopic()}><AddIcon size={14} />New Topic</Button>
          <Button type="button" onClick={() => void openTopicDirectory(scratchWorkspace, 'topics', category.spaceId)}>Browse Topics</Button>
        </div>
      </section> : null}

      <section className="project-home__card" aria-label="Project knowledge">
        <div className="project-home__card-heading"><span><KnowledgeIcon size={14} />Knowledge</span></div>
        <p>Search this project’s Topics and Markdown files, then add verified sources to a Topic.</p>
        <button type="button" className="project-home__text-action" aria-label="Open project Knowledge" onClick={() => void openProjectTool('files')}>
          <FolderIcon size={13} />Open Knowledge<ArrowIcon size={13} aria-hidden="true" />
        </button>
      </section>

      {hasGit ? <section className="project-home__card" aria-label="Git worktrees">
        <div className="project-home__card-heading"><span><GitIcon size={14} />Branches &amp; worktrees</span></div>
        <p>{projectWorkspace ? 'Inspect the project repository, branches and saved worktrees.' : 'Register the original project folder to inspect Git branches and worktrees.'}</p>
        <button type="button" className="project-home__text-action" aria-label="Open branches and worktrees" onClick={() => void openProjectTool('git')}>
          <GitIcon size={13} />Open branches &amp; worktrees<ArrowIcon size={13} aria-hidden="true" />
        </button>
      </section> : null}
    </div>
  </section>
}
