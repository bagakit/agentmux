import type { ComponentPropsWithoutRef, ReactNode } from 'react'
import { SemanticIcon } from '../theme/semantic-icon.js'

/** The caller supplies the authorized title and the meaning of the time. No schedule reads or actions here. */
export function ScheduleListItem({
  when,
  heading,
  description,
  trailing,
  ...button
}: Omit<ComponentPropsWithoutRef<'button'>, 'children'> & {
  when: ReactNode
  heading: ReactNode
  description: ReactNode
  trailing?: ReactNode
}) {
  return (
    <button type="button" {...button}>
      {when}
      <span className="schedule-item-copy">
        <strong>{heading}</strong>
        <small>{description}</small>
      </span>
      {trailing}
      <SemanticIcon name="navigation.next" size={14} aria-hidden />
    </button>
  )
}
