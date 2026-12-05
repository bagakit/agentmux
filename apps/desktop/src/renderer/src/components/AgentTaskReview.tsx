import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { Textarea } from '@agentmux/client-ui/input'
import { Button } from '@agentmux/client-ui/components/Button'
import type { AgentDeriveTargetKind } from '@agentmux/core/agent-derived-actions'
import { DerivedActionPage, restoreDerivedFocus } from './DerivedActionPage'
import { DeriveRecipientModes } from './DeriveRecipientModes'
import './agent-task-review.css'

export type AgentTaskReview = {
  actionId: string | null
  sourceName: string
  trigger: HTMLElement | null
  edit: boolean
  open(id: string, edit?: boolean): void
  close(): void
  present(page: ReactNode): ReactNode
}

export function AgentTaskReviewPage({ review, count, action, busy, targets, selected, onSelect, instruction, onEdit,
  onSubmit, retained, recipient, children }: {
  review: AgentTaskReview; count: number; action: string; busy: boolean
  targets: readonly AgentDeriveTargetKind[]; selected: AgentDeriveTargetKind; onSelect(target: AgentDeriveTargetKind): void
  instruction: string; onEdit(prompt: string): void; onSubmit?: ((button: HTMLButtonElement) => void) | undefined
  retained: boolean; recipient: ReactNode; children: ReactNode
}) {
  const surface = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const { trigger, edit } = review
  useLayoutEffect(() => {
    const node = surface.current
    if (edit) editor.current?.focus()
    else heading.current?.focus({ preventScroll: true })
    return () => { if (node) restoreDerivedFocus(node, trigger) }
  }, [trigger, edit])
  return <DerivedActionPage surfaceRef={surface} active className="session-takeover--handoff agent-task-review"
    aria-label={`Derive · ${action}`} aria-busy={busy} data-derived-action={review.actionId} closeLabel="Cancel Derive" onClose={review.close}
    heading={<><h2 ref={heading} tabIndex={-1}>{action}</h2><p>{review.sourceName} · {count === 1 ? '1 Agent' : `${count} Agents`}</p></>}>
    <div className="session-takeover__body agent-task-review__body" data-mote-task-action="" aria-busy={busy || undefined}>
      <div className="derive-recipient">
        <DeriveRecipientModes targets={targets} selected={selected} disabled={busy} onChange={onSelect} />
        <div className="derive-recipient__existing">{recipient}</div>
      </div>
      <label className="agent-task-review__instruction">Instruction
        <Textarea ref={editor} aria-label={`Task prompt · ${action}`} value={instruction} readOnly={busy || retained} onChange={event => onEdit(event.currentTarget.value)} />
      </label>
      {children}
      <div className="derive-recipient__actions">
        <Button type="button" variant="primary" data-task-confirm="" disabled={!onSubmit || busy || !instruction.trim()}
          onClick={event => onSubmit?.(event.currentTarget)}>{retained ? selected === 'new-agent' ? 'Open original Launcher' : 'Open original task' : selected === 'new-agent' ? 'Prepare task' : 'Send task'}</Button>
      </div>
    </div>
  </DerivedActionPage>
}
