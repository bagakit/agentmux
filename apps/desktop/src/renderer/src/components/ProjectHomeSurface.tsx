import { Button } from '@agentmux/client-ui/components/Button'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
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
import '../styles/project-home.css'

const TopicIcon = semanticIconComponent('object.topic')
const KnowledgeIcon = semanticIconComponent('object.bookmark')
const GitIcon = semanticIconComponent('object.repository')
const FolderIcon = semanticIconComponent('object.folder')
const ArrowIcon = semanticIconComponent('navigation.forward')
const AddIcon = semanticIconComponent('action.create-topic')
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
  const sessions = useAppStore(state => state.sessions)
  const createScratchTopic = useAppStore(state => state.createScratchTopic)
  const openScratchTopic = useAppStore(state => state.openScratchTopic)
  const reportError = useAppStore(state => state.reportError)
  const topicList = categoryTopics(topicsSnapshot, category, bindings, scratchWorkspace)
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
  const { snapshot: branchSnapshot } = useWorkspaceBranches(projectWorkspace?.id ?? null, visible)
  const hasGit = branchSnapshot?.kind === 'git-repository'

  async function createTopic(): Promise<void> {
    try {
      await createScratchTopic(undefined, undefined, { categoryId: category.categoryId })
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
        <span className="project-home__eyebrow">Project</span>
        <h1>{category.title}</h1>
        <p>{category.hostId} · {category.directoryPath} · {topicList.length} Topics</p>
      </div>
    </header>
    {category.readError ? <p className="project-home__notice" role="status">Project description is temporarily unavailable. Existing Topics and drafts remain available.</p> : null}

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

      <section className="project-home__card" aria-label="Start a Topic">
        <div className="project-home__card-heading"><span><AddIcon size={14} />Start a Topic</span></div>
        <p>Create a durable discussion with its own drafts, files and knowledge references.</p>
        <div className="project-home__actions">
          <Button type="button" variant="primary" onClick={() => void createTopic()}><AddIcon size={14} />New Topic</Button>
          <Button type="button" onClick={() => void openTopicDirectory(scratchWorkspace, 'topics', category.spaceId)}>Browse Topics</Button>
        </div>
      </section>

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
