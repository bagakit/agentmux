import type { ReactNode } from 'react'

/** The content layout of a Focus list row. Callers own identity, selection and facts. */
export function FocusListLine({ identity, mark, title, supporting, trailing }: {
  identity: ReactNode; mark?: ReactNode; title: ReactNode; supporting?: ReactNode; trailing?: ReactNode
}) {
  return <span className="focus-task-list__line">
    {identity}
    <span className="focus-task-list__mark">{mark}</span>
    <span className="focus-task-list__copy"><strong className="focus-task-list__title">{title}</strong>{supporting}</span>
    <span className="focus-task-list__trailing">{trailing}</span>
  </span>
}
