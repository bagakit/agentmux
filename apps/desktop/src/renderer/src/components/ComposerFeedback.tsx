import { useEffect, useRef, useState } from 'react'
import { describeError, presentError } from '@agentmux/client-ui/error-presentation'
import { presentMessageDeliveryFailure } from '@agentmux/client-ui/message-delivery-presentation'
import { MessageDeliveryFailure } from '@agentmux/client-ui/components/MessageDeliveryFailure'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { messageDeliveryDiagnostics } from '../lib/message-delivery-diagnostics'

type Action = () => void | Promise<void>
type Failure = { generation: number; source: string | Action | undefined; message: string; error: unknown; retry?: () => void }

/** Local user actions own their feedback; delivery/Runtime facts remain with their existing owners. */
export function useComposerFeedback(scope: string) {
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const currentScope = useRef({ scope, generation: 0 })
  if (currentScope.current.scope !== scope) {
    currentScope.current = { scope, generation: currentScope.current.generation + 1 }
  }
  const generation = currentScope.current.generation
  const [failure, setFailure] = useState<Failure | null>(null)
  const isCurrent = () => mounted.current && currentScope.current.generation === generation
  function report(error: unknown, retry?: Action, source: string | Action | undefined = retry) {
    if (!isCurrent()) return
    const presented = presentError(error)
    const entry: Failure = { generation, source, message: presentMessageDeliveryFailure({ error, context: 'tool' }).state || presented, error }
    if (retry) entry.retry = () => { void run(retry, source, entry) }
    setFailure(entry)
  }
  async function run(action: Action, source: string | Action = action, prior = failure): Promise<void> {
    try {
      await action()
      if (isCurrent() && prior?.source === source) setFailure(current => current === prior ? null : current)
    } catch (error) { report(error, action, source) }
  }
  return { failure: failure?.generation === generation ? failure : null, isCurrent, report, run, dismiss: () => setFailure(null) }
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
  return failure ? <div className="composer-feedback"><MessageDeliveryFailure compact={compact} error={failure.error} context="tool"
    logId={logId} log={log?.record.logId === logId ? log : undefined} copyText={copyDeliveryDiagnostic} onRetry={failure.retry} onDismiss={onDismiss} /></div> : null
}
