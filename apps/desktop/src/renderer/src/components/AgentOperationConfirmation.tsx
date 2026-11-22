import { useRef, useState, type ComponentProps } from 'react'
import type { retainAgentMenuTarget } from '../lib/agent-menu-target'
import { submitSessionRestart } from '../lib/agent-operation-feedback'
import { stopSessionInBackground } from '../lib/session-stop-background'
import type { SessionStopIntent } from '../lib/session-stop-intent'
import { submitSourceWorkbenchClose, type SourceCloseOperation } from '../lib/source-workbench-close-background'
import { useAppStore } from '../store'
import { ConfirmationDialog } from './ConfirmationDialog'

export type AgentOperationSubmission =
  | { kind: 'stop'; intent: SessionStopIntent }
  | { kind: 'restart'; target: ReturnType<typeof retainAgentMenuTarget>; operationId: string }
  | { kind: 'source-close'; close: SourceCloseOperation['close'] }

type Copy = Pick<ComponentProps<typeof ConfirmationDialog>,
  'title' | 'description' | 'subject' | 'confirmLabel' | 'intent' | 'feedback'>
type Step =
  | { kind: 'review'; busy: boolean; confirmDisabled: boolean; applied?: boolean; advance(): void }
  | { kind: 'confirm'; decide(): AgentOperationSubmission | null }
type Props = Copy & {
  step: Step
  release(): undefined | ((applied: boolean) => void)
}

/** One mounted review owns one choice. Its execution and receipt live beyond the modal. */
export function AgentOperationConfirmation({ title, description, subject, confirmLabel, intent = 'danger', feedback, step, release }: Props) {
  const claimed = useRef(false)
  const [dismissed, setDismissed] = useState(false)

  function dismiss() {
    if (claimed.current) return
    claimed.current = true
    setDismissed(true)
    release()?.(step.kind === 'review' && step.applied === true)
  }

  function confirm() {
    if (claimed.current) return
    if (step.kind === 'review') {
      step.advance()
      return
    }
    const submission = step.decide()
    if (!submission) return
    claimed.current = true
    setDismissed(true)
    const complete = release()
    void submit(submission).then(applied => complete?.(applied === true), error => {
      useAppStore.getState().reportError(error)
      complete?.(false)
    })
  }

  const reviewing = step.kind === 'review'
  return dismissed ? null : <ConfirmationDialog open title={title} description={description} subject={subject}
    confirmLabel={confirmLabel} intent={intent} feedback={feedback}
    busy={reviewing && step.busy} confirmDisabled={reviewing && step.confirmDisabled} dismissWhileBusy={reviewing}
    onCancel={dismiss} onConfirm={confirm} />
}

async function submit(submission: AgentOperationSubmission): Promise<boolean | void> {
  switch (submission.kind) {
    case 'stop': return stopSessionInBackground(submission.intent)
    case 'restart': return submitSessionRestart(submission.target, submission.operationId)
    case 'source-close': return submitSourceWorkbenchClose(submission.close)
  }
}
