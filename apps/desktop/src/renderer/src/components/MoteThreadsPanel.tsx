import { useCallback, useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { findGroup, groupIds, regionIds } from '@agentmux/layout'
import { Button } from '@agentmux/client-ui/components/Button'
import { useMoteDialogue } from '@agentmux/client-ui/use-mote-dialogue'
import type { MoteDialogueLink } from '@agentmux/core/mote-dialogue'
import { MoteWorkThreads, moteWorkEvents, type MoteWorkReader, type MoteThreadView } from '@agentmux/client-ui/components/MoteConversationThreads'
import type { MoteExternalKind, MoteThreadCount, MoteThreadPage } from './MoteThreadNavigation'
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

/** Threads reads original work sources even when the Main native conversation is unavailable. */
const threadPageIntro = {
  work: { icon: 'object.link', title: '委派记录', description: '查阅主 Agent 交出去的工作、回报和原会话。' },
  group: { icon: 'object.club', title: 'Club 群聊', description: '查看这个 Mote 在各个 Club 的对话，回到对应的群聊。' },
  private: { icon: 'object.settings-channels', title: '外部交互', description: '查看来自连接器的群聊与私聊，回到对应的会话。' },
  members: { icon: 'object.agent', title: '空间成员', description: '查看在这个 Mote 内工作的 Agent，打开各自的原会话。' },
} as const

export function MoteThreadsPanel({ scope, active, observe = active, onSelect, onOpenDiscussion, onOpenOriginal, onOpenProject = onOpenOriginal, requestedEvent, view, externalKind, onViewChange, onCount }: {
  scope: MoteWorkfaceScope; active: boolean; requestedEvent?: { eventId: string; token: string } | undefined; onSelect(reference: WorkbenchProjectionSelection): boolean
  onOpenDiscussion(): void
  onOpenOriginal(reference: WorkbenchProjectionSelection): boolean
  onOpenProject?(reference: WorkbenchProjectionSelection): boolean
  observe?: boolean; view?: MoteThreadPage | undefined; onViewChange?: ((view: MoteThreadPage) => void) | undefined
  externalKind: MoteExternalKind
  onCount?: ((view: MoteThreadView, count: MoteThreadCount) => void) | undefined
}) {
  const dialogue = useMoteDialogueView()
  const workCount = dialogue?.page?.sourceStatus === 'read' ? moteWorkEvents(dialogue.page.links).length : null
  useEffect(() => { if (observe) onCount?.('work', { value: workCount, more: Boolean(dialogue?.page?.next), unavailable: Boolean(dialogue?.issue) }) }, [observe, workCount, dialogue?.page?.next, dialogue?.issue, onCount])
  const privateCount = useCallback((count: MoteThreadCount) => onCount?.('private', count), [onCount])
  const groupCount = useCallback((count: MoteThreadCount) => onCount?.('group', count), [onCount])
  const handsonPage = view === 'handson'
  const handson = handsonOperation(requestedEvent?.eventId)
  const workEvent = handson === undefined ? requestedEvent : undefined
  const direct = useMoteDialogue(api.moteDialogue.read, dialogue?.target ?? undefined, active && !handsonPage && workEvent !== undefined,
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
  const intro = view && view !== 'handson' && !workEvent ? threadPageIntro[view] : null
  return <div className="mote-threads-panel" data-handson-page={handsonPage || undefined} hidden={!active}>
    {active && intro ? <header className="mote-thread-intro">
      <span className="mote-thread-intro__icon"><SemanticIcon name={intro.icon} size={21} aria-hidden="true" /></span>
      <div><h3>{intro.title}</h3><p>{intro.description}</p></div>
      {view === 'private' ? <Button type="button" onClick={onOpenDiscussion}>返回主对话</Button> : null}
    </header> : null}
    {active && handsonPage && dialogue.target ? <MoteHandsonThreads key={JSON.stringify(dialogue.target)}
      scope={scope} target={dialogue.target} active={active} onOpenProject={onOpenProject} onLeaveRequested={() => onViewChange?.('handson')}
      requested={requestedEvent && handson !== undefined ? { ...requestedEvent, operationId: handson } : undefined} /> : null}
    {active && handsonPage && !dialogue.target ? <p role="status" className="mote-conversation__issue">暂时无法确认这个 Mote 的项目会话来源。已创建的项目 Agent 和原会话仍可从项目工作面打开。</p> : null}
    <MoteWorkThreads page={work?.page ?? null} issue={work?.issue ?? requestedIssue} loading={work?.loading ?? false} visible={active && !handsonPage} readWork={readWork} requestedEvent={workEvent} view={handsonPage ? 'work' : view} onViewChange={onViewChange} showViews={view === undefined}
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
      privateChats={visible => <MoteExternalThreads key={JSON.stringify(dialogue.target)} scope={scope}
        active={visible} observe={observe} kind={externalKind} onCount={privateCount} />}
      groupThreads={visible => <DesktopMoteThreadGroups moteId={dialogue.target?.spaceId} active={visible} observe={observe} onCount={groupCount} />}
      members={{ count: null, content: visible => <MoteCooperation scope={scope} active={visible} presentation="threads" onSelect={onSelect} /> }} onOpenWork={source => openOriginal(source)} />
    {!handsonPage && issue ? <p role="status" className="mote-conversation__issue">{issue}</p> : null}

  </div>
}
