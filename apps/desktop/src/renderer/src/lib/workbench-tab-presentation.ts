import type { AgentTimelineSnapshot } from '@agentmux/core'
import { builtInAgentProviderLabel } from '@agentmux/core/provider-id'
import type { AgentSessionNameMetadata, SessionSnapshot } from '../../../shared/contracts'
import { assertUnreachableSurface } from './workbench-surface-kinds'
import { sourceRegionProjectionReference, tabDisplayTitle, titleWorkbenchSurface, type AgentNameFacts, type WorkbenchTab } from './workbench-tabs'
import { firstPromptFromTimeline } from '@agentmux/client-ui/display-name'

function tabSurfaceFallback(tab: WorkbenchTab, sessions: readonly SessionSnapshot[], metadata: Readonly<Record<string, AgentSessionNameMetadata>>, noteName?: string): string {
  const surface = titleWorkbenchSurface(tab)
  switch (surface.kind) {
    case 'git':
      return surface.history || !surface.selection ? 'Git history' : `Commit ${surface.selection.commitOid.slice(0, 8)}`
    case 'git-diff':
      return `${surface.comparison.file.path.split('/').at(-1) ?? surface.comparison.file.path} · Diff`
    case 'file':
      return noteName ?? surface.path.split('/').at(-1) ?? surface.path
    case 'launcher':
      return 'New Tab'
    case 'browser':
      return surface.title && surface.title !== 'about:blank'
        ? surface.title
        : surface.url === 'about:blank' ? 'New Tab' : surface.url
    case 'agent': {
      const sourceId = sourceRegionProjectionReference(surface)?.agentSessionId
      return sessions.find((session) => session.id === surface.sessionId)?.label ?? metadata[surface.sessionId]?.label ??
        (sourceId ? `Agent · ${sourceId}` : 'Agent · name unconfirmed')
    }
    case 'terminal':
      return sessions.find((session) => session.id === surface.sessionId)?.label ?? 'Terminal'
    default:
      return assertUnreachableSurface(surface)
  }
}

/** Feed the existing naming owner the same Store facts on every Tab identity surface. */
export function workbenchAgentFactsFor(
  sessions: readonly SessionSnapshot[],
  agentNames: Readonly<Record<string, string>>,
  timelines: Readonly<Record<string, AgentTimelineSnapshot>>,
  metadata: Readonly<Record<string, AgentSessionNameMetadata>> = {}
): (sessionId: string) => AgentNameFacts | null {
  const byId = new Map(sessions.map((session) => [session.id, session]))
  return (sessionId) => {
    const session = byId.get(sessionId)
    const active = session?.kind === 'agent' ? session : undefined
    const observed = metadata[sessionId]
    const nameMetadata = !active || observed?.hostId === active.control.hostId && observed.agentSessionId === active.control.agentSessionId ? observed : undefined
    const name = active ?? nameMetadata
    const timeline = timelines[sessionId]
    const canonicalId = active?.control.agentSessionId ?? nameMetadata?.agentSessionId ?? sessionId
    const firstPrompt = timeline?.agentSessionId === canonicalId ? firstPromptFromTimeline(timeline) : null
    return name || agentNames[sessionId] || firstPrompt ? {
      userName: agentNames[sessionId],
      firstPrompt,
      promptTitle: nameMetadata?.promptTitle,
      fallbackLabel: name?.label ?? 'Agent · name unconfirmed',
      providerLabel: name ? builtInAgentProviderLabel(name.providerId) : 'Agent'
    } : null
  }
}

export function workbenchTabDisplayTitle(
  tab: WorkbenchTab,
  sessions: readonly SessionSnapshot[],
  agentNames: Readonly<Record<string, string>>,
  timelines: Readonly<Record<string, AgentTimelineSnapshot>>,
  metadata: Readonly<Record<string, AgentSessionNameMetadata>> = {},
  noteName?: string
) {
  return tabDisplayTitle({
    tab,
    fallback: tabSurfaceFallback(tab, sessions, metadata, noteName),
    agentFactsFor: workbenchAgentFactsFor(sessions, agentNames, timelines, metadata)
  })
}

export function workbenchTabDisplayName(...args: Parameters<typeof workbenchTabDisplayTitle>): string {
  return workbenchTabDisplayTitle(...args).name
}
