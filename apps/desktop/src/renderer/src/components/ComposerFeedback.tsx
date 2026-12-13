import { useEffect, useRef, useState } from 'react'
import { describeError } from '@agentmux/client-ui/error-presentation'
import { presentMessageDeliveryFailure, type MessageDeliveryDiagnostic } from '@agentmux/client-ui/message-delivery-presentation'
import { MessageDeliveryFailure } from '@agentmux/client-ui/components/MessageDeliveryFailure'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { messageDeliveryDiagnostics } from '../lib/message-delivery-diagnostics'

type Action = () => void | Promise<void>
type Target = Pick<MessageDeliveryDiagnostic, 'operation'> & { canRetry?(): boolean }
type Failure = Target & { generation: number; source?: string | Action | undefined; message: string; error: unknown; retry?: (() => void) | undefined }

/** Local user actions own their feedback; delivery/Runtime facts remain with their existing owners. */
export function useComposerFeedback(scope: string) {
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const pending = useRef(new Map<string | Action, symbol>()).current
  const currentScope = useRef({ scope, generation: 0 })
  if (currentScope.current.scope !== scope) {
    pending.clear()
    currentScope.current = { scope, generation: currentScope.current.generation + 1 }
  }
  const generation = currentScope.current.generation
  const [failure, setFailure] = useState<Failure | null>(null)
  const isCurrent = () => mounted.current && currentScope.current.generation === generation
  function report(error: unknown, retry?: Action, source: string | Action | undefined = retry, target?: Target) {
    if (!isCurrent()) return
    const message = presentMessageDeliveryFailure({ error, context: 'tool', operation: target?.operation }).state
    const entry: Failure = { generation, source, message, error, ...target }
    if (retry) {
      entry.retry = () => {
        if (!isCurrent() || pending.has(source ?? retry) || target?.canRetry?.() === false) return
        void run(retry, source, target, entry)
      }
    }
    setFailure(entry)
  }
  async function run(action: Action, source: string | Action = action, target: Target = { operation: 'tool' }, prior = failure): Promise<void> {
    if (!isCurrent()) return
    // Independent actions can overlap. Only the latest invocation of this source owns its feedback.
    const attempt = Symbol()
    pending.set(source, attempt)
    try {
      await action()
      if (pending.get(source) === attempt && isCurrent() && prior?.source === source) {
        setFailure(current => current === prior ? null : current)
      }
    } catch (error) {
      if (pending.get(source) === attempt) report(error, action, source, target)
    } finally {
      if (pending.get(source) === attempt) pending.delete(source)
    }
  }
  const current = failure?.generation === generation ? failure : null
  const shown = current?.canRetry?.() === false ? { ...current, retry: undefined } : current
  return { failure: shown, isCurrent, report, run, dismiss: () => setFailure(null) }
}

// A diagnostic panel reports its own clipboard result. Reporting the failure
// through the composer again would create a second, unrelated diagnostic.
export async function copyDeliveryDiagnostic(text: string): Promise<boolean> {
  let issue: unknown
  const copied = await copyTextToClipboard(text, error => { issue = error })
  if (!copied) throw issue
  return copied
}

export function ComposerFeedback({ failure, onDismiss, compact = false }: { failure: Failure | null; onDismiss(): void; compact?: boolean }) {
  const logId = failure ? describeError(failure.error).logId : undefined
  const [log, setLog] = useState(() => logId ? messageDeliveryDiagnostics.get(logId) : undefined)
  useEffect(() => {
    const update = () => setLog(logId ? messageDeliveryDiagnostics.get(logId) : undefined)
    update()
    return messageDeliveryDiagnostics.subscribe(update)
  }, [logId])
  return failure ? <div className="composer-feedback"><MessageDeliveryFailure compact={compact} error={failure.error} operation={failure.operation} context="tool"
    logId={logId} log={log?.record.logId === logId ? log : undefined} copyText={copyDeliveryDiagnostic} onRetry={failure.retry} onDismiss={onDismiss} /></div> : null
}
