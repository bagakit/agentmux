import { createContext, useContext, useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { FOCUS_BUCKETS, focusNeutralGroupSummary, type FocusBucket, type FocusContext } from '../lib/focus-context'
import { FocusCardAge } from './FocusInteractionAge'
import { FOCUS_BUCKET_PRESENTATION, FocusGroupLabel } from './FocusContextState'
import { FocusLayoutStatusTarget } from './FocusZoneLayoutToggle'
import { FocusGroupDetails } from './FocusGroupDetails'

type Members = {
  groups: Record<FocusBucket, readonly FocusContext[]>
  changed: ReadonlySet<string>
}

// The scan owns membership and card placement. The heading only reads its enclosing scan.
export const FocusGroupMembers = createContext<Members | null>(null)

type Props = {
  name: string
  project: boolean
  active: boolean
  compact: boolean
  activityAt: number | null
  interactionAt?: number | undefined
  collectionCount?: string | undefined
  identity: ReactNode
  notice?: ReactNode
  note?: string | undefined
  actions: ReactNode
}

type Inspection = { scope: FocusBucket | 'all'; anchor: HTMLButtonElement }

export function FocusGroupHeader({ name, project, active, compact, activityAt, interactionAt, collectionCount, identity, notice, note, actions }: Props) {
  const members = useContext(FocusGroupMembers)
  const feedback = useRef<HTMLDivElement>(null)
  const [inspection, inspect] = useState<Inspection | null>(null)
  const detailsId = useId()
  const total = members ? FOCUS_BUCKETS.reduce((sum, bucket) => sum + members.groups[bucket].length, 0) : 0
  const changed = members?.changed.size ?? 0
  const summary = collectionCount ?? `All tasks · ${total}`
  const changeLabel = changed ? `Changed state this visit and not opened since · ${changed}` : undefined
  const preview = !note && compact ? members?.groups.attention[0]?.name : undefined
  const open = active && inspection && members && (inspection.scope === 'all' || members.groups[inspection.scope].length) ? inspection : null
  useEffect(() => { if (inspection && !open) inspect(null) }, [inspection, open])

  function trigger(scope: Inspection['scope']) {
    const expanded = open?.scope === scope
    return {
      'aria-haspopup': 'dialog' as const, 'aria-expanded': expanded, 'aria-controls': expanded ? detailsId : undefined,
      onClick: (event: MouseEvent<HTMLButtonElement>) => inspect(expanded ? null : { scope, anchor: event.currentTarget })
    }
  }

  return <FocusLayoutStatusTarget.Provider value={feedback}>
    <header className="focus-project-lanes__title">
      <div className={project ? 'focus-project-frame__heading focus-project-lanes__heading' : 'focus-project-lanes__heading'}>
        {identity}
        {members ? <button type="button" {...trigger('all')} className="focus-group-total" data-changed-count={changed || undefined}
          title={changeLabel ? `${summary} · ${changeLabel}` : summary} aria-label={summary} aria-description={changeLabel}>
          {collectionCount ? <span className="focus-project-lanes__collection-count">{collectionCount}</span> : <SemanticIcon name="object.team" size={12} />}
          <span className="focus-group-total__number">{total > 99 ? '99+' : total}</span>
          {changed ? <span aria-hidden="true" className="focus-context__group-change" /> : null}
        </button> : null}
        {notice}
        {note ? <span className="focus-project-lanes__personal-note" data-focus-project-note="" title={note}>{note}</span>
          : preview ? <span className="focus-group-preview" title={preview}>{preview}</span> : null}
        {members ? <div className="focus-project-lanes__status-rail" role="group" aria-label="Context states">
          {FOCUS_BUCKETS.map(bucket => {
            const rows = members.groups[bucket]
            if (!rows.length) return null
            const meta = FOCUS_BUCKET_PRESENTATION[bucket]
            const neutral = bucket === 'idle' ? focusNeutralGroupSummary(rows) : null
            const detail = neutral?.detail ?? `${meta.label} · ${rows.length}`
            return <button key={bucket} type="button" {...trigger(bucket)} data-bucket={bucket}
              className="focus-group-count" title={detail} aria-label={detail}>
              <FocusGroupLabel icon={meta.icon} label={neutral?.label ?? meta.label} count={rows.length} />
            </button>
          })}
        </div> : null}
        <span className="focus-project-lanes__activity">
          {activityAt === null && interactionAt === undefined
            ? <span title="Last activity time unknown" aria-label="Last activity time unknown"><SemanticIcon name="object.history" size={12} /><span>Activity unknown</span></span>
            : <FocusCardAge activityAt={activityAt} interactionAt={interactionAt} active={active} />}
        </span>
        {actions}
      </div>
    </header>
    <div ref={feedback} />
    {members && open ? <FocusGroupDetails id={detailsId} name={name} groups={members.groups} changed={members.changed}
      changeLabel={changeLabel} scope={open.scope} anchor={open.anchor} onDismiss={() => inspect(null)} /> : null}
  </FocusLayoutStatusTarget.Provider>
}
