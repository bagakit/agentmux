import type { ReactNode } from 'react'
import type { AgentPresentationNameSource } from '@agentmux/client-ui/display-name'

/** The content layout of a Focus list row. Callers own identity, selection and facts. */
export function FocusListLine({ identity, mark, title, agentTitleSource, supporting, notice, trailing }: {
  identity: ReactNode; mark?: ReactNode; title: ReactNode; agentTitleSource?: AgentPresentationNameSource | '' | undefined; supporting?: ReactNode; trailing?: ReactNode
  notice?: ReactNode
}) {
  const metadata = <span className="focus-task-list__trailing">{trailing}</span>
  return <span className="focus-task-list__line">
    {identity}
    <span className="focus-task-list__mark">{mark}</span>
    <span className="focus-task-list__copy"><strong className="focus-task-list__title" data-agent-title-source={agentTitleSource}>{title}</strong>{supporting}</span>
    {notice ? <span className="focus-task-list__metadata">{notice}{metadata}</span> : metadata}
  </span>
}
