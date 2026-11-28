import { useRef } from 'react'
import { SemanticIcon, semanticIconComponent, type SemanticIconComponent } from '@agentmux/client-ui/icons'
import { FocusStateMark } from '@agentmux/client-ui/components/FocusStateMark'
import { focusRecoveryLabel } from '@agentmux/client-ui/agent-presentation'
import { focusStateMarkKind } from '@agentmux/client-ui/focus-state-mark'
import { useVisibleWork } from '@agentmux/client-ui/use-visible-work'
import type { FocusBucket, FocusContext } from '../lib/focus-context'
import { useWorkbenchNameTooltip, useWorkbenchTooltipFocus } from './WorkbenchNameTooltip'

const ThemeStatusWorkingIcon = semanticIconComponent('status.working')
const ThemeStatusCompletedIcon = semanticIconComponent('status.completed')


/** Group headings describe a Focus scope, never an individual Agent state. */
export const FOCUS_BUCKET_PRESENTATION: Record<FocusBucket, { label: string; icon: SemanticIconComponent }> = {
  attention: { label: 'Attention', icon: semanticIconComponent('object.inbox') },
  working: { label: 'Working', icon: ThemeStatusWorkingIcon },
  results: { label: 'Results', icon: ThemeStatusCompletedIcon },
  idle: { label: 'Idle / Unknown', icon: semanticIconComponent('status.neutral') }
}

export function FocusGroupLabel({ icon: Icon, label, count }: { icon: SemanticIconComponent; label: string; count: number }) {
  return <span className="focus-context-group__bucket"><Icon size={12} aria-hidden="true" /><strong>{label}</strong>
    <span className="focus-context-group__count" aria-hidden="true">{count > 99 ? '99+' : count}</span>
  </span>
}

/** Shapes express the original Focus owner facts; both clients share the rendering. */
export function FocusContextStateMark({ context, animate = false }: { context: FocusContext; animate?: boolean }) {
  const kind = focusStateMarkKind(context)
  return animate && kind === 'working' && context.activitySemantic === 'active'
    ? <FocusWorkingMark /> : <FocusStateMark kind={kind} presenceUnknown={context.runUnobserved} />
}

export function FocusContextStatus({ context, presentation = 'scan-card', animate = false, opacity }: {
  context: FocusContext; presentation?: 'row' | 'card' | 'scan-card'; animate?: boolean; opacity?: number | undefined
}) {
  const observation = context.detailKind === 'observation'
  const scan = presentation === 'scan-card'
  const sourceIssue = scan ? context.sourceIssueLabel ?? (context.access?.issue ? 'Source unconfirmed' : undefined) : undefined
  const label = sourceIssue ?? (presentation === 'row' && observation ? context.detail : context.stateLabel)
  const hint = context.detailKind === 'service' || observation ? context.detail : context.stateLabel
  return <span className="focus-context__state" style={opacity === undefined ? undefined : { opacity }}
    title={hint} aria-hidden={!observation || undefined}>
    <FocusContextStateMark context={context} animate={animate} />
    <small>{label}</small>
    {!scan ? <FocusRecoveryMark context={context} /> : null}
  </span>
}

export function FocusRecoveryMark({ context }: { context: FocusContext }) {
  if (context.recovery === 'pending') return <PendingResumeMark context={context} />
  return context.recovery ? <span className="focus-recovery-mark" data-recovery={context.recovery}
    title={context.recoveryDetail ?? focusRecoveryLabel[context.recovery]}>{focusRecoveryLabel[context.recovery]}</span> : null
}

function PendingResumeMark({ context }: { context: FocusContext }) {
  const mark = useRef<HTMLSpanElement>(null)
  const tooltip = useWorkbenchNameTooltip(focusRecoveryLabel.pending, context.recoveryDetail, false,
    { placement: 'bottom-end', className: 'focus-recovery-tooltip' })
  useWorkbenchTooltipFocus(mark, tooltip, false, context.id)
  return <>
    <span ref={mark} className="focus-recovery-mark" data-recovery="pending" {...tooltip.props}>
      <SemanticIcon name="object.session-recovery" size={14} aria-hidden="true" />
    </span>
    {tooltip.content}
  </>
}

function FocusWorkingMark() {
  const { ref, visible } = useVisibleWork<HTMLSpanElement>()
  return <span ref={ref} className="focus-state-mark" data-focus-state-icon="working" aria-hidden="true">
    <SemanticIcon name="status.working" size={12} strokeWidth={1.8} animation={visible ? 'work' : 'none'} />
  </span>
}
