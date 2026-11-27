import { Button } from '@agentmux/client-ui/components/Button'
import { scratchTopicsForConfig } from '../lib/scratch-topic-snapshots'
import type { ReactNode } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { AgentTimelineItem } from '../../../shared/contracts'
import { sessionPresentationById } from '../lib/session-presentation'
import { useSessionTimelineObservation } from '../lib/use-session-timeline-observation'
import { parseHttpLinkUrl } from '@agentmux/client-ui/link-url'
import { type OpenHttpLinkOrigin } from '../lib/open-destination'
import { capturedToolEdit } from '@agentmux/core/conversation'
import { workspaceRelativeGitPath } from '../lib/git-path-coordinates'
import { resolveWorkspaceRelativePath } from '@agentmux/client-ui/terminal-path-link'
import { workspaceForSession } from '../lib/workbench-tabs'
import { useGitStatus } from '../hooks/useGitStatus'
import { useAppStore } from '../store'

const ThemeStatusCompletedIcon = semanticIconComponent('status.completed')
const ThemeObjectActivityIcon = semanticIconComponent('object.activity')
const ThemeFileDiffIcon = semanticIconComponent('file.diff')
const ThemeObjectBrowserIcon = semanticIconComponent('object.browser')
const ThemeObjectConversationIcon = semanticIconComponent('object.conversation')

const NO_TIMELINE_ITEMS: readonly AgentTimelineItem[] = []

function resultTargets(items: readonly AgentTimelineItem[]): { diffPath: string | null; previewUrls: string[] } {
  let diffPath: string | null = null
  const previewUrls: string[] = []
  for (const item of [...items].reverse()) {
    if (!diffPath) diffPath = capturedToolEdit(item)?.filePath ?? null
    for (const match of (item.content ?? '').matchAll(/https?:\/\/[^\s)<>]+/ig)) {
      const parsed = parseHttpLinkUrl(match[0])
      if (parsed && !previewUrls.includes(parsed)) previewUrls.push(parsed)
    }
  }
  return { diffPath, previewUrls }
}

/**
 * Timeline tool inputs are normally Workspace-relative, while a provider may report the same file
 * in the repository coordinate system used by Git. Keep the two cases explicit: only a path carrying
 * this repository's prefix crosses the Git converter; all other forms use the existing Workspace
 * confinement rules. An absolute path outside the Session Workspace and `../` are rejected rather
 * than being sent to `openFileDiff` under a guessed root.
 */
