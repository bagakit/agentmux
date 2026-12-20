import { Fragment, memo, useId, useRef, useState, type KeyboardEvent } from 'react'
import { isImeOwnedKeyboardEvent } from '../lib/ime-keyboard-event.js'
import type { Row } from '@agentmux/automation'
import { SemanticIcon as Icon } from '../theme/semantic-icon.js'
import type { AutomationWorkbenchProps } from './index.js'
import type { FilterKeys } from './filters.js'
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
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-level]'))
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
  renderTargetAction,
}: {
  renderTargetAction: AutomationWorkbenchProps['renderTargetAction']
  renderTarget: AutomationWorkbenchProps['renderTarget']
  index: ReturnType<typeof targetIndex>
  selected: FilterKeys
  onSelect(key: string, multiple: boolean): void
  display: Display
  partial: boolean
  hosts: ReadonlyMap<string, string>
}) {
  const { t } = display
  const labels = { agent: 'Agent', mote: 'Mote', thread: 'Thread', legacy: t('Original target', '原目标') }
  const title = t('Delivery target', '生效对象')
  const menu = useRef<HTMLButtonElement>(null)
  const [expanded, expand] = useState(false)
  const [multiple, setMultiple] = useState(false)
  const panel = useId()
  function collapse() {
    expand(false)
    menu.current?.focus({ preventScroll: true })
  }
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
  for (const key of selected.keys()) {
    if (index.targets.has(key) || index.kinds.has(key as Kind)) continue
    entries.push({
      key,
      label: t('Target unavailable', '对象暂不可用'),
      count: 0,
      level: 'item',
      icon: 'object.automation',
    })
  }
  const first = selected.keys().next().value ?? ''
  const chosen = entries.find(entry => entry.key === first)!
  return (
    <aside className="aw-targets" aria-label={title} data-expanded={expanded} data-automation-back={expanded || undefined}
      onBlur={event => {
        const next = event.relatedTarget as HTMLElement | null
        if (expanded && next?.closest?.('.aw-board') && !event.currentTarget.contains(next)) expand(false)
      }}
      onKeyDown={event => {
        if (expanded && event.key === 'Escape' && !isImeOwnedKeyboardEvent(event)) {
          event.preventDefault()
          event.stopPropagation()
          collapse()
        }
      }}>
      <button type="button" className="aw-target-menu" aria-label={title} aria-expanded={expanded}
        aria-controls={panel} ref={menu} onClick={() => expand(!expanded)}>
        <span>{chosen.label}</span>
        <small>{selected.size > 1 ? '+' + (selected.size - 1) : chosen.count}</small>
        <Icon name="navigation.down" size={14} />
      </button>
      <div className="aw-target-panel" id={panel}>
        <div className="aw-target-tools">
          <span>{selected.size ? selected.size + t(' selected', ' 项已选') : title}</span>
          <button type="button" className="aw-multi-toggle" aria-pressed={multiple} onClick={() => setMultiple(!multiple)}>
            <Icon name="object.criteria" size={14} />{t('Multi-select', '多选')}
          </button>
        </div>
        <div className="aw-directory" role="toolbar" aria-orientation="vertical" aria-label={title} onKeyDown={moveTarget}>
          {entries.map(({ key, label, level, count, icon, row, detail }) => {
            const pressed = key ? selected.has(key) : !selected.size
            const filter = <button type="button" key={key} data-level={level} tabIndex={key === first ? 0 : -1}
              aria-pressed={pressed} title={detail ? label + ' · ' + detail : label}
              onClick={event => {
                const extend = multiple || event.metaKey || event.ctrlKey
                onSelect(key, extend)
                if (expanded && !extend) collapse()
              }}>
              {(row && renderTarget?.(row)) ?? <>
                {level !== 'kind' && <Icon name={icon} size={15} />}
                <span>{label}</span>
              </>}
              <small>{count}</small>
              {multiple && key && <span className="aw-target-mark" aria-hidden="true">
                {pressed && <Icon name="status.selected" size={12} />}
              </span>}
            </button>
            return <Fragment key={key}>{(row && renderTargetAction?.(row, filter)) ?? filter}</Fragment>
          })}
          {partial && <small>{t('Counts in loaded range', '仅统计已读范围')}</small>}
        </div>
      </div>
    </aside>
  )
})
