import { memo, useEffect, useRef, type KeyboardEvent } from 'react'
import { isImeOwnedKeyboardEvent } from '../lib/ime-keyboard-event.js'
import type { Row } from '@agentmux/automation'
import { SemanticIcon as Icon } from '../theme/semantic-icon.js'
import type { AutomationWorkbenchProps } from './index.js'
import type { Display } from './display.js'

const icons = {
  agent: 'object.agent',
  mote: 'object.mote',
  thread: 'object.conversation',
  legacy: 'object.automation',
} as const
type Kind = Row['target']['kind']
type TargetEntry = {
  key: string
  label: string
  count: number
  level: 'all' | 'kind' | 'item'
  icon: (typeof icons)[Kind]
  row?: Row
  detail?: string
}

/** Use the receiver, not the Mote owning the subscription. A host alias alone is not an identity. */
export function targetKey(row: Row, connection?: string) {
  const { target, targetHostId, ref } = row
  return JSON.stringify([ref.hostId, connection, targetHostId ?? ref.hostId, target.kind, target.id])
}

export function targetIndex(rows: readonly Row[], keyFor: (row: Row) => string) {
  const targets = new Map<string, { row: Row; count: number }>()
  const kinds = new Map<Kind, number>()
  const names = new Map<string, number>()
  for (const row of rows) {
    const key = keyFor(row)
    const { kind, label } = row.target
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1)
    const group = targets.get(key)
    if (group) group.count++
    else {
      targets.set(key, { row, count: 1 })
      names.set(label, (names.get(label) ?? 0) + 1)
    }
  }
  return { targets, kinds, names, total: rows.length }
}

function moveTarget(event: KeyboardEvent<HTMLDivElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || isImeOwnedKeyboardEvent(event)) return
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
  const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
  const position = buttons.findIndex((button) => button === event.target)
  if (position < 0) return
  event.preventDefault()
  const index =
    event.key === 'End'
      ? buttons.length - 1
      : event.key === 'Home'
        ? 0
        : position + (event.key === 'ArrowDown' ? 1 : -1)
  buttons[index]?.focus()
}

export const Targets = memo(function Targets({
  index,
  selected,
  onSelect,
  display,
  partial,
  hosts,
  renderTarget,
}: {
  renderTarget: AutomationWorkbenchProps['renderTarget']
  index: ReturnType<typeof targetIndex>
  selected: string
  onSelect(key: string): void
  display: Display
  partial: boolean
  hosts: ReadonlyMap<string, string>
}) {
  const { t } = display
  const labels = { agent: 'Agent', mote: 'Mote', thread: 'Thread', legacy: t('Original target', '原目标') }
  const title = t('Delivery target', '生效对象')
  const menu = useRef<HTMLSelectElement>(null)
  useEffect(() => {
    const select = menu.current
    const owner = select?.ownerDocument.defaultView
    if (!select || !owner?.CSS?.supports('selector(select:open)')) return
    const keepEscapeInPicker = (event: WindowEventMap['keydown']) => {
      if (event.key !== 'Escape' || isImeOwnedKeyboardEvent(event)) return
      if (event.composedPath().includes(select) && select.matches(':open')) event.stopPropagation()
    }
    owner.addEventListener('keydown', keepEscapeInPicker, true)
    return () => owner.removeEventListener('keydown', keepEscapeInPicker, true)
  }, [])
  const entries: TargetEntry[] = [
    {
      key: '',
      label: t('All targets', '全部对象'),
      count: index.total,
      level: 'all',
      icon: 'object.automation' as const,
    },
  ]
  for (const kind of Object.keys(icons) as Kind[]) {
    const count = index.kinds.get(kind)
    if (!count) continue
    entries.push({ key: kind, label: labels[kind], count, level: 'kind', icon: icons[kind] })
    for (const [key, { row, count }] of index.targets) {
      if (row.target.kind !== kind) continue
      const hostId = row.targetHostId ?? row.ref.hostId
      const name = row.target.label
      const detail = [hosts.get(hostId) ?? hostId, row.target.id === name ? undefined : row.target.id]
        .filter(Boolean)
        .join(' · ')
      const repeated = index.names.get(name)! > 1
      entries.push({
        key, row, count, level: 'item', icon: icons[kind],
        label: repeated ? name + ' · ' + detail : name,
        ...(!repeated && { detail }),
      })
    }
  }
  if (selected && !entries.some((e) => e.key === selected))
    entries.push({
      key: selected,
      label: t('Target unavailable', '对象暂不可用'),
      count: 0,
      level: 'item',
      icon: 'object.automation',
    })
  return (
    <>
      <aside className="aw-targets" aria-label={title}>
        <div
          className="aw-directory"
          role="toolbar"
          aria-orientation="vertical"
          aria-label={title}
          onKeyDown={moveTarget}
        >
          {entries.map(({ key, label, level, count, icon, row, detail }) => (
            <button
              type="button"
              key={key}
              data-level={level}
              tabIndex={key === selected ? 0 : -1}
              aria-pressed={key === selected}
              onClick={() => onSelect(key)}
              title={detail ? label + ' · ' + detail : label}
            >
              {(row && renderTarget?.(row)) ?? (
                <>
                  {level !== 'kind' && <Icon name={icon} size={15} />}
                  <span>{label}</span>
                </>
              )}
              <small>{count}</small>
            </button>
          ))}
          {partial && <small>{t('Counts in loaded range', '仅统计已读范围')}</small>}
        </div>
      </aside>
      <select
        ref={menu}
        className="aw-target-menu"
        aria-label={title}
        value={selected}
        onChange={(event) => onSelect(event.currentTarget.value)}
      >
        {entries.map(({ key, label, count, detail }) => (
          <option value={key} key={key} title={detail}>
            {label} · {count}
          </option>
        ))}
      </select>
    </>
  )
})
