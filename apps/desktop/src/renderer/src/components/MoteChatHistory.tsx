import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { ConnectionActor } from '@agentmux/core/connections'
import { moteChatGroupLaneKey, type MoteChatGeneration, type MoteChatPerson, type MoteChatTarget } from '@agentmux/core/mote-chat'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { Button } from '@agentmux/client-ui/components/Button'
import type { ConnectionHostingTarget } from '../../../shared/contracts'
import { api } from '../lib/api'
import { useAppStore } from '../store'
import { MoteConversationBrowser } from './MoteConversationBrowser'
import { FocusListLine } from './FocusListLine'
import { MoteSessionConversation } from './MoteSessionConversation'
import { MoteGroupReplySettings } from './MoteGroupReplySettings'
import { MoteThreadHeading, type MoteThreadCount } from './MoteThreadNavigation'
import { SettingsNavigation } from './SettingsNavigation'

const LoadingIcon = semanticIconComponent('status.loading')
const PersonIcon = semanticIconComponent('object.user')
const GroupIcon = semanticIconComponent('object.team')
const historyKey = (generation: MoteChatGeneration) => generation.conversationKind === 'group'
  ? moteChatGroupLaneKey(generation.target.spaceId, generation) : generation.generationId

/** Original generations. Selection reads the exact source without creating or resuming it. */
export function MoteChatHistory({ target, actor, people = [], hostingTarget, active, observe = active, onCount, conversationKind, configureGroup, refreshSource, refreshingSource = false, listFirst = false }: {
  target: MoteChatTarget; actor?: ConnectionActor; people?: readonly MoteChatPerson[]; hostingTarget: ConnectionHostingTarget; active: boolean
  refreshSource?: (() => Promise<boolean>) | undefined; refreshingSource?: boolean
  listFirst?: boolean; observe?: boolean; onCount?: ((count: MoteThreadCount) => void) | undefined; conversationKind?: 'group' | undefined; configureGroup?: boolean
}) {
  const group = conversationKind === 'group', subject = group ? '群聊' : '私聊'
  const settings = useContext(SettingsNavigation)
  const [generations, setGenerations] = useState<MoteChatGeneration[]>([]), [next, setNext] = useState<string | null>(null)
  const [reading, setReading] = useState(false), [issue, setIssue] = useState('')
  const lifetime = useRef(0)
  const previousVisibility = useRef({ active, observe })
  const [confirmed, setConfirmed] = useState(false)
  const read = useCallback(async (cursor?: string) => {
    const epoch = ++lifetime.current
    setReading(true); setIssue('')
    try {
      const page = await api.moteChat.call('space.mote.chat.history', { target, ...(conversationKind ? { conversationKind } : {}), ...(actor ? { actor } : {}), ...(cursor ? { cursor } : {}), limit: 3 }, hostingTarget)
      if (lifetime.current !== epoch) return
      setGenerations(current => {
        const unique = new Map<string, MoteChatGeneration>()
        for (const row of cursor ? [...current, ...page.generations] : [...page.generations, ...current])
          if (!unique.has(historyKey(row))) unique.set(historyKey(row), row)
        return [...unique.values()]
      })
      setNext(page.next); setConfirmed(true)
    } catch (error) { if (lifetime.current === epoch) setIssue(presentError(error)) }
    finally { if (lifetime.current === epoch) setReading(false) }
  }, [target, actor, hostingTarget, conversationKind])
  useEffect(() => { if (observe) void read(); return () => { lifetime.current++ } }, [observe, read])
  useEffect(() => {
    if (active && !previousVisibility.current.active && observe && previousVisibility.current.observe && confirmed) void read()
    previousVisibility.current = { active, observe }
  }, [active, observe, confirmed, read])
  useEffect(() => { onCount?.({ value: confirmed ? generations.length : null, more: Boolean(next), unavailable: Boolean(issue) }) }, [confirmed, generations.length, next, issue, onCount])
  const privateWorkface = !group && Boolean(refreshSource)
  const refresh = <Button type="button" disabled={reading || refreshingSource} onClick={async () => {
    if (!refreshSource || await refreshSource()) await read()
  }}>{group ? '刷新群聊' : privateWorkface ? '刷新私聊' : 'Refresh conversations'}</Button>
  const choices = generations.map(generation => {
    const originalId = group ? generation.externalConversationId : generation.actor.userId
    const confirmedName = group ? generation.conversationName
      : people.find(person => JSON.stringify(person.actor) === JSON.stringify(generation.actor))?.name
    const name = confirmedName ?? (listFirst ? group ? '未命名群聊' : '未命名私聊' : originalId)
    const at = new Date(generation.lastActivityAt)
    const time = at.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    return { id: historyKey(generation), title: name + ' · ' + time,
      row: <span data-mote-chat-generation={generation.generationId}><FocusListLine identity={group ? <GroupIcon size={18} /> : <PersonIcon size={18} />} title={name}
        supporting={<span className="focus-task-list__summary" title={listFirst && !confirmedName ? originalId : undefined}>{settings?.channelPresentation(generation.application)?.title ?? generation.application.domain}{listFirst && !confirmedName ? ` · …${originalId.slice(-6)}` : group ? ' · 群聊' : ''}{generation.phase === 'preparing' ? ' · 正在准备' : ''}</span>}
        trailing={<time dateTime={at.toISOString()}>{time}</time>} /></span>,
      actions: <>{listFirst ? refresh : null}{group ? null : <OpenConversationAgent generation={generation} />}</>,
      conversation: (visible: boolean) => group
        ? <ExternalGroupConversation key={JSON.stringify([target, hostingTarget, historyKey(generation)])} head={generation} target={target} hostingTarget={hostingTarget} configure={!!configureGroup} active={visible} />
        : <OriginalChatSession generation={generation} active={visible} /> }
  })
  const privateHeading = group ? null : <p className="mote-details__hint">原私聊 · 创建时间从新到旧</p>

  return <section className="mote-chat-history" aria-label={group ? 'External group conversations' : 'Private conversations'} aria-busy={reading}>
    <MoteConversationBrowser choices={choices} active={active} listFirst={listFirst}
      heading={listFirst ? <MoteThreadHeading title={group ? '外部群聊' : '连接器私聊'}>{refresh}</MoteThreadHeading> : privateHeading}
      empty={!reading && !issue ? <p className="mote-details__hint">{group ? '还没有这个 Mote 的外部群 Thread。' : actor ? '还没有这个人的原私聊记录。' : '还没有读取到这个 Mote 的原独立私聊记录。'}</p> : null}
      footer={<>
        {reading ? <p className="mote-private-chat__activity" role="status"><LoadingIcon size={13} animation="spin" />读取{subject}…</p> : null}
        {issue ? <p role="status" className="mote-details__issue">{generations.length ? '已读原对话保留。' : ''}{issue}</p> : null}
        {!listFirst || next ? <div className="mote-chat-actions">{listFirst ? null : refresh}
          {next ? <Button type="button" disabled={reading} onClick={() => void read(next)}>{group ? '更早的群聊' : privateWorkface ? '更早的私聊' : 'Earlier conversations'}</Button> : null}
        </div> : null}
      </>} />
  </section>
}

