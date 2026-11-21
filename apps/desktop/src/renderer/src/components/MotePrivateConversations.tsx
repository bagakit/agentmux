import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MoteChatConfiguration, MoteChatPerson, MoteChatTarget } from '@agentmux/core/mote-chat'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { Button } from '@agentmux/client-ui/components/Button'
import type { ConnectionHostingTarget } from '../../../shared/contracts'
import type { MoteWorkfaceScope } from '../lib/mote-workface'
import { moteConnectionTarget } from '../lib/mote-connection-default'
import { api } from '../lib/api'
import { useAppStore } from '../store'
import { MoteChatHistory } from './MoteChatHistory'
import { MoteThreadHeading, type MoteExternalKind, type MoteThreadCount } from './MoteThreadNavigation'

export function MoteExternalThreads({ scope, active, observe, kind, onCount }: {
  scope: MoteWorkfaceScope; active: boolean; observe: boolean; kind: MoteExternalKind; onCount(count: MoteThreadCount): void
}) {
  const [group, setGroup] = useState<MoteThreadCount>({ value: null })
  const [direct, setDirect] = useState<MoteThreadCount>({ value: null })
  useEffect(() => {
    if (!observe) return
    const value = group.value === null && direct.value === null ? null : (group.value ?? 0) + (direct.value ?? 0)
    onCount({ value, more: group.more || direct.more || group.value === null || direct.value === null,
      unavailable: Boolean(group.unavailable || direct.unavailable) })
  }, [observe, group, direct, onCount])
  return <>
    <div className="mote-private-source__pane" hidden={kind !== 'group'}>
      <MotePrivateConversations scope={scope} active={active && kind === 'group'} observe={observe} conversationKind="group" onCount={setGroup} />
    </div>
    <div className="mote-private-source__pane" hidden={kind !== 'direct'}>
      <MotePrivateConversations scope={scope} active={active && kind === 'direct'} observe={observe} onCount={setDirect} />
    </div>
  </>
}

/** A reading entry over the original chat owner; no configuration or lifecycle writes. */
export function MotePrivateConversations({ scope, active, observe = active, onCount, conversationKind }: { scope: MoteWorkfaceScope; active: boolean; observe?: boolean; onCount?: ((count: MoteThreadCount) => void) | undefined; conversationKind?: 'group' }) {
  const bindings = useAppStore(state => state.spaceZoneBindings)
  const address = moteConnectionTarget(scope, bindings)
  const target = useMemo(() => address, [JSON.stringify(address)])
  return target ? <PrivateConversations key={JSON.stringify(target)} target={target} active={active} observe={observe} onCount={onCount} conversationKind={conversationKind} />
    : <><MoteThreadHeading title={conversationKind ? '外部群聊' : '连接器私聊'} /><p role="status" className="mote-conversation__issue">原 Mote 位置尚未确认，无法读取外部交互。原对话仍保留。</p></>
}

function PrivateConversations({ target, active, observe, onCount, conversationKind }: { target: MoteChatTarget; active: boolean; observe: boolean; onCount?: ((count: MoteThreadCount) => void) | undefined; conversationKind?: 'group' | undefined }) {
  const selection = useAppStore(state => state.manualConnectionSelections.lark)
  const [source, setSource] = useState<{ owner: ConnectionHostingTarget; configuration: MoteChatConfiguration | null; people: MoteChatPerson[]; peopleIssue: string } | null>(null)
  const [issue, setIssue] = useState(''), [reading, setReading] = useState(false)
  const lifetime = useRef(0)
  async function read(previousOwner?: ConnectionHostingTarget) {
    const epoch = ++lifetime.current
    let sameOwner = false
    setReading(true)
    try {
      if (selection === null) throw Error('原机器人托管 Host 尚未确认，请在 Profile 核对原连接器位置。已读对话仍保留。')
      const owner = selection ?? await api.connections.hostingTarget()
      sameOwner = owner.hostId === previousOwner?.hostId && owner.runtimeId === previousOwner?.runtimeId
      const inspection = await api.moteChat.call('space.mote.chat.inspect', { target }, owner)
      if (lifetime.current !== epoch) return false
      setSource(previous => ({ owner: JSON.stringify(previous?.owner) === JSON.stringify(owner) ? previous!.owner : owner, configuration: inspection.configuration, people: JSON.stringify(previous?.owner) === JSON.stringify(owner) ? previous!.people : [], peopleIssue: '' })); setIssue('')
      return sameOwner
    } catch (error) {
      if (lifetime.current !== epoch) return false
      setIssue(presentError(error))
      return sameOwner
    }
    finally { if (lifetime.current === epoch) setReading(false) }
  }
  useEffect(() => { if (observe) void read(); return () => { lifetime.current++ } }, [observe, selection])
  useEffect(() => {
    if (conversationKind === 'group' || !active || !source?.configuration) return
    let current = true
    const owner = source.owner
    void api.moteChat.call('space.mote.chat.audience', { target, limit: 20 }, owner).then(page => {
      if (current) setSource(previous => previous?.owner === owner ? { ...previous, people: page.people, peopleIssue: '' } : previous)
    }, error => { if (current) setSource(previous => previous?.owner === owner ? { ...previous, peopleIssue: presentError(error) } : previous) })
    return () => { current = false }
  }, [active, source?.owner, source?.configuration, target, conversationKind])
  const observeCount = useCallback((count: MoteThreadCount) => {
    onCount?.(issue ? { ...count, unavailable: true } : count)
  }, [issue, onCount])
  useEffect(() => { if (!source && issue) onCount?.({ value: null, unavailable: true }) }, [source, issue, onCount])
  return <section className="mote-private-conversations" aria-label={conversationKind ? "Mote external group conversations" : "Mote private conversations"} aria-busy={reading}>
    {!source ? <MoteThreadHeading title={conversationKind ? '外部群聊' : '连接器私聊'} /> : null}
    {issue ? <p role="status" className="mote-conversation__issue">{issue}{!source ? <Button type="button" disabled={reading} onClick={() => void read()}>重读连接器</Button> : null}</p> : null}
    {source?.peopleIssue ? <p role="status" className="mote-conversation__muted">人物资料暂未确认，原对话仍可读取。{source.peopleIssue}</p> : null}
    {source ? <MoteChatHistory listFirst key={JSON.stringify([target, source.owner])} target={target} hostingTarget={source.owner} people={source.people} conversationKind={conversationKind} active={active} observe={observe} refreshSource={conversationKind ? undefined : () => read(source.owner)} refreshingSource={!conversationKind && reading} onCount={onCount ? observeCount : undefined} />
      : !issue ? <p className="mote-conversation__muted">{reading ? '读取原连接器位置…' : '选择外部交互后读取原记录。'}</p> : null}
  </section>
}
