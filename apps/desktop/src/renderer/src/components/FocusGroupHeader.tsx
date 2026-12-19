import { createContext, useContext, useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { FOCUS_BUCKETS, focusNeutralGroupSummary, type FocusBucket, type FocusContext } from '../lib/focus-context'
import { FocusGroupAge } from './FocusInteractionAge'
import { FOCUS_BUCKET_PRESENTATION, FocusGroupLabel } from './FocusContextState'
import { FocusLayoutStatusTarget } from './FocusZoneLayoutToggle'
import { FocusGroupDetails, FocusGroupDialog } from './FocusGroupDetails'
import type { FocusDelivery } from '../lib/focus-project-order'
import { focusTopicContextKey } from '../lib/focus-collection-lanes'
import { createFocusTimeFormatters } from '../lib/focus-timeline-ruler'
import { useAppStore } from '../store'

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
  delivery?: FocusDelivery | null | undefined
  onOpenDelivery?: ((context: FocusContext) => void) | undefined
  includesTopics?: boolean | undefined
  interactionAt?: number | undefined
  collectionCount?: string | undefined
  identity: ReactNode
  notice?: ReactNode
  note?: string | undefined
  actions: ReactNode
}

type Inspection = { scope: FocusBucket | 'all' | FocusDelivery; anchor: HTMLButtonElement }

function DeliveryMembers({ delivery, onOpen }: { delivery: FocusDelivery; onOpen(context: FocusContext): void }) {
  const zone = useAppStore(state => state.focusTimelineRuler.timeZone)
  return <>
    <p>Last delivery · {createFocusTimeFormatters(zone).detailed(delivery.at)}</p>
    {delivery.members.map(({ context, outsideFilter, topic }) => {
      const { access } = context
      const identity = access
        ? [access.identity.runtimeId ?? 'Runtime unknown', access.executionHostId, access.identity.agentSessionId]
        : [context.hostId, context.control?.agentSessionId ?? context.id]
      const detail = [topic ?? context.workspaceName, ...identity, outsideFilter && 'Outside current filters'].filter(Boolean).join(' · ')
      return <button key={focusTopicContextKey(context.hostId, context.id)} type="button" className="focus-delivery-member"
        title={`${context.name} · ${detail}`} onClick={() => onOpen(context)}>
        <strong>{context.name}</strong>
        <small>{detail}</small>
      </button>
    })}
  </>
}

export function FocusGroupHeader({ name, project, active, compact, activityAt, interactionAt, delivery, onOpenDelivery, includesTopics, collectionCount, identity, notice, note, actions }: Props) {
  const members = useContext(FocusGroupMembers)
  const feedback = useRef<HTMLDivElement>(null)
  const [inspection, inspect] = useState<Inspection | null>(null)
  const detailsId = useId()
  const total = members ? FOCUS_BUCKETS.reduce((sum, bucket) => sum + members.groups[bucket].length, 0) : 0
  const changed = members?.changed.size ?? 0
  const summary = collectionCount ?? `All tasks · ${total}`
  const changeLabel = changed ? `Changed state this visit and not opened since · ${changed}` : undefined
  const preview = !note && compact ? members?.groups.attention[0]?.name : undefined
  const open = active && inspection && members && (typeof inspection.scope === 'object'
    ? delivery && onOpenDelivery : inspection.scope === 'all' || members.groups[inspection.scope].length) ? inspection : null
  useEffect(() => { if (inspection && !open) inspect(null) }, [inspection, open])

  function trigger(scope: Inspection['scope']) {
    const expanded = typeof scope === 'object' ? typeof open?.scope === 'object' : open?.scope === scope
    return {
      'aria-haspopup': 'dialog' as const, 'aria-expanded': expanded, 'aria-controls': expanded ? detailsId : undefined,
      onClick: (event: MouseEvent<HTMLButtonElement>) => inspect(expanded ? null : { scope, anchor: event.currentTarget })
    }
  }

  const clock = <FocusGroupAge activityAt={activityAt} interactionAt={interactionAt}
    completedAt={delivery === null ? null : delivery?.at} includesTopics={includesTopics} active={active} />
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
          {members && delivery && onOpenDelivery
            ? <button type="button" {...trigger(delivery)} className="focus-group-delivery" aria-label={`Show last delivery · ${name}`}>{clock}</button>
            : clock}
        </span>
        {actions}
      </div>
    </header>
    <div ref={feedback} />
    {members && open ? <FocusGroupDialog id={detailsId} name={name} anchor={open.anchor} onDismiss={() => inspect(null)}>
      {typeof open.scope === 'object'
        ? <DeliveryMembers delivery={open.scope} onOpen={context => { inspect(null); onOpenDelivery?.(context) }} />
        : <FocusGroupDetails groups={members.groups} changed={members.changed} changeLabel={changeLabel} scope={open.scope} />}
    </FocusGroupDialog> : null}
  </FocusLayoutStatusTarget.Provider>
}
