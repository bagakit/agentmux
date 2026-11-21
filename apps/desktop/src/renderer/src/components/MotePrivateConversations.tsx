import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MoteChatConfiguration, MoteChatPerson, MoteChatTarget } from '@agentmux/core/mote-chat'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { Button } from '@agentmux/client-ui/components/Button'
import { MoteDirectThreads } from '@agentmux/client-ui/components/MoteDirectThreads'
import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import type { ConnectionHostingTarget } from '../../../shared/contracts'
import type { MoteWorkfaceScope } from '../lib/mote-workface'
import { moteConnectionTarget } from '../lib/mote-connection-default'
import { api } from '../lib/api'
import { useAppStore } from '../store'
import { MoteChatHistory } from './MoteChatHistory'
import type { MoteThreadCount } from './MoteThreadNavigation'
import { FocusListLine } from './FocusListLine'

export function MotePrivateThreads({ scope, mote, active, observe, onCount }: {
  scope: MoteWorkfaceScope; mote: MotePreferencesTarget | null | undefined; active: boolean; observe: boolean
  onCount(count: MoteThreadCount): void
}) {
  const [source, setSource] = useState<'mote' | 'connector'>('mote')
  const [native, setNative] = useState<MoteThreadCount>({ value: null })
  const [connector, setConnector] = useState<MoteThreadCount>({ value: null })
  const showNative = active && source === 'mote'
  useEffect(() => {
    if (!observe) return
    const known = native.value === null && connector.value === null ? null : (native.value ?? 0) + (connector.value ?? 0)
    onCount({ value: known, more: native.more || connector.more || native.value === null || connector.value === null,
      unavailable: Boolean(native.unavailable || connector.unavailable) })
  }, [observe, native, connector, onCount])
  return <>
    <nav className="mote-conversation__navigation mote-private-source" aria-label="私聊来源">
      <button type="button" aria-pressed={source === 'mote'} onClick={() => setSource('mote')}>Mote 私聊</button>
      <button type="button" aria-pressed={source === 'connector'} onClick={() => setSource('connector')}>连接器私聊</button>
    </nav>
    <div className="mote-private-source__pane" hidden={source !== 'mote'}>
      {mote ? <MoteDirectThreads mote={mote} active={showNative} inline read={api.moteGroup.call}
        onCount={setNative} renderRow={({ name, face, preview, status }) => <FocusListLine identity={face} title={name}
          supporting={preview && <span className="focus-task-list__summary">{preview}</span>}
          trailing={status && <span className="focus-task-list__summary">{status}</span>} />} />
        : <p role="status" className="mote-conversation__issue">原 Mote 位置尚未确认。</p>}
    </div>
    <div className="mote-private-source__pane" hidden={source !== 'connector'}>
      <MotePrivateConversations scope={scope} active={active && source === 'connector'} observe={observe} onCount={setConnector} />
    </div>
  </>
}

/** A reading entry over the original chat owner; no configuration or lifecycle writes. */
export function MotePrivateConversations({ scope, active, observe = active, onCount }: { scope: MoteWorkfaceScope; active: boolean; observe?: boolean; onCount?: ((count: MoteThreadCount) => void) | undefined }) {
  const bindings = useAppStore(state => state.spaceZoneBindings)
  const address = moteConnectionTarget(scope, bindings)
  const target = useMemo(() => address, [JSON.stringify(address)])
  return target ? <PrivateConversations key={JSON.stringify(target)} target={target} active={active} observe={observe} onCount={onCount} />
    : <p role="status" className="mote-conversation__issue">原 Mote 位置尚未确认，无法读取它的私聊。原对话仍保留。</p>
}

function PrivateConversations({ target, active, observe, onCount }: { target: MoteChatTarget; active: boolean; observe: boolean; onCount?: ((count: MoteThreadCount) => void) | undefined }) {
  const selection = useAppStore(state => state.manualConnectionSelections.lark)
  const [source, setSource] = useState<{ owner: ConnectionHostingTarget; configuration: MoteChatConfiguration | null; people: MoteChatPerson[]; peopleIssue: string } | null>(null)
  const [issue, setIssue] = useState(''), [reading, setReading] = useState(false)
  const lifetime = useRef(0)
  async function read() {
    const epoch = ++lifetime.current
    setReading(true)
    try {
      if (selection === null) throw Error('原机器人托管 Host 尚未确认，请在 Profile 核对原连接器位置。已读对话仍保留。')
      const owner = selection ?? await api.connections.hostingTarget()
      const inspection = await api.moteChat.call('space.mote.chat.inspect', { target }, owner)
      if (lifetime.current !== epoch) return
      setSource(previous => ({ owner: JSON.stringify(previous?.owner) === JSON.stringify(owner) ? previous!.owner : owner, configuration: inspection.configuration, people: JSON.stringify(previous?.owner) === JSON.stringify(owner) ? previous!.people : [], peopleIssue: '' })); setIssue('')
    } catch (error) { if (lifetime.current === epoch) setIssue(presentError(error)) }
    finally { if (lifetime.current === epoch) setReading(false) }
  }
  useEffect(() => { if (observe) void read(); return () => { lifetime.current++ } }, [observe, selection])
  useEffect(() => {
    if (!active || !source?.configuration) return
    let current = true
    const owner = source.owner
    void api.moteChat.call('space.mote.chat.audience', { target, limit: 20 }, owner).then(page => {
      if (current) setSource(previous => previous?.owner === owner ? { ...previous, people: page.people, peopleIssue: '' } : previous)
    }, error => { if (current) setSource(previous => previous?.owner === owner ? { ...previous, peopleIssue: presentError(error) } : previous) })
    return () => { current = false }
  }, [active, source?.owner, source?.configuration, target])
  const observeCount = useCallback((count: MoteThreadCount) => {
    onCount?.(issue ? { ...count, unavailable: true } : count)
  }, [issue, onCount])
  useEffect(() => { if (!source && issue) onCount?.({ value: null, unavailable: true }) }, [source, issue, onCount])
  return <section className="mote-private-conversations" aria-label="Mote private conversations" aria-busy={reading}>
    <header><p>原独立私聊记录。与你的 Mote 继续交流，请返回主对话。</p><Button type="button" disabled={reading} onClick={() => void read()}>刷新私聊</Button></header>
    {issue ? <p role="status" className="mote-conversation__issue">{issue}</p> : null}
    {source?.peopleIssue ? <p role="status" className="mote-conversation__muted">人物资料暂未确认，原对话仍可读取。{source.peopleIssue}</p> : null}
    {source ? <MoteChatHistory key={JSON.stringify([target, source.owner])} target={target} hostingTarget={source.owner} people={source.people} active={active} observe={observe} onCount={onCount ? observeCount : undefined} />
      : !issue ? <p className="mote-conversation__muted">{reading ? '读取原私聊位置…' : '选择私聊后读取原记录。'}</p> : null}
  </section>
}
