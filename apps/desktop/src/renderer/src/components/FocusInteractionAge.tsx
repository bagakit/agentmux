import { isKnownAgentTime } from '@agentmux/core/agent-time'
import { useMemo, useSyncExternalStore } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { createFocusTimeFormatters } from '../lib/focus-timeline-ruler'
import { formatRelativeAge } from '../lib/relative-age'
import { useAppStore } from '../store'

const DeliveryIcon = semanticIconComponent('status.selected')
const InteractionIcon = semanticIconComponent('object.history')
const ageReaders = new Set<() => void>()
let minuteTimer: ReturnType<typeof setInterval> | undefined

function subscribeAge(reader: () => void) {
  ageReaders.add(reader)
  minuteTimer ??= setInterval(() => ageReaders.forEach(notify => notify()), 60_000)
  return () => {
    ageReaders.delete(reader)
    if (ageReaders.size === 0) {
      clearInterval(minuteTimer)
      minuteTimer = undefined
    }
  }
}

const staticAge = () => () => {}

export function FocusAgeText({ at, suffix = '', active = true }: { at: number; suffix?: string; active?: boolean }) {
  const label = () => formatRelativeAge(Date.now() - at, suffix)
  return useSyncExternalStore(active ? subscribeAge : staticAge, label, label)
}

const timeLabels = { interaction: 'Last interaction', delivery: 'Last delivery', activity: 'Last activity' }

function FocusAge({ at, kind, active, includesTopics }: { at: number; includesTopics?: boolean | undefined; kind: keyof typeof timeLabels; active?: boolean | undefined }) {
  const zone = useAppStore(state => state.focusTimelineRuler.timeZone)
  const time = useMemo(() => createFocusTimeFormatters(zone), [zone])
  const label = `${timeLabels[kind]} · ${time.detailed(at)}${includesTopics ? ' · Includes Topics' : ''}`
  const interaction = kind === 'interaction'
  return <time className={kind === 'activity' ? 'focus-card-age' : 'focus-interaction-age'} data-focus-interaction-at={interaction ? at : undefined} dateTime={new Date(at).toISOString()} title={label} aria-label={label}>
    {interaction ? <InteractionIcon size={11} aria-hidden="true" /> : null}
    {kind === 'delivery' ? <DeliveryIcon size={11} aria-hidden="true" /> : null}<FocusAgeText at={at} active={active ?? true} />
  </time>
}

export function FocusInteractionAge({ at, active }: { at: number; active?: boolean | undefined }) {
  return <FocusAge at={at} kind="interaction" active={active} />
}

export function FocusCardAge({ activityAt, interactionAt, active }: { activityAt: number | null; interactionAt?: number | undefined; active?: boolean | undefined }) {
  const at = interactionAt ?? activityAt
  return isKnownAgentTime(at, Date.now())
    ? <FocusAge at={at} kind={interactionAt !== undefined ? "interaction" : "activity"} active={active} /> : null
}

/** The sort mode owns this clock. A missing completion must never fall back to newer work. */
export function FocusGroupAge({ activityAt, interactionAt, completedAt, includesTopics, active }: {
  includesTopics?: boolean | undefined
  activityAt: number | null; interactionAt?: number | undefined; completedAt?: number | null | undefined; active: boolean
}) {
  const delivery = completedAt !== undefined
  const at = delivery ? completedAt : interactionAt ?? activityAt
  const kind = delivery ? 'delivery' : interactionAt !== undefined ? 'interaction' : 'activity'
  if (at != null) return <FocusAge at={at} kind={kind} active={active} includesTopics={includesTopics} />
  const label = timeLabels[kind] + ' time unknown'
  return <span title={label} aria-label={label}>—</span>
}