function timelinePathForWorkspace(
  path: string,
  workspacePath: string,
  repoRelativePrefix: string
): string | null {
  const candidate = path.replace(/^\.\//u, '')
  const prefix = repoRelativePrefix.replace(/[\\/]+$/u, '')
  if (prefix && (candidate === prefix || candidate.startsWith(`${prefix}/`))) {
    return workspaceRelativeGitPath(candidate, repoRelativePrefix)
  }
  return resolveWorkspaceRelativePath(path, workspacePath)
}

/** Mounted only after a user enters Review; the existing Git/target owner lives here. */
export function SessionResultReviewContent({ sessionId, origin, controls, onNavigate, showStatus = true }: {
  sessionId: string
  origin: OpenHttpLinkOrigin
  showStatus?: boolean
  controls?: ReactNode
  onNavigate?: () => void
}) {
  const session = useAppStore((state) => sessionPresentationById(state.sessions).get(sessionId))
  const source = session?.kind === 'agent' ? session.control : undefined
  const history = useSessionTimelineObservation(sessionId, source, session?.status.state === 'done')
  const items = useAppStore(state => {
    const timeline = state.timelines[sessionId]
    return source && timeline?.agentSessionId === source.agentSessionId ? timeline.items : NO_TIMELINE_ITEMS
  })
  // Preview can publish a new revision of the original timeline array.
  useAppStore(state => state.timelines[sessionId]?.revision)
  const setViewMode = useAppStore((state) => state.setViewMode)
  const openFileDiff = useAppStore((state) => state.openFileDiff)
  const openHttpLink = useAppStore((state) => state.openHttpLink)
  const reportError = useAppStore((state) => state.reportError)
  const selectSession = useAppStore((state) => state.selectSession)
  const topicFacts = useAppStore(state => scratchTopicsForConfig(state.config, state.scratchTopicSnapshots))
  const config = useAppStore((state) => state.config)
  const workspace = session ? workspaceForSession(config, session, topicFacts) : undefined
  const git = useGitStatus(workspace?.id ?? null)
  if (!session || session.kind !== 'agent' || session.status.state !== 'done') return null
  const { diffPath, previewUrls } = resultTargets(items)
  const repository = workspace && git.status?.kind === 'git-repository' && !git.error ? git.status : null
  const reviewableChanges = repository
    ? repository.changes.flatMap((change) => {
        const path = workspaceRelativeGitPath(change.path, repository.repoRelativePrefix)
        return path ? [{ change, path }] : []
      })
    : []
  const timelineDiffPath = workspace && repository && diffPath
    ? timelinePathForWorkspace(diffPath, workspace.path, repository.repoRelativePrefix)
    : null
  const uniqueTimelineDiffPath = timelineDiffPath && !reviewableChanges.some(({ path }) => path === timelineDiffPath)
    ? timelineDiffPath
    : null
  const reviewState = !workspace
    ? 'unknown-workspace'
    : git.error
      ? 'read-failed'
      : git.status?.kind === 'not-a-git-repository'
        ? 'not-a-git-repository'
        : repository
          ? reviewableChanges.length > 0 ? 'changes' : 'no-changes'
          : git.loading ? 'loading' : 'unknown'
  const targetCount = reviewableChanges.length + (uniqueTimelineDiffPath ? 1 : 0) + previewUrls.length
  const summary = targetCount > 0 ? `${targetCount} review target${targetCount === 1 ? '' : 's'} available` : 'Review the work, then continue this Session.'
  return <div className="session-result-review__details">
    <div className="session-result-review__heading">
      <div className="session-result-review__identity">{showStatus ? <ThemeStatusCompletedIcon size={15} aria-hidden="true" /> : null}<span><strong>{showStatus ? 'Turn ended' : 'Review targets'}</strong><small>{summary}</small></span></div>
      {controls}
    </div>
        <div className="session-result-review__details-actions">
          <Button type="button" onClick={() => { setViewMode(sessionId, 'activity'); onNavigate?.() }}><ThemeObjectActivityIcon size={12} /> Activity</Button>
          {workspace && repository ? reviewableChanges.map(({ change, path }) => (
            <Button key={change.path} type="button" onClick={() => void openFileDiff(path, workspace.id).then(onNavigate).catch(reportError)}><ThemeFileDiffIcon size={12} /> <span title={path}>{path}</span></Button>
          )) : null}
          {workspace && uniqueTimelineDiffPath ? <Button type="button" onClick={() => void openFileDiff(uniqueTimelineDiffPath, workspace.id).then(onNavigate).catch(reportError)}><ThemeFileDiffIcon size={12} /> Review changes</Button> : null}
          {previewUrls.map((previewUrl) => <Button key={previewUrl} type="button" onClick={() => void openHttpLink(origin, previewUrl, 'tab').then(onNavigate).catch(reportError)}><ThemeObjectBrowserIcon size={12} /> <span title={previewUrl}>Preview</span></Button>)}
          <Button type="button" onClick={() => { selectSession(session.id); onNavigate?.() }}><ThemeObjectConversationIcon size={12} /> Continue in Session</Button>
        </div>
        {history.status === 'loading' ? <span className="session-result-review__hint" role="status">Reading saved review targets…</span> : null}
        {history.status === 'unavailable' ? <div className="session-result-review__hint" role="status">
          <span>Saved review targets could not be read. {history.error}</span> <Button type="button" onClick={history.retry}>Retry history</Button>
        </div> : null}
        {reviewState === 'read-failed' ? <span className="session-result-review__hint">Could not read changes for this workspace: {git.error}</span> : null}
        {reviewState === 'not-a-git-repository' ? <span className="session-result-review__hint">This Session workspace is not a Git repository.</span> : null}
        {reviewState === 'no-changes' ? <span className="session-result-review__hint">No Git changes were found in this Session workspace.</span> : null}
        {reviewState === 'loading' ? <span className="session-result-review__hint">Checking changes for this Session workspace…</span> : null}
        {reviewState === 'unknown-workspace' ? <span className="session-result-review__hint">The Session workspace could not be located; it remains available.</span> : null}
        {reviewState === 'unknown' ? <span className="session-result-review__hint">The Session workspace could not be checked for changes; it remains available.</span> : null}
  </div>
}
