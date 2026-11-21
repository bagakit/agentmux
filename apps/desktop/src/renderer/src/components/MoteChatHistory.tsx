import { useCallback, useEffect, useRef, useState } from 'react'
import type { ConnectionActor } from '@agentmux/core/connections'
import type { MoteChatGeneration, MoteChatPerson, MoteChatTarget } from '@agentmux/core/mote-chat'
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
import type { MoteThreadCount } from './MoteThreadNavigation'

const LoadingIcon = semanticIconComponent('status.loading')
const PersonIcon = semanticIconComponent('object.user')
const GroupIcon = semanticIconComponent('object.team')
const externalPlatformName = (domain: string) => domain === 'open.feishu.cn' ? '飞书' : domain === 'open.larksuite.com' ? 'Lark' : domain
const historyKey = (generation: MoteChatGeneration) => generation.conversationKind === 'group'
  ? JSON.stringify([generation.application, generation.externalConversationId]) : generation.generationId

/** Original generations. Selection reads the exact source without creating or resuming it. */
export function MoteChatHistory({ target, actor, people = [], hostingTarget, active, observe = active, onCount, conversationKind, configureGroup }: {
  target: MoteChatTarget; actor?: ConnectionActor; people?: readonly MoteChatPerson[]; hostingTarget: ConnectionHostingTarget; active: boolean
  observe?: boolean; onCount?: ((count: MoteThreadCount) => void) | undefined; conversationKind?: 'group' | undefined; configureGroup?: boolean
}) {
  const group = conversationKind === 'group', subject = group ? '群聊' : '私聊'
  const [generations, setGenerations] = useState<MoteChatGeneration[]>([]), [next, setNext] = useState<string | null>(null)
  const [reading, setReading] = useState(false), [issue, setIssue] = useState('')
  const lifetime = useRef(0)
  const previouslyActive = useRef(active)
  const [confirmed, setConfirmed] = useState(false)
  const read = useCallback(async (cursor?: string) => {
    const epoch = ++lifetime.current
    setReading(true); setIssue('')
    try {
      const page = await api.moteChat.call('space.mote.chat.history', { target, ...(conversationKind ? { conversationKind } : {}), ...(actor ? { actor } : {}), ...(cursor ? { cursor } : {}), limit: 3 }, hostingTarget)
      if (lifetime.current !== epoch) return
      setGenerations(current => {
        const unique = new Map<string, MoteChatGeneration>()
        for (const row of cursor ? [...current, ...page.generations] : [...page.generations, ...current]) if (!unique.has(historyKey(row))) unique.set(historyKey(row), row)
        return [...unique.values()]
      })
      setNext(page.next); setConfirmed(true)
    } catch (error) { if (lifetime.current === epoch) setIssue(presentError(error)) }
    finally { if (lifetime.current === epoch) setReading(false) }
  }, [target, actor, hostingTarget, conversationKind])
  useEffect(() => { if (observe) void read(); return () => { lifetime.current++ } }, [observe, read])
  useEffect(() => {
    if (active && !previouslyActive.current && confirmed) void read()
    previouslyActive.current = active
  }, [active, confirmed, read])
  useEffect(() => { onCount?.({ value: confirmed ? generations.length : null, more: Boolean(next), unavailable: Boolean(issue) }) }, [confirmed, generations.length, next, issue, onCount])
  const choices = generations.map(generation => {
    const name = group ? generation.conversationName ?? generation.externalConversationId
      : people.find(person => JSON.stringify(person.actor) === JSON.stringify(generation.actor))?.name ?? generation.actor.userId
    const at = new Date(generation.lastActivityAt)
    const time = at.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    return { id: historyKey(generation), title: name + ' · ' + time,
      row: <span data-mote-chat-generation={generation.generationId}><FocusListLine identity={group ? <GroupIcon size={18} /> : <PersonIcon size={18} />} title={name}
        supporting={<span className="focus-task-list__summary">{group ? `${externalPlatformName(generation.application.domain)} · 群聊` : generation.application.domain}{generation.phase === 'preparing' ? ' · 正在准备' : ''}</span>}
        trailing={<time dateTime={at.toISOString()}>{time}</time>} /></span>,
      actions: !group || generation.phase === 'ready' ? <Button type="button" onClick={() => useAppStore.getState().revealFocusAgent({ hostId: generation.executionHostId, agentSessionId: generation.agentSessionId })}>在 Focus 打开</Button> : undefined,
      conversation: (visible: boolean) => <>
        {group && configureGroup ? <MoteGroupReplySettings scope={{ target, application: generation.application, externalConversationId: generation.externalConversationId }} hostingTarget={hostingTarget} active={visible} /> : null}
        {generation.phase === 'preparing' && group ? <p className="mote-details__hint" role="status">已接收请求，正在准备群会话。</p>
          : <MoteSessionConversation hostId={generation.executionHostId} agentSessionId={generation.agentSessionId} identity={(group ? 'mote-external-group:' : 'mote-private:') + generation.generationId} active={visible} />}
      </> }
  })
  return <section className="mote-chat-history" aria-label={group ? 'External group conversations' : 'Private conversations'} aria-busy={reading}>
    <MoteConversationBrowser choices={choices} active={active}
      heading={group ? undefined : <p className="mote-details__hint">原私聊 · 创建时间从新到旧</p>}
      empty={!reading && !issue ? <p className="mote-details__hint">{group ? '还没有这个 Mote 的外部群 Thread。' : actor ? '还没有这个人的原私聊记录。' : '还没有读取到这个 Mote 的原独立私聊记录。'}</p> : null}
      footer={<>
        {reading ? <p className="mote-private-chat__activity" role="status"><LoadingIcon size={13} animation="spin" />读取{subject}…</p> : null}
        {issue ? <p role="status" className="mote-details__issue">{generations.length ? '已读原对话保留。' : ''}{issue}</p> : null}
        <div className="mote-chat-actions"><Button type="button" disabled={reading} onClick={() => void read()}>{group ? '刷新群聊' : 'Refresh conversations'}</Button>{next ? <Button type="button" disabled={reading} onClick={() => void read(next)}>{group ? '更早的群聊' : 'Earlier conversations'}</Button> : null}</div>
      </>} />
  </section>
}
