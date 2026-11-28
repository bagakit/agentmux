import { Button } from '@agentmux/client-ui/components/Button'
import { useMoteDialogueView } from '../lib/mote-dialogue-view'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { MoteNavigationPopover } from './MoteNavigationPopover'
import { useEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { AGENTMUX_CONTROL_SCHEMA_VERSION } from '@agentmux/core/control'
import { mintObjectId } from '@agentmux/core/object-id'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { currentCoreSpatialGraph, fileNavigationSelection, useAppStore } from '../store'
import { workbenchSelectionCatalog } from '../lib/desktop-focus-navigation'
import { workbenchNavigationTabs } from '../lib/workbench-navigation-catalog'
import { agentSessionPresentationIndex, sessionStatusLabel } from '../lib/session-presentation'
import { useObservedAppStore } from '../lib/use-observed-app-store'
import { moteMembers, moteMemberSnapshot, type MoteMember } from '../lib/mote-team'
import type { MoteWorkfaceScope } from '../lib/mote-workface'
import { sameWorkbenchProjectionSelection, type WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { moteCurrentGoals, goalsForMote, moteGoalContext, moteGoalReferenceIssue, moteGoalSourceLocator, moteGoalSourceFacts, retainMoteGoalContext } from '../lib/mote-goals'
import { demandAgentReferenceKey } from '@agentmux/demand/relations'
import { ResolvedAgentAvatar } from './AgentAvatar'
import { MoteQuickModeDialog } from './MoteQuickMode'
import { MoteFirstCooperation } from './MoteFirstCooperation'
import { useWorkbenchNameTooltip } from './WorkbenchNameTooltip'
import { openMoteMaterial } from '../lib/mote-materials-actions'
import { resolveMoteDefaultConversation, moteDefaultCatalog, useMoteDefaultConversation } from '../lib/mote-quick-preferences'
import { MoteConversationBrowser } from './MoteConversationBrowser'
import { MoteThreadHeading } from './MoteThreadNavigation'
import { FocusListLine } from './FocusListLine'
import { FocusTaskListContent } from './FocusTaskListContent'
import { agentContextForSession } from '../lib/focus-context'
import { originalSessionNameMetadata } from '../lib/session-name-metadata'
import { MoteSessionConversation } from './MoteSessionConversation'
import '../styles/mote-cooperation.css'
import { agentActivityRemainingMs } from '@agentmux/core/agent-status'
import { observeAgentSession } from '../lib/agent-observation'
import type { MoteThreadCount, MoteWorkingMember } from './MoteThreadNavigation'

const Team = semanticIconComponent('object.team')
const Forward = semanticIconComponent('navigation.forward')
const Down = semanticIconComponent('navigation.down')
const Close = semanticIconComponent('action.close')
const Settings = semanticIconComponent('object.settings')
const Workspace = semanticIconComponent('navigation.space')
const Conversations = semanticIconComponent('object.conversations')
const Leader = semanticIconComponent('object.mote-main')
const Search = semanticIconComponent('action.search')
const NeedsInput = semanticIconComponent('status.needs-input')

function MoteMemberRow({ name, requestLabel, children, ...props }: ComponentProps<'div'> & { name: string; requestLabel: string | null }) {
  const tooltip = useWorkbenchNameTooltip(name, requestLabel, false, { pointerPassThrough: true, className: 'mote-conversation-row-tooltip' })
  return <div {...props} {...tooltip.props}>{children}{tooltip.content}</div>
}

/** One compact reading surface over original members. All actions navigate existing owners. */
export function MoteCooperation({ scope, active, reference, onSelect, presentation, conversation, onMembers, onOpenMain }: {
  scope: MoteWorkfaceScope; active: boolean; reference?: WorkbenchProjectionSelection | null | undefined
  onSelect(reference: WorkbenchProjectionSelection): boolean; presentation: 'navigation' | 'attention' | 'threads'
  conversation?: {
    current: 'main' | WorkbenchProjectionSelection | null
    workspace?: { original: boolean; open(): void } | undefined
    onMain(): void
    onPrepared(reference: WorkbenchProjectionSelection): boolean
  } | undefined
  onMembers?: ((count: MoteThreadCount, working: MoteWorkingMember[]) => void) | undefined
  onOpenMain?(): void
}) {
  const facts = useAppStore(useShallow(state => ({ config: state.config, tabs: workbenchNavigationTabs(state.tabs), layouts: state.layouts,
    spaceZoneBindings: state.spaceZoneBindings, topicCategories: state.topicCategories, projectGroups: state.projectGroups,
    scratchTopicSnapshots: state.scratchTopicSnapshots })))
  const sourceGraph = useAppStore(() => active && scope.workspace.hostId === 'local' ? currentCoreSpatialGraph() : null)
  const sourceLocator = useMemo(() => moteGoalSourceLocator(useAppStore.getState(), scope, sourceGraph), [scope, sourceGraph, facts.config, facts.spaceZoneBindings])
  const sourceFacts = useAppStore(useShallow(state => active ? moteGoalSourceFacts(state, scope, sourceLocator) : null))
  const retainedGoals = useRef<ReturnType<typeof moteGoalContext> | null>(null)
  const goalContext = useMemo(() => {
    if (!active) return retainedGoals.current
    const observed = moteGoalContext(useAppStore.getState(), scope, reference, sourceGraph, sourceLocator)
    const current = retainedGoals.current ? retainMoteGoalContext(retainedGoals.current, observed) : observed
    retainedGoals.current = current
    return current
  }, [active, facts, sourceGraph, sourceLocator, sourceFacts, scope, reference])
  const qualifiedMembers = useMemo(() => new Set(goalContext?.agentReferences.map(demandAgentReferenceKey)), [goalContext])
  const graph = useMemo(() => workbenchSelectionCatalog(useAppStore.getState()), [facts])
  const spaces = graph.spaces.filter(space => space.kind === 'mote' && space.hostId === scope.workspace.hostId && space.topicId === scope.topic.id)
  const spaceId = spaces.length === 1 ? spaces[0]!.spaceId : null
  const currentMembers = useMemo(() => spaceId ? moteMembers(graph, spaceId) : [], [graph, spaceId])
  const retained = useRef({ identity: '', members: currentMembers })
  const identity = JSON.stringify([scope.workspace.hostId, scope.workspace.id, scope.rootPath, scope.topic.id])
  if (retained.current.identity !== identity || spaceId) retained.current = { identity, members: currentMembers }
  const members = retained.current.members
  const ids = useMemo(() => [...new Set(members.flatMap(member => member.regions.flatMap(item => {
    const region = facts.tabs[item.tabId]?.regions[item.regionId]
    return region?.kind === 'agent' ? [region.sessionId] : []
  })))], [members, facts.tabs])
  const consumer = useMemo(() => ({ sessionIds: ids, navigation: false }), [ids])
  const sessions = useObservedAppStore('workbenchTab', active, consumer, useShallow(state => {
    return Object.fromEntries(members.map(member => [member.key, moteMemberSnapshot(member, facts.tabs, state.sessions)]))
  }))
  const threadSessionIds = useMemo(() => Object.values(sessions).flatMap(session => session ? [session.id] : []), [sessions])
  const threadConsumer = useMemo(() => ({ sessionIds: presentation === 'threads' && active ? threadSessionIds : [], navigation: false, sessionActivityTime: true }),
    [active, presentation, threadSessionIds])
  const threadFacts = useObservedAppStore('workbenchTab', active, threadConsumer, useShallow(state => presentation === 'threads' && active ? {
    names: state.agentNames, timelines: state.timelines, metadata: state.sessionNameMetadata
  } : null))
  const defaults = useMoteDefaultConversation(scope.topic, scope.workspace.id, active)
  const saved = scope.topic.quickMode?.status === 'saved' ? scope.topic.quickMode.defaults.conversation : undefined
  const dialogue = useMoteDialogueView()
  const observedMain = dialogue?.page?.main
  const hasMainSnapshot = observedMain?.identity?.hostId === scope.workspace.hostId && observedMain.identity.moteId === scope.topic.id
  const primary = hasMainSnapshot ? observedMain.current ?? undefined : defaults.conversation ?? saved
  const roleConfirmed = Boolean(hasMainSnapshot && observedMain.status === 'ready' && !dialogue?.unavailable)
  const mainRoleConfirmed = roleConfirmed && Boolean(primary)
  const primaryResolution = hasMainSnapshot ? resolveMoteDefaultConversation(useAppStore.getState(), { ...scope.topic,
    quickMode: { status: 'saved', version: observedMain.documentRevision ?? '', defaults: primary ? { conversation: primary } : {} } }, scope.workspace.id, primary ? moteDefaultCatalog(useAppStore.getState(), scope.topic, primary) : graph) : defaults
  const primaryIssue = primaryResolution.issue
  const currentLocation = typeof conversation?.current === 'object' ? conversation.current : null
  const current = currentLocation ? members.find(member => member.locations.some(location => sameWorkbenchProjectionSelection(location, currentLocation))) : undefined
  const mainCurrent = conversation?.current === 'main'
  const workspace = conversation?.workspace
  const isPrimary = (member: MoteMember) => {
    const observed = sessions[member.key]
    return Boolean(primary && (observed ? observed.control.hostId === primary.hostId && observed.control.agentSessionId === primary.sessionId
      : member.hostId === primary.hostId && member.agentSessionId === primary.sessionId))
  }
  const requestFor = (member: MoteMember) => {
    const source = sessions[member.key]
    const request = source?.pendingInteraction
    return request && request.agentSessionId === source!.control.agentSessionId &&
      (!request.evidence?.run || request.evidence.run.runId === source!.control.run.runId) ? request : null
  }
  const requestLabel = (request: NonNullable<ReturnType<typeof requestFor>>) => request.kind === 'permission'
    ? request.title ? `待你授权 · ${request.title}` : '待你授权'
    : '待你回答'
  const attention = members.filter(member => requestFor(member))
  const demands = useAppStore(state => state.demands)
  const workIssue = goalContext && (goalContext.issue ?? moteGoalReferenceIssue(goalContext, demands))
  const index = agentSessionPresentationIndex(useAppStore.getState().sessions)
  const identities = members.map(member => ({ hostId: sessions[member.key]?.control.hostId ?? member.hostId,
    agentSessionId: sessions[member.key]?.control.agentSessionId ?? member.agentSessionId,
    associated: (index.get(member.agentSessionId)?.length ?? 0) === 1 && Boolean(sessions[member.key]) }))
  // Status updates affect the member row, never the cost of scanning unrelated Goals.
  const goalMembers = useMemo(() => identities, [JSON.stringify(identities)])
  const work = useMemo(() => {
    const contentZone = spaceId ? graph.zones.find(zone => graph.bindings.some(binding => binding.spaceId === spaceId && binding.zoneId === zone.zoneId) &&
      zone.kind === 'home' && zone.hostId === scope.workspace.hostId && zone.workspaceId === scope.workspace.id) : undefined
    const unambiguousIds = goalMembers.filter(member => member.associated).map(member => member.agentSessionId)
    const content = contentZone ? {
      hostId: scope.workspace.hostId, workspaceId: scope.workspace.id, zoneId: contentZone.zoneId
    } : null
    const contentOwned = (goal: (typeof demands)[string]) => Boolean(content && goal.contentRefs?.some(ref =>
      ref.hostId === content.hostId && ref.workspaceId === content.workspaceId && ref.zoneId === content.zoneId))
    const memberRow = (row: NonNullable<(typeof demands)[string]['responsibility']>['executions'][number]) => {
      const execution = row.execution
      return 'target' in execution ? qualifiedMembers.has(demandAgentReferenceKey(execution.target)) : goalMembers.some(member =>
        execution.hostId === member.hostId && execution.agentSessionId === member.agentSessionId)
    }
    const current = moteCurrentGoals(goalsForMote(demands, unambiguousIds, content, goalContext?.agentReferences).filter(goal =>
      contentOwned(goal) || !goal.responsibility?.executions.length || goal.responsibility.executions.some(memberRow)))
    return { current, human: current.filter(goal => goal.responsibility?.executions.some(row =>
      row.nextOwner.kind === 'human' && (contentOwned(goal) || memberRow(row)))) }
  }, [demands, goalMembers, graph, spaceId, scope.workspace.hostId, scope.workspace.id, goalContext, qualifiedMembers])
  const humanGoals = work.human
  const needed = attention.length + humanGoals.length
  const [expanded, setExpanded] = useState(false), [editing, setEditing] = useState(false)
  const [issue, setIssue] = useState(''), [query, setQuery] = useState('')
  const trigger = useRef<HTMLButtonElement | null>(null)
  const handoffFocus = useRef(false)
  const navigation = useRef<AbortController | null>(null)
  useEffect(() => {
    setIssue(''); setEditing(false); setExpanded(false); setQuery('')
    return () => navigation.current?.abort()
  }, [identity])
  useEffect(() => { if (!active) setExpanded(false) }, [active])
  function changeExpanded(open: boolean) {
    if (open) {
      handoffFocus.current = false
      setQuery('')
    }
    setExpanded(open)
  }
  function leave(action: () => void) {
    handoffFocus.current = true
    setExpanded(false)
    action()
  }
  const title = (member: MoteMember) => member.regions.find(region => region.title)?.title || sessions[member.key]?.label || member.agentSessionId
  function open(location: WorkbenchProjectionSelection) {
    const expected = members.find(member => member.locations.some(item => sameWorkbenchProjectionSelection(item, location)))
    const now = workbenchSelectionCatalog(useAppStore.getState())
    const actual = spaceId ? moteMembers(now, spaceId).find(member => member.key === expected?.key) : undefined
    const before = expected && sessions[expected.key], after = actual && moteMemberSnapshot(actual, useAppStore.getState().tabs, useAppStore.getState().sessions)
    if (!actual?.locations.some(item => sameWorkbenchProjectionSelection(item, location)) || before && after &&
      (before.control.hostId !== after.control.hostId || before.control.agentSessionId !== after.control.agentSessionId)) {
      setIssue('原成员位置尚未确认，你的对话和草稿都保留；请重新打开它的原位置。')
      return
    }
    if (currentLocation && sameWorkbenchProjectionSelection(currentLocation, location)) {
      setIssue('')
      setExpanded(false)
    } else if (onSelect(location)) {
      handoffFocus.current = true
      setIssue('')
      setExpanded(false)
    } else setIssue('原位置尚未确认，当前对话和草稿都保留；请重新选择它的原位置。')
  }
  async function openGoal(goalId: string) {
    // This existing action opens the Goal owner. It does not continue, approve or answer it.
    navigation.current?.abort()
    const state = useAppStore.getState(), origin = fileNavigationSelection(state), controller = new AbortController()
    navigation.current = controller
    const cancel = () => controller.abort()
    const unsubscribe = useAppStore.subscribe(next => {
      if (fileNavigationSelection(next) !== origin && !(next.mainSurface === 'board' && next.selectedDemandId === goalId)) cancel()
    })
    const events = ['pointerdown', 'keydown', 'input'] as const
    for (const event of events) document.addEventListener(event, cancel, true)
    try {
      const result = await state.executeControl({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: mintObjectId(), operation: 'focus',
        target: { kind: 'goal', goalId }, inputPolicy: 'preserve' }, controller.signal)
      if (!controller.signal.aborted && result.operation === 'focus' && result.navigation.state === 'rejected') setIssue(result.issues.map(item => item.message).join(' '))
    } catch (error) { if (!controller.signal.aborted) setIssue(error instanceof Error ? error.message : String(error)) }
    finally { unsubscribe(); for (const event of events) document.removeEventListener(event, cancel, true); if (navigation.current === controller) navigation.current = null }
  }
  // Keep rows in their original directory order while the person chooses. A
  // background status change should not move a different target under the pointer.
  const ordered = members.filter(member => !roleConfirmed || !isPrimary(member) || current?.key === member.key)
  const [activityNow, setActivityNow] = useState(Date.now)
  const activities = members.flatMap(member => {
    const session = sessions[member.key]
    return session?.kind === 'agent' && (member.hostId === null || session.control.hostId === member.hostId) && session.control.agentSessionId === member.agentSessionId
      ? [{ member, hostId: session.control.hostId, observation: observeAgentSession(session, Math.max(activityNow, Date.now())) }] : []
  })
  const working = [...new Map(activities.filter(item => item.observation.semantic === 'active').map(({ member, hostId }) => [JSON.stringify([hostId, member.agentSessionId]), { hostId, agentSessionId: member.agentSessionId, title: title(member) }])).values()]
  // Reuse this directory's exact subscription. One expiry timer, no polling or unrelated Agent scan.
  const expires = Math.min(...activities.map(item => agentActivityRemainingMs(item.observation, Date.now())).filter(ms => ms > 0))
  useEffect(() => {
    if (!active || !onMembers || !Number.isFinite(expires)) return
    const timer = setTimeout(() => setActivityNow(Date.now()), expires + 1)
    return () => clearTimeout(timer)
  }, [active, onMembers, expires])
  const counted = members.filter(member => !roleConfirmed || !isPrimary(member))
  const known = counted.flatMap(member => { const host = member.hostId ?? sessions[member.key]?.control.hostId; return host ? [JSON.stringify([host, member.agentSessionId])] : [] })
  const memberProjection = JSON.stringify({ count: { value: spaceId ? new Set(known).size : null, ...(!spaceId ? { unavailable: true } : {}), ...(known.length !== counted.length || !roleConfirmed ? { more: true } : {}) }, working })
  useEffect(() => { if (active) { const result = JSON.parse(memberProjection); onMembers?.(result.count, result.working) } }, [active, memberProjection, onMembers])
  const search = query.trim().toLocaleLowerCase()
  const attentionOnly = presentation === 'attention'
  const shown = attentionOnly ? attention : ordered.filter(member => !search || title(member).toLocaleLowerCase().includes(search))
  const popupTitle = attentionOnly ? '待你处理' : '切换对话'
  const searchBox = <label className="mote-cooperation__search"><Search size={14} /><input aria-label={presentation === 'threads' ? '查找空间成员' : '查找对话'}
    aria-description={presentation === 'threads' ? undefined : '仅查找这个 Mote 的成员对话'}
    placeholder={presentation === 'threads' ? '查找空间成员…' : '查找成员对话…'} value={query} onChange={event => setQuery(event.target.value)} /></label>
  const currentTitle = mainCurrent ? '主对话' : current ? title(current) : '对话'
  const mainMember = members.find(isPrimary), mainRequest = mainMember && requestFor(mainMember)
  const confirmedMain = roleConfirmed && !primaryIssue ? primaryResolution.conversation : undefined
  const mainTitle = confirmedMain ? facts.tabs[confirmedMain.tabId]?.name : null
  const visibleMainTitle = mainCurrent && mainTitle && mainTitle !== currentTitle ? mainTitle : null
  const headerDescription = [attentionOnly ? null : currentTitle, visibleMainTitle, needed ? `${needed} 项待你处理` : null]
    .filter(Boolean).join(' · ')
  const mainDetail = mainRequest ? requestLabel(mainRequest)
    : !roleConfirmed ? '主对话来源待核对' : !primary ? '发送第一条消息后开始' : mainTitle
  const triggerTooltip = useWorkbenchNameTooltip(visibleMainTitle ?? currentTitle, null, !active || expanded || !visibleMainTitle && !current,
    { pointerPassThrough: true, placement: 'bottom-end' })
  const mainTooltip = useWorkbenchNameTooltip(mainTitle ?? mainDetail ?? '', mainTitle && mainDetail !== mainTitle ? mainDetail : null,
    !expanded || !active || !(mainTitle || mainDetail), { pointerPassThrough: true, className: 'mote-conversation-row-tooltip' })
  function main() {
    if (mainCurrent) setExpanded(false)
    else if (conversation) leave(conversation.onMain)
  }
  const membersPanel = presentation !== 'threads' ? <div className="mote-cooperation__team-body" data-mote-team data-searching={Boolean(search) || undefined}>
      {!attentionOnly && ordered.length ? <h3 className="mote-cooperation__group-label">成员对话</h3> : null}
      {shown.map(member => {
        const observed = sessions[member.key], request = requestFor(member), name = title(member)
        const detail = request ? requestLabel(request)
          : observed ? sessionStatusLabel(observed) : '状态未确认'
        const selected = current?.key === member.key
        const role = isPrimary(member) ? roleConfirmed ? '主 Agent' : '最后确认的主 Agent' : null
        const info = <>
          {observed ? <ResolvedAgentAvatar label={observed.label} providerId={observed.providerId} state={observed.status.state} size={22} /> : <Team size={20} />}
          <div><strong>{name}</strong><span>{role ? <>{role}<span aria-hidden="true"> · </span></> : null}{detail}</span></div>
        </>
        return <MoteMemberRow name={name} requestLabel={request ? detail : null} className="mote-cooperation__member" key={member.key} data-mote-member={member.agentSessionId} data-selected={selected || undefined}
          data-member-host={member.hostId ?? ''} data-attention={request ? 'true' : undefined}>
          {member.locations.length === 1 ? <button type="button" className="mote-cooperation__member-info mote-cooperation__open"
            aria-label={`打开 ${name}`} aria-description={detail} aria-current={selected ? 'page' : undefined} onClick={() => open(member.locations[0]!)}>
            {info}<span className="mote-cooperation__selected">{selected ? '当前' : <Forward size={14} />}</span>
          </button> : <div className="mote-cooperation__member-info">{info}</div>}
          {member.locations.length !== 1 ? <div className="mote-cooperation__locations">
            {member.locations.map((location, index) => <button type="button" key={JSON.stringify(location)} aria-label={`打开 ${name}${member.locations.length > 1 ? ` · 位置 ${index + 1}` : ''}`}
              aria-current={currentLocation && sameWorkbenchProjectionSelection(currentLocation, location) ? 'page' : undefined} onClick={() => open(location)}>
              位置 {index + 1}{currentLocation && sameWorkbenchProjectionSelection(currentLocation, location) ? <small>当前</small> : <Forward size={13} />}</button>)}
            {!member.locations.length ? <span>原位置未确认</span> : null}
          </div> : null}
        </MoteMemberRow>
      })}
      {attentionOnly && !needed ? <p className="mote-cooperation__empty">当前没有待处理项。</p> : null}
      {search && !shown.length ? <p className="mote-cooperation__empty" role="status">没有匹配的对话。<button type="button" onClick={() => setQuery('')}>清除查找</button></p> : null}
    </div> : null
  const editDialog = editing ? <MoteQuickModeDialog scope={scope} reference={reference} onOpenPath={path => openMoteMaterial(scope, path, { reference })}
      onClose={() => setEditing(false)} returnFocus={() => trigger.current} /> : null
  if (presentation === 'threads') {
    const choices = ordered.map(member => {
      const observed = sessions[member.key], request = requestFor(member)
      let confirmed = observed
      if (observed?.pendingInteraction && !request) {
        const { pendingInteraction: _stale, ...session } = observed
        confirmed = session
      }
      const context = confirmed && threadFacts ? agentContextForSession(
        confirmed, threadFacts.timelines[confirmed.id], threadFacts.names[confirmed.id], undefined, scope.topic.id,
        originalSessionNameMetadata(threadFacts.metadata, confirmed.control)?.promptTitle
      ) : null
      const discussionTitle = context?.nameSource === 'fallback' ? member.regions.find(region => region.title)?.title : null
      const name = discussionTitle || context?.name || title(member)
      const hostId = member.hostId ?? observed?.control.hostId
      const takeover = observed?.creation?.takeover
      const promotedHere = takeover?.nature === 'promotion' && takeover.destination.organization?.reference.spaceId === spaceId
      const origin = promotedHere ? takeover.source.organization : null
      const provenance = promotedHere
        ? origin?.kind === 'project' ? `晋升接手 · 原项目 ${origin.title}` : '晋升接手'
        : null
      const relationship = [isPrimary(member) ? '最后确认的主 Agent' : null, provenance].filter(Boolean).join(' · ')
      return { id: member.key, title: name,
        row: <span data-mote-member={member.agentSessionId} data-member-host={hostId ?? ''}>
          {context ? <FocusTaskListContent context={context} title={discussionTitle} visible={active} /> : <FocusListLine title={name} identity={<Team size={18} />}
            supporting={<span className="focus-task-list__summary">状态未确认</span>} />}
          {relationship ? <span className="focus-task-list__detail">{relationship}</span> : null}
        </span>,
        actions: member.locations.length === 1 ? <Button type="button" onClick={() => open(member.locations[0]!)}>在工作区打开</Button>
          : <details className="mote-conversation-browser__locations"><summary>原工作位置</summary>{member.locations.map((location, index) => <Button type="button" key={JSON.stringify(location)} onClick={() => open(location)}>位置 {index + 1}</Button>)}{!member.locations.length ? <span>原位置未确认</span> : null}</details>,
        conversation: (visible: boolean) => hostId ? <MoteSessionConversation hostId={hostId} agentSessionId={observed?.control.agentSessionId ?? member.agentSessionId} identity={'mote-member:' + member.key} active={visible} />
          : <p className="mote-cooperation__issue" role="status">原会话的执行 Host 尚未确认。原引用与工作位置保留，可在原工作区继续。</p> }
    })
    return <section className="mote-cooperation mote-cooperation--threads" aria-label="其他 Agent 对话">
      {issue ? <p role="status">{issue}</p> : null}
      {scope.issue || !spaceId ? <p className="mote-cooperation__issue" role="status">原团队绑定尚未确认，显示最后确认的成员及其原对话。</p> : null}
      <MoteConversationBrowser key={identity} choices={choices} active={active} listFirst
        heading={<MoteThreadHeading title="内部会话">{ordered.length > 1 || query ? searchBox : null}{onOpenMain ? <Button type="button" onClick={onOpenMain}>打开主对话</Button> : null}</MoteThreadHeading>} query={search}
        empty={<p className="mote-cooperation__empty">{members.length ? '没有匹配的对话。' : spaceId ? '这个 Mote 还没有其他 Agent。' : '成员来源尚未确认。'}</p>} />
    </section>
  }
  if (attentionOnly && !needed && !expanded) return null
  return <Dialog.Root modal={false} open={expanded && active} onOpenChange={changeExpanded}>
    <section className="mote-cooperation mote-cooperation--navigation" data-mote-cooperation={scope.topic.id}
      data-mote-conversation-switcher={!attentionOnly || undefined} data-mote-attention-entry={attentionOnly || undefined} aria-label={attentionOnly ? popupTitle : 'Mote 对话'}>
      <Dialog.Trigger asChild><button {...triggerTooltip.props} type="button" ref={trigger} className="mote-cooperation__team" aria-label={popupTitle}
        aria-description={headerDescription || undefined}
        data-needs-you={needed > 0 ? 'true' : undefined}>
        {attentionOnly ? <NeedsInput size={14} /> : mainCurrent && mainRoleConfirmed ? <Leader size={14} /> : <Conversations size={14} />}
        <span className={mainCurrent ? 'mote-cooperation__main-label' : undefined}>{attentionOnly ? popupTitle : currentTitle}</span>
        {visibleMainTitle ? <span className="mote-cooperation__main-short-title">{visibleMainTitle}</span> : null}
        {needed ? <small aria-label={`${needed} 项待你处理`}>{attentionOnly ? null : '待处理 '}{needed}</small> : null}
        {!attentionOnly ? <Down size={12} className="mote-cooperation__chevron" /> : null}
      </button></Dialog.Trigger>
      {triggerTooltip.content}
      <MoteNavigationPopover anchor={trigger} open={expanded && active} handoffFocus={handoffFocus} className="mote-cooperation__popover"
        data-mote-switcher-dialog={!attentionOnly || undefined}>
        <header className="mote-navigation-popover__heading"><Dialog.Title>{popupTitle}</Dialog.Title>
          <Dialog.Close type="button" className="icon-button" aria-label={attentionOnly ? '关闭待处理列表' : '关闭对话切换'}><Close size={14} /></Dialog.Close></header>
        <div className="mote-navigation-popover__body">
          {issue || primaryIssue ? <p className="mote-cooperation__issue" role="status">{issue || primaryIssue}</p> : null}
          {!attentionOnly && conversation ? <>
            <button {...mainTooltip.props} type="button" className="mote-cooperation__main" data-mote-main-entry aria-label="主对话"
              aria-description={mainDetail ?? undefined} aria-current={mainCurrent ? 'page' : undefined} onClick={main}>
              {mainRoleConfirmed ? <Leader size={18} /> : <Conversations size={18} />}
              <span><strong>主对话</strong>{mainDetail && mainDetail !== '主对话' ? <small>{mainDetail}</small> : null}</span>
              {mainCurrent ? <small>当前</small> : <Forward size={14} />}
            </button>
            {mainTooltip.content}
          </> : null}
          {scope.issue || !spaceId || workIssue ? <p className="mote-cooperation__issue" role="status">{workIssue ?? (spaceId ? '显示最后确认的成员及其原对话。' : '成员来源尚未确认。')}</p> : null}
          {!attentionOnly && ordered.length ? searchBox : null}
          {membersPanel}
          {humanGoals.length ? <div className="mote-cooperation__goals">
            {!attentionOnly ? <h3 className="mote-cooperation__group-label">待你审阅</h3> : null}
            {humanGoals.map(goal => <button key={goal.id} type="button" className="mote-cooperation__goal" onClick={() => openGoal(goal.id)}>
              {attentionOnly ? <span>待你审阅</span> : null}<strong>{goal.title}</strong><Forward size={14} /></button>)}
          </div> : null}
          {!attentionOnly ? <footer className="mote-cooperation__popover-actions" data-mote-conversation-actions>
            {conversation ? <MoteFirstCooperation scope={scope} reference={reference} disclosure language="zh"
              onPrepared={prepared => {
                if (conversation.onPrepared(prepared)) {
                  handoffFocus.current = true
                  setExpanded(false)
                }
              }} /> : null}
            {workspace ? <button type="button" className="mote-cooperation__return" onClick={() => leave(workspace.open)}>
              <Workspace size={14} /><span>{workspace.original ? '返回对话' : '原工作区'}</span><Forward size={13} /></button> : null}
            <button type="button" className="mote-cooperation__return" aria-haspopup="dialog" onClick={() => leave(() => setEditing(true))}>
              <Settings size={14} /><span>Mote 设置</span>
            </button>
          </footer> : null}
        </div>
      </MoteNavigationPopover>
      {editDialog}
    </section>
  </Dialog.Root>
}
