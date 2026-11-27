import { isKnownAgentTime } from '@agentmux/core/agent-time'
import { useMemo, useSyncExternalStore } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { createFocusTimeFormatters } from '../lib/focus-timeline-ruler'
import { formatRelativeAge } from '../lib/relative-age'
import { useAppStore } from '../store'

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

function FocusAge({ at, interaction, active }: { at: number; interaction: boolean; active?: boolean | undefined }) {
  const zone = useAppStore(state => state.focusTimelineRuler.timeZone)
  const time = useMemo(() => createFocusTimeFormatters(zone), [zone])
  const label = `${interaction ? 'Last interaction' : 'Last activity'} · ${time.detailed(at)}`
  return <time className={interaction ? 'focus-interaction-age' : 'focus-card-age'} data-focus-interaction-at={interaction ? at : undefined} dateTime={new Date(at).toISOString()} title={label} aria-label={label}>
    {interaction ? <InteractionIcon size={11} aria-hidden="true" /> : null}<FocusAgeText at={at} active={active ?? true} />
  </time>
}

export function FocusInteractionAge({ at, active }: { at: number; active?: boolean | undefined }) {
  return <FocusAge at={at} interaction active={active} />
}

export function FocusCardAge({ activityAt, interactionAt, active }: { activityAt: number | null; interactionAt?: number | undefined; active?: boolean | undefined }) {
  const at = interactionAt ?? activityAt
  return isKnownAgentTime(at, Date.now())
    ? <FocusAge at={at} interaction={interactionAt !== undefined} active={active} /> : null
}