function OpenConversationAgent({ generation }: { generation: MoteChatGeneration }) {
  const { executionHostId: hostId, agentSessionId } = generation
  return <Button type="button" onClick={() => useAppStore.getState().revealFocusAgent({ hostId, agentSessionId })}>在 Focus 打开</Button>
}

function OriginalChatSession({ generation, active }: { generation: MoteChatGeneration; active: boolean }) {
  const { application, externalConversationId, conversationKind, conversationName } = generation
  return <MoteSessionConversation hostId={generation.executionHostId} agentSessionId={generation.agentSessionId}
    originalChannel={{ application, externalConversationId, kind: conversationKind ?? 'private', ...(conversationName ? { name: conversationName } : {}) }}
    identity={(generation.conversationKind === 'group' ? 'mote-external-group:' : 'mote-private:') + generation.generationId} active={active} />
}

function ExternalGroupConversation({ head, target, hostingTarget, configure, active }: {
  head: MoteChatGeneration; target: MoteChatTarget; hostingTarget: ConnectionHostingTarget; configure: boolean; active: boolean
}) {
  const [generations, setGenerations] = useState<MoteChatGeneration[]>([])
  const [selected, setSelected] = useState<string>()
  const [next, setNext] = useState<string | null>(null), [issue, setIssue] = useState('')
  const [reading, setReading] = useState(false)
  const lifetime = useRef(0)
  const { application, externalConversationId } = head
  const scope = useRef({ target, hostingTarget, application, externalConversationId }).current
  const read = useCallback(async (cursor?: string) => {
    const epoch = ++lifetime.current
    setReading(true); setIssue('')
    try {
      const { target, hostingTarget, application, externalConversationId } = scope
      const page = await api.moteChat.call('space.mote.chat.history', { target, conversationKind: 'group',
        group: { application, externalConversationId }, ...(cursor ? { cursor } : {}), limit: 3 }, hostingTarget)
      if (lifetime.current !== epoch) return
      setGenerations(previous => {
        const byId = new Map<string, MoteChatGeneration>()
        for (const row of cursor ? [...previous, ...page.generations] : [...page.generations, ...previous])
          if (!byId.has(row.generationId)) byId.set(row.generationId, row)
        return [...byId.values()]
      })
      setNext(page.next)
    } catch (error) { if (lifetime.current === epoch) setIssue(presentError(error)) }
    finally { if (lifetime.current === epoch) setReading(false) }
  }, [scope])
  useEffect(() => {
    if (active) void read()
    return () => { lifetime.current++ }
  }, [active, head.generationId, read])
  const current = generations[0] ?? head
  const available = generations.length ? generations : [head]
  const generation = available.find(row => row.generationId === selected) ?? current
  return <>
    {configure ? <MoteGroupReplySettings scope={{ target, application, externalConversationId }} hostingTarget={hostingTarget} active={active} /> : null}
    <div className="mote-chat-actions mote-chat-generation-picker">
      {available.length > 1 ? <label><span>原会话</span><select aria-label="原群会话" value={generation.generationId} onChange={event => setSelected(event.currentTarget.value)}>
        {available.map((row, index) => <option key={row.generationId} value={row.generationId}>
          {index === 0 ? '最近会话' : '历史会话'} · {new Date(row.createdAt).toLocaleString()}
        </option>)}
      </select></label> : null}
      {next ? <Button type="button" disabled={reading} onClick={() => void read(next)}>更早的会话</Button> : null}
      {generation.phase === 'ready' ? <OpenConversationAgent generation={generation} /> : null}
    </div>
    {issue ? <p className="mote-details__issue" role="status">{issue} <Button type="button" disabled={reading} onClick={() => void read()}>重读原会话</Button></p> : null}
    {generation.phase === 'preparing' ? <p className="mote-details__hint" role="status">已接收请求，正在准备群会话。</p>
      : <OriginalChatSession key={generation.generationId} generation={generation} active={active} />}
  </>
}
