import { requestDesktopFocusWorkfaceReveal } from '../lib/desktop-presentation'
import { useMemo, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useWorkbenchObjectLayout } from '../hooks/useWorkbenchObjectLayout'
import type { MoteWorkfaceScope } from '../lib/mote-workface'
import type { WorkbenchTab } from '../lib/workbench-tabs'
import { workbenchTabDisplayName } from '../lib/workbench-tab-presentation'
import { useWorkbenchTabRecord, useWorkbenchTabSessions } from '../lib/workbench-session-subscriptions'
import { useAppStore } from '../store'
import { useSpaceContentPresentation } from '../lib/space-content-presentation'
import { showMoteConversation } from '../lib/mote-conversation-mode'
import { useMoteDialogueView } from '../lib/mote-dialogue-view'
import { sessionPresentationById } from '../lib/session-presentation'
import { sameWorkbenchProjectionSelection } from '../lib/workbench-projection'
import { useMoteSpace } from './MoteSpaceFrame'

const Forward = semanticIconComponent('navigation.forward')
const Discussion = semanticIconComponent('object.conversation')
const NO_TABS: Readonly<Record<string, WorkbenchTab>> = {}

/** A bounded directory of original Tabs, using their existing Group visit order. */
export function MoteDiscussions({ scope, active, limit }: { scope: MoteWorkfaceScope; active: boolean; limit?: number }) {
  const display = useAppStore(state => active ? state.activeWorkspaceId : null)
  const object = useWorkbenchObjectLayout(display ?? scope.workspace.id, undefined, active)
  const tabs = useAppStore(state => active ? state.tabs : NO_TABS)
  const presentation = useSpaceContentPresentation(), space = useMoteSpace()
  const dialogue = useMoteDialogueView()
  const [issue, setIssue] = useState('')
  const layout = object.choice?.topicId === scope.topic.id ? object.layout : null
  const groups = layout?.groups
  const rows = useMemo(() => {
    const ordered = [...groups ?? []].sort((a, b) => Number(b.id === layout?.activeGroupId) - Number(a.id === layout?.activeGroupId))
    return ordered.flatMap(group => {
      const recent = [...group.recentTabIds].reverse().filter(id => group.tabOrder.includes(id))
      const ids = [...recent, ...group.tabOrder.filter(id => !recent.includes(id))]
      return ids.flatMap(id => {
        const tab = tabs[id]
        return tab ? [{ tab, groupId: group.id, groupIndex: groups!.indexOf(group), visited: recent.includes(id) }] : []
      })
    })
  }, [groups, layout?.activeGroupId, tabs])
  const visible = limit ? rows.slice(0, limit) : rows
  const heading = limit && visible.some(row => row.visited) ? 'Recent discussions' : 'Open discussions'
  const open = (tab: WorkbenchTab, groupId: string) => {
    const state = useAppStore.getState(), choice = state.workbenchSpaceSelection
    const original = state.tabs[tab.id]
    if (!original || !display || choice?.topicId !== scope.topic.id) { setIssue('This original discussion location is not confirmed. Its reference and work are kept.'); return }
    const reference = { displayWorkspaceId: display, groupId, tabId: tab.id, regionId: original.layout.activeRegionId }
    const selected = state.selectMainRegion(reference, choice)
    if (selected) {
      const choice = useAppStore.getState().workbenchSpaceSelection
      if (choice) requestDesktopFocusWorkfaceReveal(choice)
      setIssue('')
      if (space) {
        const main = dialogue?.page?.main
        const region = original.regions[reference.regionId]
        const session = region?.kind === 'agent' ? sessionPresentationById(state.sessions).get(region.sessionId) : undefined
        if (main?.status === 'ready' && !dialogue?.unavailable && main.identity?.hostId === scope.workspace.hostId &&
            main.identity.moteId === scope.topic.id && main.current && sameWorkbenchProjectionSelection(main.current, reference) &&
            session?.control.kind === 'agent' && session.control.hostId === main.current.hostId && session.control.agentSessionId === main.current.sessionId) {
          space.select('discussion')
        } else if (showMoteConversation(scope, { reference })) {
          space.select('threads', reference)
        } else space.showOriginalWorkface()
      } else presentation?.collapse()
    }
    else setIssue('This original discussion location is not confirmed. Its reference and work are kept.')
  }
  return <section className="mote-discussions" data-mote-discussions={limit ? 'recent' : 'all'} aria-label={heading}>
    <div className="mote-details__section-actions"><h3>{heading}</h3>
      {limit && space ? <button type="button" className="mote-discussions__all" aria-label="Open main conversation" onClick={() => space.select('discussion')}>Main conversation<Forward size={13} aria-hidden /></button> : null}
    </div>
    {issue || object.issues.length ? <p role="status" className="mote-details__issue">{issue || object.issues.join(' ')}</p> : null}
    {visible.map(({ tab, groupId, groupIndex, visited }) => {
      const detail = [groups && groups.length > 1 && `Pane ${groupIndex + 1}`,
        tab.regions[tab.layout.activeRegionId]?.kind === 'launcher' && 'Not started', visited && 'Recently visited'].filter(Boolean).join(' · ')
      return <MoteDiscussionRow key={groupId + ':' + tab.id} tab={tab} detail={detail} onOpen={() => open(tab, groupId)} />
    })}
    {layout && !rows.length ? <p className="mote-details__hint">No discussions yet.</p> : null}
    {!layout && !object.issues.length ? <p className="mote-details__hint">The original discussion directory is not confirmed yet.</p> : null}
  </section>
}

function MoteDiscussionRow({ tab, detail, onOpen }: { tab: WorkbenchTab; detail: string; onOpen(): void }) {
  const sessions = useWorkbenchTabSessions(tab), names = useWorkbenchTabRecord('agentNames', tab), timelines = useWorkbenchTabRecord('timelines', tab)
  const title = workbenchTabDisplayName(tab, sessions, names, timelines)
  return <button type="button" className="mote-discussions__row" data-mote-discussion={tab.id}
    title={title} aria-label={`Open discussion: ${title}`} onClick={onOpen}>
    <Discussion size={15} aria-hidden /><span><strong>{title}</strong>{detail ? <small>{detail}</small> : null}</span><Forward size={13} aria-hidden />
  </button>
}
