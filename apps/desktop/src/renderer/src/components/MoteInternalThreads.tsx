import { useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Button } from '@agentmux/client-ui/components/Button'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { sameTakeoverOrganization, type AgentTakeoverOrganization } from '@agentmux/core/agent-takeover'
import type { AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import { useAppStore } from '../store'
import { agentContextForSession, retainedFocusContext } from '../lib/focus-context'
import { focusAgentCreations, focusCreationTree, type FocusAgentCreations, type FocusCreationTree } from '../lib/focus-agent-creations'
import { focusContextIdentityKey } from '../lib/focus-context-identity'
import type { MoteMember, moteMemberSnapshot } from '../lib/mote-team'
import { originalSessionNameMetadata } from '../lib/session-name-metadata'
import { useObservedAppStore } from '../lib/use-observed-app-store'
import type { AgentTimelineSnapshot } from '../../../shared/contracts'
import type { WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { FocusListLine } from './FocusListLine'
import { FocusTaskListContent, focusTaskListDescription } from './FocusTaskListContent'
import { MoteConversationBrowser, type MoteConversationChoice, type MoteConversationGroup } from './MoteConversationBrowser'
import { MoteSessionConversation } from './MoteSessionConversation'
import { MoteThreadHeading, type MoteMemberThreadPage } from './MoteThreadNavigation'

const Team = semanticIconComponent('object.team')
const Search = semanticIconComponent('action.search')
const noCollapsedRows: ReadonlySet<string> = new Set()
const promoted = { id: 'promoted', name: '晋升接手' }
const other = { id: 'other', name: '其他会话' }
const memberPages: readonly MoteMemberThreadPage[] = ['members', 'promotion', 'initiated']

type MemberSession = ReturnType<typeof moteMemberSnapshot>
type MemberReading = { name: string | undefined; timeline: AgentTimelineSnapshot | undefined; revision: number | undefined; promptTitle: string | undefined }
type MemberRow = {
  member: MoteMember; observed: MemberSession; context: ReturnType<typeof agentContextForSession> | null
  treeContext: ReturnType<typeof retainedFocusContext>; key: string; group: typeof promoted | typeof other
  name: string; hostId: string | undefined; project: string | undefined; role: string | undefined; provenance: string | undefined
}

export function MoteInternalThreads({ members, scopeMembers, main, page, sessions, target, sourceHostId, sourceGraph, topicId, spaceId, active, isPrimary, hasCurrentRequest, onOpen, onOpenMain }: {
  members: readonly MoteMember[]
  scopeMembers: readonly MoteMember[]
  main: { hostId: string; sessionId: string } | undefined
  page: MoteMemberThreadPage
  sessions: Readonly<Record<string, MemberSession>>
  target: AgentTakeoverOrganization | null
  sourceHostId: string
  sourceGraph: AgentMuxSpatialGraph | null
  topicId: string
  spaceId: string | null
  active: boolean
  isPrimary(member: MoteMember): boolean
  hasCurrentRequest(member: MoteMember): boolean
  onOpen(location: WorkbenchProjectionSelection): void
  onOpenMain?: (() => void) | undefined
}) {
  const [visited, setVisited] = useState<ReadonlySet<MoteMemberThreadPage>>(() => new Set())
  useEffect(() => {
    if (active) setVisited(previous => previous.has(page) ? previous : new Set(previous).add(page))
  }, [active, page])
  const observedMembers = useMemo(() => members.flatMap(member => {
    const session = sessions[member.key]
    return session ? [[member.key, session] as const] : []
  }), [members, sessions])
  const consumer = useMemo(() => ({ sessionIds: active ? [...new Set(observedMembers.map(([, session]) => session.id))] : [], navigation: false }), [active, observedMembers])
  const retainedFacts = useRef<Record<string, MemberReading>>({})
  const facts = useObservedAppStore('workbenchTab', active, consumer, useShallow(state => {
    if (!active) return retainedFacts.current
    const next = Object.fromEntries(observedMembers.map(([key, session]) => {
      const name = state.agentNames[session.id], timeline = state.timelines[session.id]
      const promptTitle = originalSessionNameMetadata(state.sessionNameMetadata, session.control)?.promptTitle
      const held = retainedFacts.current[key]
      return [key, held && held.name === name && held.timeline === timeline && held.revision === timeline?.revision && held.promptTitle === promptTitle
        ? held : { name, timeline, revision: timeline?.revision, promptTitle }]
    }))
    retainedFacts.current = next
    return next
  }))
  const owners = useMemo(() => [...scopeMembers.flatMap(member => {
    const original = sessions[member.key]?.control
    const hostId = member.hostId ?? original?.hostId
    return hostId ? [{ hostId, sessionId: original?.agentSessionId ?? member.agentSessionId }] : []
  }), ...(main ? [main] : [])], [scopeMembers, sessions, main])
  const hostIds = useMemo(() => [...new Set(owners.map(owner => owner.hostId))], [owners])
  const transports = useAppStore(useShallow(state => active ? Object.fromEntries(hostIds.map(hostId => [hostId, state.hostTransports?.[hostId]?.runtimeId])) : {}))
  const configuredHosts = useAppStore(state => active ? state.config?.hosts : undefined)
  const rows = useMemo<MemberRow[]>(() => members.map(member => {
    let observed = sessions[member.key]
    if (observed?.pendingInteraction && !hasCurrentRequest(member)) {
      const { pendingInteraction: _stale, ...confirmed } = observed
      observed = confirmed
    }
    const reading = facts[member.key]
    const context = observed ? agentContextForSession(observed, reading?.timeline, reading?.name, undefined, topicId, reading?.promptTitle) : null
    const tabTitle = member.regions.find(region => region.title)?.title
    const name = context && context.nameSource !== 'fallback' ? context.name : tabTitle || context?.name || member.agentSessionId
    const hostId = member.hostId ?? observed?.control.hostId
    const creation = observed?.creation, takeover = creation?.takeover, destination = takeover?.destination.organization
    const promotedHere = target && creation?.persistence !== 'unconfirmed' && takeover?.nature === 'promotion' && destination &&
      takeover.destination.owner.runtimeId === target.reference.runtimeId && sameTakeoverOrganization(destination, target)
    const origin = promotedHere ? takeover?.source.organization : null
    const project = origin?.kind === 'project' ? origin.title : undefined
    const role = isPrimary(member) ? '最后确认的主 Agent' : undefined
    const unconfirmedPromotion = takeover?.nature === 'promotion' && (!destination ||
      (!target || creation?.persistence === 'unconfirmed') && destination.kind === 'mote' &&
      destination.organizationId === topicId && destination.reference.spaceId === spaceId)
    const provenance = project ? `原项目 ${project}` : unconfirmedPromotion ? '晋升来源待确认' : undefined
    const group = promotedHere ? promoted : other
    // The tree uses the member key for placement. Focus joins original execution only through control.
    const treeContext = { ...(context ?? retainedFocusContext({ hostId: '', agentSessionId: member.key, state: 'active' })),
      id: member.key, name }
    const key = focusContextIdentityKey(treeContext.hostId, treeContext.id)
    return { member, observed, context, treeContext, key, group, name, hostId, project, role, provenance }
  }), [members, sessions, hasCurrentRequest, facts, topicId, spaceId, target, isPrimary])
  const retainedCreations = useRef<{ tree: FocusAgentCreations; initiated: ReadonlySet<string> } | null>(null)
  const creations = useMemo(() => {
    if (!active) return retainedCreations.current
    const routes = new Map<string, string>(), scopedHosts = new Set(hostIds)
    for (const host of configuredHosts ?? []) {
      if (host.kind === 'ssh' && host.runtimeId && scopedHosts.has(host.id)) routes.set(host.id, host.runtimeId)
    }
    const runtimeByHost = new Map(hostIds.flatMap(hostId => {
      const observed = transports[hostId], configured = routes.get(hostId)
      const runtime = configured && observed && configured !== observed ? undefined : observed ?? configured
      return runtime ? [[hostId, runtime] as const] : []
    }))
    if (target) runtimeByHost.set(sourceHostId, target.reference.runtimeId)
    const tree = focusAgentCreations(rows.flatMap(({ observed }) => observed ? [{ ...observed.control, state: 'active', history: observed }] : []),
      rows.map(row => row.treeContext), [], runtimeByHost, sourceGraph)
    const memberRoutes = new Set(owners.map(owner => focusContextIdentityKey(owner.hostId, owner.sessionId)))
    const memberRuntimes = new Set(owners.flatMap(owner => {
      const runtime = runtimeByHost.get(owner.hostId)
      return runtime ? [focusContextIdentityKey(runtime, owner.sessionId)] : []
    }))
    const initiated = new Set(rows.flatMap(({ observed, key }) => {
      const creation = observed?.creation, creator = creation?.createdBy
      if (!observed || !creator || creation?.persistence === 'unconfirmed' || creation?.takeover || tree.parents.get(key)?.kind === 'takeover') return []
      const source = creator.owner.kind === 'local' ? memberRoutes.has(focusContextIdentityKey(observed.control.hostId, creator.agentSessionId))
        : memberRuntimes.has(focusContextIdentityKey(creator.owner.runtimeId, creator.agentSessionId))
      return source ? [key] : []
    }))
    const next = { tree, initiated }
    retainedCreations.current = next
    return next
  }, [active, rows, owners, hostIds, transports, configuredHosts, target, sourceHostId, sourceGraph])

  return <>{memberPages.map(category => active && category === page || visited.has(category)
    ? <div key={category} className="mote-member-thread-page" hidden={category !== page} data-member-thread-page={category}>
      <MoteMemberThreadsPage page={category} rows={rows} creations={creations} spaceId={spaceId} active={active && category === page}
        onOpen={onOpen} onOpenMain={onOpenMain} />
    </div> : null)}</>
}

function MoteMemberThreadsPage({ page, rows, creations, spaceId, active, onOpen, onOpenMain }: {
  page: MoteMemberThreadPage; rows: readonly MemberRow[]; creations: { tree: FocusAgentCreations; initiated: ReadonlySet<string> } | null
  spaceId: string | null; active: boolean; onOpen(location: WorkbenchProjectionSelection): void; onOpenMain?: (() => void) | undefined
}) {
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(noCollapsedRows)
  const search = query.trim().toLocaleLowerCase()
  const listed = useMemo(() => rows.filter(row => {
    if (page === 'promotion') return row.group === promoted
    if (page === 'initiated') return creations?.initiated.has(row.key)
    return true
  }), [rows, page, creations])
  const matches = useMemo(() => listed.filter(row => !search || row.name.toLocaleLowerCase().includes(search) || row.project?.toLocaleLowerCase().includes(search)), [listed, search])
  const sections = useMemo(() => new Map(listed.map(row => [row.key, row.group])), [listed])
  const retainedTree = useRef<FocusCreationTree | null>(null)
  const tree = useMemo(() => {
    if (!active || !creations) return retainedTree.current
    const next = focusCreationTree({ attention: [], working: [], results: [], idle: matches.map(row => row.treeContext) }, creations.tree,
      new Set(matches.map(row => row.key)), search ? noCollapsedRows : collapsed, sections)
    retainedTree.current = next
    return next
  }, [active, collapsed, creations, matches, search, sections])

  function toggle(key: string) {
    setCollapsed(previous => {
      const next = new Set(previous)
      if (!next.delete(key)) next.add(key)
      return next
    })
  }

  const choices = listed.map(({ member, observed, context, name, hostId, role, provenance, key }) => {
    const branch = tree?.rows.get(key)
    const listDepth = branch && (branch.depth || branch.childCount) ? branch.depth : undefined
    const description = [context?.stateLabel ?? '状态未确认', context && focusTaskListDescription(context),
      context?.lastActivityAt == null ? '活跃时间未确认' : null, provenance, role].filter(Boolean).join(' · ')
    return { id: member.key, title: name, description,
      row: <span data-mote-member={member.agentSessionId} data-member-host={hostId ?? ''}>
        {context ? <FocusTaskListContent context={context} title={name} listDepth={listDepth} visible={active} /> : <FocusListLine title={name} identity={<Team size={18} />}
          supporting={<span className="focus-task-list__summary">状态未确认</span>} />}
        {provenance || role ? <span className="focus-task-list__detail mote-internal-threads__provenance">{[provenance, role].filter(Boolean).join(' · ')}</span> : null}
      </span>,
      actions: member.locations.length === 1 ? <Button type="button" onClick={() => onOpen(member.locations[0]!)}>在工作区打开</Button>
        : <details className="mote-conversation-browser__locations"><summary>原工作位置</summary>{member.locations.map((location, index) => <Button type="button" key={JSON.stringify(location)} onClick={() => onOpen(location)}>位置 {index + 1}</Button>)}{!member.locations.length ? <span>原位置未确认</span> : null}</details>,
      conversation: (visible: boolean) => hostId ? <MoteSessionConversation hostId={hostId} agentSessionId={observed?.control.agentSessionId ?? member.agentSessionId} identity={'mote-member:' + member.key} active={visible} />
        : <p className="mote-cooperation__issue" role="status">原会话的执行 Host 尚未确认。原引用与工作位置保留，可在原工作区继续。</p>,
      branch
    } satisfies MoteConversationChoice & { branch: typeof branch }
  })
  const hasProjects = rows.some(row => row.project)
  const hasPromoted = rows.some(row => row.group === promoted)
  const choicesById = new Map(choices.map(choice => [choice.id, choice]))
  const directory: MoteConversationGroup[] = [promoted, other].flatMap(section => {
    const count = matches.filter(row => row.group === section).length
    if (!count) return []
    const entries = (tree?.groups.idle ?? []).flatMap(context => {
      const key = focusContextIdentityKey(context.hostId, context.id)
      const choice = choicesById.get(context.id)
      return choice && sections.get(key) === section ? [{ choice, branch: choice.branch, onToggle: search ? undefined : () => toggle(key) }] : []
    })
    return [{ id: section.id, title: page === 'members' && hasPromoted ? section.name : undefined, count, rows: entries }]
  })
  const empty = !spaceId ? '成员来源尚未确认。' : page === 'promotion' ? '没有已确认的晋升接手。'
    : page === 'initiated' ? '没有已确认由本 Mote 成员发起的会话。' : '这个 Mote 还没有其他 Agent。'
  return <MoteConversationBrowser choices={choices} directory={directory} active={active} listFirst query={search}
    heading={<MoteThreadHeading>
      {page === 'members' && (rows.length || query) ? <label className="mote-cooperation__search"><Search size={14} /><input aria-label="查找空间成员"
        aria-description={hasProjects ? '可按会话名或原项目查找' : undefined}
        placeholder={hasProjects ? '会话名或原项目…' : '查找空间成员…'} value={query} onChange={event => setQuery(event.target.value)} /></label> : null}
      {page === 'members' && onOpenMain ? <Button type="button" onClick={onOpenMain}>打开主对话</Button> : null}
    </MoteThreadHeading>}
    empty={<p className="mote-cooperation__empty">{empty}</p>} />
}
