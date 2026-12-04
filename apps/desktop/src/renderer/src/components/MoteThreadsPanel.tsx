import { useCallback, useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { findGroup, groupIds, regionIds } from '@agentmux/layout'
import { Button } from '@agentmux/client-ui/components/Button'
import { useMoteDialogue } from '@agentmux/client-ui/use-mote-dialogue'
import type { MoteDialogueLink } from '@agentmux/core/mote-dialogue'
import { MoteWorkThreads, moteWorkEvents, type MoteWorkReader } from '@agentmux/client-ui/components/MoteConversationThreads'
import { MoteThreadDirectory, MoteThreadHeading, type MoteExternalKind, type MoteThreadCount, type MoteThreadCounts, type MoteThreadPage } from './MoteThreadNavigation'
import { useMoteDialogueView } from '../lib/mote-dialogue-view'
import type { MoteWorkfaceScope } from '../lib/mote-workface'
import { moteMembers } from '../lib/mote-team'
import { workbenchSelectionCatalog } from '../lib/desktop-focus-navigation'
import { workbenchNavigationTabs } from '../lib/workbench-navigation-catalog'
import { sameWorkbenchProjectionSelection, type WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { useAppStore } from '../store'
import { api } from '../lib/api'
import { DesktopMoteThreadGroups } from './DesktopMoteGroup'
import { MoteCooperation } from './MoteCooperation'
import { MoteExternalThreads } from './MotePrivateConversations'
import { FocusListLine } from './FocusListLine'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { copyMoteAddress } from '../lib/mote-address-copy'
import { sessionPresentationById } from '../lib/session-presentation'
import { workbenchTabDisplayName } from '../lib/workbench-tab-presentation'
import { nameMetadataForTab, recordForWorkbenchTab } from '../lib/workbench-session-subscriptions'
import { handsonOperation } from '../lib/mote-handson'
import { MoteHandsonThreads } from './MoteHandsonThreads'
import { MoteRotationThreads } from './MoteMainHistory'
import { isSessionSurface } from '../lib/workbench-surface-kinds'

type WorkSource = Extract<MoteDialogueLink, { kind: 'work' }>
type OriginalLocationChoice = { reference: WorkbenchProjectionSelection; title: string; detail: string }

function originalLocationChoices(references: WorkbenchProjectionSelection[]): OriginalLocationChoice[] {
  const state = useAppStore.getState()
  const sessions = sessionPresentationById(state.sessions)
  const choices = references.map(reference => {
    const tab = state.tabs[reference.tabId]
    const tabSessions = Object.values(tab?.regions ?? {}).flatMap(surface => {
      if (!isSessionSurface(surface)) return []
      const session = sessions.get(surface.sessionId)
      return session ? [session] : []
    })
    const title = tab ? workbenchTabDisplayName(tab, tabSessions, recordForWorkbenchTab(state.agentNames, tab),
      recordForWorkbenchTab(state.timelines, tab), nameMetadataForTab(state, tab)) : '原工作面名称待确认'
    const workspace = state.config?.workspaces.find(project => project.id === reference.displayWorkspaceId)
    return { reference, title, tab, workspace }
  })
  return choices.map(({ reference, title, tab, workspace }) => {
    const { displayWorkspaceId, groupId, tabId, regionId } = reference
    const layout = state.layouts[displayWorkspaceId]
    const sameTitle = choices.filter(other => other.title === title)
    const neighbors = sameTitle.filter(other => other.reference.displayWorkspaceId === displayWorkspaceId).map(other => other.reference)
    const detail = [workspace?.name ?? '项目未确认']
    if (workspace && sameTitle.some(other => other.workspace?.id !== displayWorkspaceId && other.workspace?.name === workspace.name)) {
      const host = state.config?.hosts.find(host => host.id === workspace.hostId)
      if (host?.label) detail.push(host.label)
      detail.push(workspace.path)
    }
    if (neighbors.some(other => other.groupId !== groupId)) {
      const number = layout ? groupIds(layout.root).indexOf(groupId) + 1 : 0
      detail.push(number ? `组 ${number}` : '组待确认')
    }
    if (neighbors.some(other => other.groupId === groupId && other.tabId !== tabId)) {
      const number = (layout ? findGroup(layout, groupId)?.tabOrder.indexOf(tabId) ?? -1 : -1) + 1
      detail.push(number ? `页签 ${number}` : '页签位置待确认')
    }
    if (neighbors.some(other => other.groupId === groupId && other.tabId === tabId && other.regionId !== regionId)) {
      const number = tab ? regionIds(tab.layout.root).indexOf(regionId) + 1 : 0
      detail.push(number ? `分区 ${number}` : '分区待确认')
    }
    return { reference, title, detail: detail.join(' · ') }
  })
}

export function MoteThreadsPanel({ scope, active, onSelect, onOpenDiscussion, onOpenOriginal, onOpenProject = onOpenOriginal, requestedEvent, view, externalKind, counts, onSelectCategory, onViewChange, onCount }: {
  scope: MoteWorkfaceScope; active: boolean; requestedEvent?: { eventId: string; token: string } | undefined; onSelect(reference: WorkbenchProjectionSelection): boolean
  onOpenDiscussion(): void
  onOpenOriginal(reference: WorkbenchProjectionSelection): boolean
  onOpenProject?(reference: WorkbenchProjectionSelection): boolean
  view: MoteThreadPage; onViewChange(view: MoteThreadPage): void
  counts: MoteThreadCounts; onSelectCategory(view: MoteThreadPage, kind?: MoteExternalKind): void
  externalKind: MoteExternalKind
  onCount?: ((view: keyof MoteThreadCounts, count: MoteThreadCount) => void) | undefined
}) {
  const dialogue = useMoteDialogueView()
  const workCount = dialogue?.page?.sourceStatus === 'read' ? moteWorkEvents(dialogue.page.links).length : null
  useEffect(() => { if (active) onCount?.('work', { value: workCount, more: Boolean(dialogue?.page?.next), unavailable: Boolean(dialogue?.issue) }) }, [active, workCount, dialogue?.page?.next, dialogue?.issue, onCount])
  const privateCount = useCallback((count: MoteThreadCount) => onCount?.('private', count), [onCount])
  const groupCount = useCallback((count: MoteThreadCount) => onCount?.('group', count), [onCount])
  const rotationCount = useCallback((count: MoteThreadCount) => onCount?.('rotation', count), [onCount])
  const handsonPage = view === 'handson'
  const rotationPage = view === 'rotation'
  const memberPage = view === 'promotion' || view === 'initiated' ? view : 'members'
  const workThreadsView = view === 'rotation' || view === 'promotion' || view === 'initiated' ? 'members' : handsonPage ? 'work' : view
  const [handsonVisited, setHandsonVisited] = useState(false)
  const [rotationVisited, setRotationVisited] = useState(false)
  useEffect(() => { if (active && handsonPage) setHandsonVisited(true) }, [active, handsonPage])
  useEffect(() => { if (active && rotationPage) setRotationVisited(true) }, [active, rotationPage])
  const handson = handsonOperation(requestedEvent?.eventId)
  const workEvent = handson === undefined ? requestedEvent : undefined
  const direct = useMoteDialogue(api.moteDialogue.read, dialogue?.target ?? undefined, active && view === 'work' && workEvent !== undefined,
    workEvent?.token, workEvent ? { kind: 'work', eventId: workEvent.eventId } : undefined)
  const work = workEvent ? direct : dialogue
  const requestedIssue = workEvent && direct.page && !direct.loading && !direct.page.links.some(link => link.kind === 'work' && link.eventId === workEvent.eventId)
    ? '原工作 thread 尚未在这个 Mote 的关联来源中确认。准确引用仍保留；可重读同一来源。' : null
  const facts = useAppStore(useShallow(state => ({ config: state.config, tabs: workbenchNavigationTabs(state.tabs), layouts: state.layouts,
    spaceZoneBindings: state.spaceZoneBindings, topicCategories: state.topicCategories, projectGroups: state.projectGroups,
    scratchTopicSnapshots: state.scratchTopicSnapshots })))
  const members = useMemo(() => dialogue?.target ? moteMembers(workbenchSelectionCatalog(useAppStore.getState()), dialogue.target.spaceId) : [], [facts, dialogue?.target?.spaceId])
  const [issue, setIssue] = useState(''), [locations, setLocations] = useState<{ source: WorkSource; choices: OriginalLocationChoice[] } | null>(null)
  const readWork = useCallback<MoteWorkReader>(async source => {
    const result = await api.sessions.dispatch({ hostId: source.origin.hostId, agentSessionId: source.main.agentSessionId }, source.origin.messageId)
    if (result.hostId !== source.origin.hostId) throw new Error('工作来源的 Host 未能核对。原引用仍保留。')
    return result
  }, [])
  function originalLocations(source: WorkSource): WorkbenchProjectionSelection[] {
    const state = useAppStore.getState(), catalog = workbenchSelectionCatalog(state), sessions = sessionPresentationById(state.sessions)
    const regions = new Set(catalog.regions.filter(region => {
      if (region.kind !== 'agent' || region.agentSessionId !== source.origin.recipientSessionId) return false
      const surface = state.tabs[region.tabId]?.regions[region.regionId]
      const session = surface?.kind === 'agent' ? sessions.get(surface.sessionId) : undefined
      const bound = session?.kind === 'agent' && session.control.hostId === source.origin.hostId &&
        session.control.agentSessionId === source.origin.recipientSessionId
      if (session && !bound) return false
      return region.execution ? region.execution.hostId === source.origin.hostId : bound
    })
      .map(region => JSON.stringify([region.tabId, region.regionId])))
    const references = new Map<string, WorkbenchProjectionSelection>()
    for (const location of catalog.locations) if (regions.has(JSON.stringify([location.tabId, location.regionId]))) {
      const reference = { displayWorkspaceId: location.displayWorkspaceId, groupId: location.groupId, tabId: location.tabId, regionId: location.regionId }
      references.set(JSON.stringify(reference), reference)
    }
    return [...references.values()]
  }
  function openOriginal(source: WorkSource, selected?: WorkbenchProjectionSelection) {
    const references = originalLocations(source)
    const reference = selected ? references.find(value => sameWorkbenchProjectionSelection(value, selected)) : references.length === 1 ? references[0] : undefined
    if (reference) {
      if (onOpenOriginal(reference)) { setIssue(''); setLocations(null) }
      else setIssue('原工作位置尚未确认。原对话和工作来源仍保留；请重读同一位置。')
    } else if (!selected && references.length) { setIssue(''); setLocations({ source, choices: originalLocationChoices(references) }) }
    else setIssue('这个原执行成员的位置暂未确认。原工作仍可读；请重读原空间位置。')
  }
  if (!dialogue) return null
  return <div className="mote-threads-panel" data-thread-view={view} hidden={!active}>
    <MoteThreadDirectory view={view} externalKind={externalKind} counts={counts} onSelect={onSelectCategory} active={active}>
    {dialogue.target && (handsonVisited || active && handsonPage) ? <div className="mote-threads-panel__handson" hidden={!handsonPage}>
      <MoteHandsonThreads key={JSON.stringify(dialogue.target)}
        scope={scope} target={dialogue.target} active={active && handsonPage} onOpenProject={onOpenProject} onLeaveRequested={() => onViewChange('handson')}
        requested={requestedEvent && handson !== undefined ? { ...requestedEvent, operationId: handson } : undefined} />
    </div> : handsonPage && !dialogue.target ? <><MoteThreadHeading /><p role="status" className="mote-conversation__issue">项目会话来源暂未确认。已创建的 Agent 仍可从原项目打开。</p></> : null}
    {view === 'work' ? <MoteThreadHeading /> : null}
    <MoteWorkThreads page={work?.page ?? null} issue={work?.issue ?? requestedIssue} loading={work?.loading ?? false} visible={active && view === 'work'} readWork={readWork} requestedEvent={workEvent} view={workThreadsView} onViewChange={onViewChange} showViews={false} scrollsWork
      listPresentation={{
        event: ({ title, detail, time, expanded }) => <FocusListLine identity={<SemanticIcon name="object.link" size={16} />}
          mark={<SemanticIcon name={expanded ? 'navigation.down' : 'navigation.forward'} size={13} />} title={title}
          supporting={<span className="focus-task-list__summary">{detail}</span>} trailing={time} />,
        source: name => <FocusListLine identity={<SemanticIcon name="object.agent" size={16} />} title={name}
          trailing={<SemanticIcon name="navigation.forward" size={13} />} />
      }}
      renderEventActions={event => <>
        {locations?.source.eventId === event.id ? <div className="mote-threads-panel__locations" role="group" aria-label="选择原工作位置">
          <strong className="mote-threads-panel__location-heading">继续原工作</strong>
          <div className="mote-threads-panel__location-options">
            {locations.choices.map(({ reference, title, detail }) => <Button key={JSON.stringify(reference)}
              className="mote-threads-panel__location" onClick={() => openOriginal(locations.source, reference)}>
              <strong>{title}</strong><small>{detail}</small>
            </Button>)}
          </div>
          <Button onClick={() => setLocations(null)}>取消</Button>
        </div> : null}
        {dialogue.target ? <button type="button" className="mote-conversation__link" aria-label="复制 thread 链接" onClick={() => {
          void copyMoteAddress({ spaceId: dialogue.target!.spaceId, eventId: event.id }, useAppStore.getState().reportError)
        }}>复制 thread 链接</button> : null}
      </>}
      memberName={source => members.find(member => member.hostId === source.origin.hostId && member.agentSessionId === source.origin.recipientSessionId)?.regions.find(region => region.title)?.title ?? source.origin.recipientSessionId}
      onRefresh={() => work?.refresh()} onOlder={() => void work?.older()}
      privateChats={() => <MoteExternalThreads key={JSON.stringify(dialogue.target)} scope={scope}
        active={active && view === 'private'} observe={active && view === 'private'} kind={externalKind} onCount={privateCount} />}
      groupThreads={() => <DesktopMoteThreadGroups moteId={dialogue.target?.spaceId} active={active && view === 'group'} observe={active && view === 'group'} onCount={groupCount} />}
      members={{ count: null, content: () => <>
        <div className="mote-member-thread-page" hidden={rotationPage}>
          <MoteCooperation scope={scope} active={active && workThreadsView === 'members' && !rotationPage} memberPage={memberPage}
            presentation="threads" onSelect={onSelect} onOpenMain={onOpenDiscussion} />
        </div>
        {rotationVisited || active && rotationPage ? <div className="mote-member-thread-page" hidden={!rotationPage}>
          <MoteRotationThreads name={scope.topic.title} active={active && rotationPage} onCount={rotationCount} />
        </div> : null}
      </> }} onOpenWork={source => openOriginal(source)} />
    {view === 'work' && issue ? <p role="status" className="mote-conversation__issue">{issue}</p> : null}
    </MoteThreadDirectory>
  </div>
}
