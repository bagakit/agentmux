import { goalText } from '../lib/goal-text'
import { useState, type ReactNode } from 'react'
import { AgentMarkdown } from '@agentmux/client-ui/components/AgentMarkdown'
import { SegmentedControl } from '@agentmux/client-ui/components/SegmentedControl'

const views = [
  { value: 'preview', get label() { return goalText('Preview', '预览') } },
  { value: 'source', get label() { return goalText('Source', '原文') } },
  { value: 'execution', get label() { return goalText('Execution details', '执行详情') } }
] as const

/** All views read the same saved operation. Only parse a request when someone opens it. */
export function GoalRequestReader({ text, unavailable, details, children }: {
  text?: string | undefined; unavailable?: string | undefined; details: ReactNode; children?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<typeof views[number]['value']>('preview')
  return <details className="goal-delegation__source goal-request-reader" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{goalText('Original request', '原请求')}</summary>
    {open ? <div className="goal-request-reader__surface">
      {text !== undefined ? <SegmentedControl aria-label={goalText('Request view', '请求视图')} className="goal-request-reader__switch" options={views} value={view} onValueChange={setView} /> : null}
      {text === undefined ? <p className="goals-muted">{unavailable}</p> : null}
      {text === undefined || view === 'execution' ? <div className="goal-request-reader__details">{details}</div>
        : view === 'source' ? <pre className="goal-request-reader__raw">{text}</pre>
        : <AgentMarkdown content={text} documentMode readOnly className="goal-request-reader__document" />}
      {children}
    </div> : null}
  </details>
}
