import type { CSSProperties, ReactNode } from 'react'
import { DateTime } from 'luxon'
import type { Row } from '@agentmux/automation'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { occurrenceStatus, type TeamItem } from './team-calendar'
import '../../styles/automation-members.css'

const kinds = {
  agent: { name: 'Agent', Icon: semanticIconComponent('object.agent') },
  mote: { name: 'Mote', Icon: semanticIconComponent('object.mote') },
  thread: { name: 'Thread', Icon: semanticIconComponent('object.conversation') },
  legacy: { name: 'Original target', Icon: semanticIconComponent('object.automation') },
}

// The workbench supplies one live connection per catalog Host. A schedule may address a different Host.
function memberKey({ ref, targetHostId, target }: Row) {
  return JSON.stringify([ref.hostId, targetHostId ?? ref.hostId, target.kind, target.id])
}

function timeLabel(at: number, zone: string) {
  const time = DateTime.fromMillis(at, { zone })
  const clock = time.toFormat(time.millisecond ? 'HH:mm:ss.SSS' : time.second ? 'HH:mm:ss' : 'HH:mm')
  return time.getPossibleOffsets().length > 1 ? clock + ' ' + time.toFormat('ZZ') : clock
}

// A compact series has many triggers. Only compare explicitly dated single occurrences.
function simultaneous(items: readonly TeamItem[], now: number) {
  const points = new Map<string, TeamItem[]>()
  for (const item of items) {
    const { row, slot } = item
    if (row.ref.kind !== 'schedule' || row.state !== 'active' || row.issue || row.forecastBlocked !== false || row.inputUnconfirmed ||
        row.assignment || row.origin === 'heartbeat' || row.target.kind === 'legacy' || slot.at < now ||
        (slot.kind !== 'next-due' && slot.kind !== 'projected') || (slot.repeat?.count ?? 1) > 1) continue
    const key = memberKey(row) + ':' + slot.at
    const group = points.get(key)
    if (group) group.push(item)
    else points.set(key, [item])
  }
  const counts = new Map<TeamItem, number>()
  for (const group of points.values()) {
    if (group.length < 2) continue
    const size = new Set(group.map(item => item.slot.scheduleId)).size
    if (size > 1) for (const item of group) counts.set(item, size)
  }
  return counts
}

export function hourSummary(items: readonly TeamItem[], zone: string, now: number): string | undefined {
  if (items.length < 2) return
  for (const [item, count] of simultaneous(items, now))
    return timeLabel(item.slot.at, zone) + ' · ' + count + ' same target'
}

function members(items: readonly TeamItem[]) {
  const groups = new Map<string, TeamItem[]>()
  const names = new Set<string>(), duplicates = new Set<string>()
  for (const item of items) {
    const key = memberKey(item.row)
    const group = groups.get(key)
    if (group) group.push(item)
    else {
      groups.set(key, [item])
      const label = item.row.target.label
      if (names.has(label)) duplicates.add(label)
      names.add(label)
    }
  }
  return { groups, duplicates }
}

// Buckets are sorted by instant. Elapsed time keeps separate points on both sides of a clock change.
function timeAxis(items: readonly TeamItem[], zone: string) {
  const start = DateTime.fromMillis(items[0]!.slot.at, { zone }).startOf('hour').toMillis()
  // A single hour still needs context on either side of its trigger points.
  const span = Math.max(3_600_000 - 1, items.at(-1)!.slot.at - start)
  const step = ([15, 30, 60, 120, 180].find(minutes => span <= 7 * minutes * 60_000) ?? 240) * 60_000
  const divisions = Math.max(1, Math.ceil(span / step))
  const ticks = Array.from({ length: Math.floor(span / step) + 1 }, (_, index) => start + index * step)
  const position = (at: number) => ({ '--trigger': (at - start) / (divisions * step) }) as CSSProperties
  return { ticks, position, divisions }
}

type Props = {
  agentLink?: ((row: Row) => ReactNode) | undefined
  items: readonly TeamItem[]
  zone: string
  now: number
  hostName(row: Row): string
  isSelected?: ((row: Row, slot: TeamItem['slot']) => boolean) | undefined
  onChoose(row: Row, slot: TeamItem['slot']): void
}

export function MemberDay({ agentLink, items, zone, now, hostName, isSelected, onChoose }: Props) {
  if (!items.length) return null
  const { groups, duplicates } = members(items)
  const { ticks, position, divisions } = timeAxis(items, zone)
  const counts = simultaneous(items, now)
  return <div className="team-calendar__members" style={{ '--divisions': divisions } as CSSProperties}>
    <div className="member-day__scale" aria-hidden>
      <span>Member</span>
      <div>{ticks.map(at => <time key={at} style={position(at)}>{DateTime.fromMillis(at, { zone }).toFormat('HH:mm')}</time>)}</div>
    </div>
    {Array.from(groups, ([key, group]) => {
      const row = group[0]!.row
      const { target } = row
      const { name, Icon } = kinds[target.kind]
      const host = hostName(row) + (row.targetHostId && row.targetHostId !== row.ref.hostId ? ' → ' + row.targetHostId : '')
      const title = target.label || target.id
      const identity = [title, name, host, title !== target.id && target.id].filter(Boolean).join(' · ')
      const link = agentLink?.(row)
      return <section key={key} data-kind={target.kind} aria-label={identity}>
        <h4 title={link ? undefined : identity}>{link ?? <strong><Icon size={14} aria-hidden />{title}</strong>}
          <small>{name} · {host}</small>
          {duplicates.has(target.label) && title !== target.id && <small>{target.id}</small>}
        </h4>
        <div className="member-day__lane">
          {group.map(item => {
            const { row, slot } = item
            const time = timeLabel(slot.at, zone)
            const status = occurrenceStatus(item, now)
            const count = counts.get(item)
            const note = [
              row.assignment && (row.assignment.kind === 'direct' ? 'Direct assignment by ' : 'Group assignment by ') + title,
              row.origin === 'heartbeat' && 'Heartbeat',
              slot.repeat && slot.repeat.count > 1 && '×' + slot.repeat.count.toLocaleString(),
              count && count + ' at the same time',
              status !== 'Planned' && status !== 'Next due' && status,
            ].filter(Boolean).join(' · ')
            const label = [time, row.title, note, identity].filter(Boolean).join(' · ')
            return <button type="button" key={item.key} style={position(slot.at)} aria-label={label} title={label} aria-pressed={isSelected?.(row, slot)}
              onClick={() => onChoose(row, slot)}>
              <time>{time}</time><span>{row.title}</span>{note && <small>{note}</small>}
            </button>
          })}
        </div>
      </section>
    })}
  </div>
}
