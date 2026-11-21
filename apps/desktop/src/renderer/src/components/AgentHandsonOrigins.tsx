import { useEffect, useRef, useState } from 'react'
import { mintObjectId } from '@agentmux/core/object-id'
import { sameHandsonAgent, type MoteHandsonThread } from '@agentmux/core/mote-dialogue'
import { Button } from '@agentmux/client-ui/components/Button'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { handsonEvent } from '../lib/mote-handson'
import { api } from '../lib/api'
import { scratchTopicsForWorkspace } from '../lib/scratch-topic-snapshots'
import { useAppStore } from '../store'
import * as Menu from './HoverDropdownMenu'
import '../styles/mote-handson.css'

/** Both surfaces read and open the same exact Agent relations. */
export function AgentHandsonOrigins({ hostId, agentSessionId, active, beforeOpen, compact = false }: {
  hostId: string; agentSessionId: string; active: boolean; beforeOpen?(): void; compact?: boolean
}) {
  const [records, setRecords] = useState<MoteHandsonThread[]>([])
  const [next, setNext] = useState<number | null>(null)
  const [issue, setIssue] = useState(''), [pending, setPending] = useState(false)
  const [opening, setOpening] = useState<string | null>(null)
  const generation = useRef(0), navigation = useRef<AbortController | null>(null)

  async function read(before?: number) {
    const epoch = ++generation.current
    setPending(true); setIssue('')
    try {
      const value = await api.moteDialogue.handson.origins({ agent: { hostId, agentSessionId }, ...(before === undefined ? {} : { before }), limit: 12 })
      if (epoch !== generation.current) return
      if (value.threads.some(thread => !thread.agent || !sameHandsonAgent(thread.agent, { hostId, agentSessionId })))
        throw new Error('The original Agent did not confirm these Thread references.')
      setRecords(previous => before === undefined ? value.threads : [...previous, ...value.threads])
      setNext(value.next)
    } catch (error) { if (epoch === generation.current) setIssue(presentError(error)) }
    finally { if (epoch === generation.current) setPending(false) }
  }

  useEffect(() => {
    setOpening(null)
    if (active) void read()
    return () => { ++generation.current; navigation.current?.abort(); navigation.current = null }
  }, [active, hostId, agentSessionId])

  async function openThread(thread: MoteHandsonThread) {
    if (navigation.current) return
    const controller = new AbortController()
    navigation.current = controller
    setOpening(thread.operationId); setIssue('')
    const eventId = handsonEvent(thread.operationId)
    try {
      const response = await useAppStore.getState().executeControl({ schemaVersion: 5, operation: 'focus', requestId: mintObjectId(), inputPolicy: 'preserve',
        target: { kind: 'mote', spaceId: thread.target.spaceId, eventId } }, controller.signal)
      if (controller.signal.aborted) return
      if (response.operation !== 'focus' || response.presentation.mote?.spaceId !== thread.target.spaceId || response.presentation.mote.eventId !== eventId)
        throw new Error(response.operation === 'focus' && response.issues[0]?.message || 'The original Mote Thread is not confirmed here. Its exact link is kept.')
      beforeOpen?.()
    } catch (error) { if (!controller.signal.aborted) {
      if (compact) useAppStore.getState().reportError(error)
      else setIssue(presentError(error))
    } }
    finally { if (navigation.current === controller) { navigation.current = null; setOpening(null) } }
  }

  if (compact) {
    const confirmed = records.filter(record => record.state === 'ready')
    if (!confirmed.length) return null
    if (confirmed.length === 1 && next === null) return <HandsonReturnButton thread={confirmed[0]!} disabled={opening !== null} onOpen={() => void openThread(confirmed[0]!)} />
    return <Menu.Root><Menu.Trigger className="agent-handson-return" aria-label="返回 Mote Thread"><SemanticIcon name="navigation.back" size={12} aria-hidden="true" /><span>来自 Mote</span></Menu.Trigger>
      <Menu.Portal><Menu.Content className="tab-context-menu" sideOffset={5}>
        <Menu.Label>返回 Mote Thread</Menu.Label>
        {confirmed.map(thread => <Menu.Item key={JSON.stringify([thread.target.spaceId, thread.operationId])} onSelect={() => void openThread(thread)} disabled={opening !== null}>
          <HandsonOriginName thread={thread} />
        </Menu.Item>)}
        {next !== null ? <Menu.Item disabled={pending} onSelect={event => { event.preventDefault(); void read(next) }}>更多 Thread</Menu.Item> : null}
      </Menu.Content></Menu.Portal>
    </Menu.Root>
  }
  if (!records.length && !issue) return null
  return <section className="mote-handson-origins" aria-label="Handson Thread origins">
    <h4>Handson Threads</h4>
    {records.length ? <ul>{records.map(thread => <li key={JSON.stringify([thread.target.spaceId, thread.operationId])}>
      <HandsonOriginName thread={thread} />
      <Button type="button" disabled={opening !== null} onClick={() => void openThread(thread)}>
        {opening === thread.operationId ? 'Opening…' : 'Open Mote Thread'}
      </Button>
    </li>)}</ul> : null}
    {issue ? <p role="status">{issue} <Button type="button" disabled={pending || opening !== null} onClick={() => void read()}>Refresh Thread references</Button></p> : null}
    {next !== null ? <Button type="button" disabled={pending} onClick={() => void read(next)}>More Handson Threads</Button> : null}
  </section>
}

function useHandsonMoteName(thread: MoteHandsonThread) {
  return useAppStore(state => {
    const binding = state.spaceZoneBindings[thread.target.zoneId], expected = thread.target.expectedResource
    const workspace = state.config?.workspaces.find(item => item.id === expected.workspaceId && item.hostId === expected.hostId && item.path === expected.workspacePath)
    if (binding?.spaceId !== thread.target.spaceId || !binding.topicId || !workspace) return null
    return scratchTopicsForWorkspace(state.scratchTopicSnapshots, workspace)?.find(item => item.id === binding.topicId)?.title ?? null
  })
}

function HandsonReturnButton({ thread, disabled, onOpen }: { thread: MoteHandsonThread; disabled: boolean; onOpen(): void }) {
  const mote = useHandsonMoteName(thread)
  return <Button type="button" className="agent-handson-return" aria-label={mote ? `返回 Mote ${mote} 的 Thread` : '返回 Mote Thread'}
    title={thread.title} onPointerDown={event => event.stopPropagation()} disabled={disabled} onClick={onOpen}>
    <SemanticIcon name="navigation.back" size={12} aria-hidden="true" /><span>回到 {mote ?? 'Mote'}</span>
  </Button>
}

function HandsonOriginName({ thread }: { thread: MoteHandsonThread }) {
  const mote = useHandsonMoteName(thread)
  return <span><strong>{thread.title}</strong><small>{mote ? `Mote · ${mote}` : 'Original Mote'}</small></span>
}
