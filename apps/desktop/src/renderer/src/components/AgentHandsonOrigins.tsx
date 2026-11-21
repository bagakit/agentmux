import { useEffect, useRef, useState } from 'react'
import { mintObjectId } from '@agentmux/core/object-id'
import { sameHandsonAgent, type MoteHandsonThread } from '@agentmux/core/mote-dialogue'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { handsonEvent } from '../lib/mote-handson'
import { api } from '../lib/api'
import { scratchTopicsForWorkspace } from '../lib/scratch-topic-snapshots'
import { useAppStore } from '../store'
import '../styles/mote-handson.css'

/** This reader mounts only inside the selected Agent's Source detail. */
export function AgentHandsonOrigins({ hostId, agentSessionId, active, beforeOpen }: {
  hostId: string; agentSessionId: string; active: boolean; beforeOpen?(): void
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
    } catch (error) { if (!controller.signal.aborted) setIssue(presentError(error)) }
    finally { if (navigation.current === controller) { navigation.current = null; setOpening(null) } }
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

function HandsonOriginName({ thread }: { thread: MoteHandsonThread }) {
  const mote = useAppStore(state => {
    const binding = state.spaceZoneBindings[thread.target.zoneId], expected = thread.target.expectedResource
    const workspace = state.config?.workspaces.find(item => item.id === expected.workspaceId && item.hostId === expected.hostId && item.path === expected.workspacePath)
    if (binding?.spaceId !== thread.target.spaceId || !binding.topicId || !workspace) return null
    return scratchTopicsForWorkspace(state.scratchTopicSnapshots, workspace)?.find(item => item.id === binding.topicId)?.title ?? null
  })
  return <span><strong>{thread.title}</strong><small>{mote ? `Mote · ${mote}` : 'Original Mote'}</small></span>
}
