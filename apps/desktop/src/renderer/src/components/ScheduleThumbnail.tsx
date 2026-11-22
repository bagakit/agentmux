import { useState, type ReactNode } from 'react'
import type { ContinuousProgressLoop, ScheduleCatalogEntry } from '@agentmux/core'
import { BrandIcon } from '@agentmux/client-ui/components/BrandIcon'
import '../styles/schedule-thumbnail.css'

type Timing = Pick<ContinuousProgressLoop, 'everyMs' | 'calendar'>

type ThumbnailEntry = Pick<ScheduleCatalogEntry, 'source' | 'preview'> & {
  reference: Pick<ScheduleCatalogEntry['reference'], 'scheduleId'>
  defaultTiming?: Timing
}

const week = Array.from({ length: 7 }, (_, index) => index + 1)
const day = 86_400_000
const accents = ['jade', 'iris', 'sky', 'amber', 'coral', 'cobalt'] as const
const officialAccents: Readonly<Record<string, (typeof accents)[number]>> = {
  'dreaming-rsi': 'iris',
  'daily-work-plan': 'jade',
  'weekly-work-review': 'sky',
  'commitment-review': 'amber',
  'goal-progress-review': 'cobalt',
  'mote-heartbeat': 'coral'
}

function cadence(timing: Timing) {
  const { everyMs, calendar } = timing
  if (everyMs !== undefined) {
    const minutes = everyMs / 60_000
    const daily = everyMs % day === 0 ? everyMs / day : 0
    const [value, unit] = daily && daily % 7 === 0 ? [daily / 7, 'wk'] : daily ? [daily, 'day']
      : minutes % 60 === 0 ? [minutes / 60, 'hr'] : [Number(minutes.toFixed(2)), 'min']
    const step = daily > 0 ? Math.ceil(daily / 7) * 1440
      : minutes <= 60 ? 15 : minutes <= 7 * 60 ? 60 : Math.ceil(minutes / 7)
    const marks = week.map(index => Math.floor(index * step / minutes) > Math.floor((index - 1) * step / minutes))
    return { label: String(value), unit, marks }
  }
  const rule = calendar!
  if (rule.kind === 'once') return { label: rule.date?.slice(5) ?? rule.time, marks: week.map(index => index === 1) }
  if (rule.kind === 'daily' || rule.kind === 'weekly') return {
    label: rule.time, marks: week.map(index => rule.kind === 'daily' || index === rule.weekday)
  }
  const annual = rule.kind === 'yearly'
  const position = annual ? Math.ceil(rule.month! / 12 * 7) : Math.ceil(rule.day! / 31 * 7)
  return { label: annual ? rule.month + '/' + rule.day : String(rule.day), marks: week.map(index => index === position) }
}

/** The same decorative projection reads the offered rule, an edited draft, or the saved arrangement. */
export function ScheduleThumbnail({ entry, timing = entry.defaultTiming, avatar, compact = false, showTiming = true }: {
  entry: ThumbnailEntry; timing?: Timing | undefined; avatar?: ReactNode; compact?: boolean; showTiming?: boolean
}) {
  const [failedImage, setFailedImage] = useState<string>()
  const official = entry.source === 'official'
  const image = !official && entry.preview?.image !== failedImage ? entry.preview?.image : undefined
  const showCalendar = official || !image || entry.preview?.calendar !== false
  const id = entry.reference.scheduleId
  const fallbackTone = accents[Array.from(id).reduce((hash, letter) => (hash * 31 + letter.charCodeAt(0)) >>> 0, 0) % accents.length]
  const tone = official ? officialAccents[id] ?? fallbackTone : fallbackTone
  const rule = timing?.everyMs !== undefined || timing?.calendar ? timing : entry.defaultTiming
  const pattern = showTiming && showCalendar && rule && (rule.everyMs !== undefined || rule.calendar) ? cadence(rule) : null
  return <span className="schedule-thumbnail" aria-hidden="true" data-schedule-thumbnail={official ? 'official' : 'community'}
    data-tone={tone} data-compact={compact || undefined} data-kind={pattern ? image ? 'both' : 'calendar' : image ? 'image' : 'identity'}>
    {image ? <img className="schedule-thumbnail__cover" src={image} alt="" draggable={false} loading="lazy"
      onError={() => setFailedImage(image)} /> : null}
    {official ? <span className="schedule-thumbnail__identity">
      <BrandIcon icon="classic" className="schedule-thumbnail__brand" size={20} />
      <span className="schedule-thumbnail__avatar">{avatar}</span>
    </span> : null}
    {pattern ? <span className="schedule-thumbnail__pattern">
      <strong>{pattern.label}{pattern.unit ? <small>{pattern.unit}</small> : null}</strong>
      <span className="schedule-thumbnail__marks">
        {pattern.marks.map((active, index) => <i key={index} data-beat={active || undefined} />)}
      </span>
    </span> : null}
  </span>
}
