import { useMemo, useState } from 'react'
import { NativeSelect } from '@agentmux/client-ui/input'
import { useAppStore } from '../../store'
import { ScheduleCreateForm } from '../ScheduleCreateForm'
import { useLocalMoteHomes } from '../settings/context/LocalMotePane'
import type { ContinuousProgressSession } from '../ContinuousProgressControl'
import { useScheduleRecords } from '../../lib/schedule-controller'

import { useAutomationAgents } from './automation-agents'
import { agentScheduleTarget } from '../../lib/schedule-draft'

type Home = ReturnType<typeof useLocalMoteHomes>['homes'][number]
type Destination = { id: string; label: string } & ({ agent: ContinuousProgressSession; home?: never } | { home: Home; agent?: never })
const destinationId = (agent: ContinuousProgressSession) => JSON.stringify(agentScheduleTarget(agent))

type SaveHandlers = { onSaved(): void; onLateSaved?: ((destination: string) => void) | undefined }

function Form({ destination, draft, onSaved, onLateSaved, active }: SaveHandlers & { active: boolean; destination: Destination; draft?: string | undefined }) {
  const { agent, home } = destination
  const target = agent && agentScheduleTarget(agent)
  const source = useScheduleRecords(target ? { target } : { mote: home!.target }, active)
  const key = home ? 'mote-schedule-create:' + home.scheduleScope : 'schedule-create:' + destination.id
  return <section className="calendar-schedules">
    {draft !== undefined && <p className="continuous-progress-control__help">{destination.label}</p>}
    {draft !== undefined && <p role="note">This is a separate copy. The original message will stay in your draft.</p>}
    <ScheduleCreateForm key={key} draftKey={key} target={target} mote={home && { target: home.target, title: home.name }}
      onReceipt={source.accept} onCreated={onSaved} onLateSaved={() => onLateSaved?.(destination.label)} records={source.records} initialMessage={draft}
      {...(draft !== undefined ? { defaultTiming: 'afterMs', defaultKind: 'once' } as const : {})}
      embedded reviewDestination={destination.label} />
  </section>
}

export function CreateArrangement({ fixed, initialAgent, initialHome, draft, onSaved, onLateSaved, active = true }: SaveHandlers & {
  active?: boolean
  fixed?: ContinuousProgressSession; draft?: string
  initialAgent?: ContinuousProgressSession | undefined; initialHome?: string | undefined
}) {
  const sessions = useAppStore(state => fixed ? undefined : state.sessions)
  const { homes, directory } = useLocalMoteHomes(!fixed)
  const agents = useMemo(() => fixed ? [fixed] : sessions?.filter(session => session.kind === 'agent') ?? [], [fixed, sessions])
  const references = useMemo(() => agents.map(agent => agent.control), [agents])
  const identify = useAutomationAgents(references)
  const choices = useMemo<Destination[]>(() => [
    ...agents.map(agent => {
      const subject = identify(agent.control)
      const label = ['Agent', subject?.name || agent.label, subject?.project, agent.control.hostId, agent.control.agentSessionId]
        .filter(Boolean).join(' · ')
      return { id: destinationId(agent), label, agent }
    }),
    ...homes.filter(home => !home.archived).map(home => ({ id: home.id, label: 'Mote · '+home.name+' · '+home.path, home }))
  ], [agents, identify, homes])
  const [id, select] = useState(() => initialAgent ? destinationId(initialAgent) : initialHome ?? '')
  const choice = fixed ? choices[0] : choices.find(item => item.id === id)
  return <>
    {!fixed && <label className="automation-window__picker">Deliver to
      <NativeSelect aria-label="Automation destination" value={choice?.id ?? ''} onChange={event => select(event.target.value)}>
        <option value="" disabled>Choose an Agent or Mote</option>
        {choices.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </NativeSelect>
    </label>}
    {!fixed && directory.error && <p role="status">Mote homes are unconfirmed. Available Agents can still be selected.</p>}
    {!choice && id && <p role="status">The selected target is unavailable. Its saved draft was not moved.</p>}
    {choice && <Form active={active} key={choice.id} destination={choice} draft={draft} onSaved={onSaved} onLateSaved={onLateSaved} />}
  </>
}
