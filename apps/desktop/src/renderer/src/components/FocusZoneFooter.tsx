import type { ReactNode } from 'react'
import type { FocusTopicHeading } from '../lib/focus-collection-lanes'
import { FocusTopicLabel } from './FocusTopicLabel'

/** The scan and its static example share one quiet, original-membership footer. */
export function FocusZoneFooter({ zone, card = false, status, metadata, actions }: { zone?: FocusTopicHeading | undefined; card?: boolean; status?: ReactNode; metadata?: ReactNode; actions?: ReactNode }) {
  if (!zone && !card) return null
  return <div className="focus-zone-footer" data-focus-zone-footer={zone ? '' : undefined} data-focus-card-footer={card || undefined}
    role={zone ? 'group' : undefined} aria-label={zone ? `${zone.kind === 'worktree' ? 'Zones' : 'Topic'} · ${zone.name}` : undefined}
    title={zone ? [zone.name, zone.summary].filter(Boolean).join('\n') : undefined}>
    {status}
    {zone ? <div className="focus-zone-tags" data-focus-zone-tags="">{zone.tagContent ?? <FocusTopicLabel topic={zone} />}</div> : null}
    {metadata}
    {actions ? <span className="focus-zone-footer__actions">{actions}</span> : null}
  </div>
}
