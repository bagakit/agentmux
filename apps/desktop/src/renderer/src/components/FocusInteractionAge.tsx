import { useMemo } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { createFocusTimeFormatters } from '../lib/focus-timeline-ruler'
import { formatRelativeAge } from '../lib/relative-age'
import { useAppStore } from '../store'

const InteractionIcon = semanticIconComponent('object.history')

function FocusAge({ at, interaction }: { at: number; interaction: boolean }) {
  const zone = useAppStore(state => state.focusTimelineRuler.timeZone)
  const time = useMemo(() => createFocusTimeFormatters(zone), [zone])
  const label = `${interaction ? 'Last interaction' : 'Last activity'} · ${time.detailed(at)}`
  return <time className={interaction ? 'focus-interaction-age' : 'focus-card-age'} data-focus-interaction-at={interaction ? at : undefined} dateTime={new Date(at).toISOString()} title={label} aria-label={label}>
    {interaction ? <InteractionIcon size={11} aria-hidden="true" /> : null}{formatRelativeAge(Date.now() - at, interaction ? '' : ' ago')}
  </time>
}

export function FocusInteractionAge({ at }: { at: number }) {
  return <FocusAge at={at} interaction />
}

export function FocusCardAge({ activityAt, interactionAt }: { activityAt: number | null; interactionAt?: number | undefined }) {
  const at = interactionAt ?? activityAt
  return at !== null && Number.isSafeInteger(at) && at > 0 && at <= Date.now()
    ? <FocusAge at={at} interaction={interactionAt !== undefined} /> : null
}
