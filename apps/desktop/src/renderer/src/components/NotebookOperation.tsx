import { mintObjectId } from '@agentmux/core/object-id'
import { useRef, useState } from 'react'
import { notebookFingerprint, type NotebookChange } from '@agentmux/core/notebook-catalog'
import { changeNotebook, refreshNotebookLibrary } from '../lib/notebook-library'
import { api } from '../lib/api'
import { presentError } from '@agentmux/client-ui/error-presentation'

/** Retain the exact metadata operation until its original owner confirms the result. */
export function useNotebookOperation() {
  const held = useRef<{ operationId: string; change: NotebookChange; complete?: () => void } | null>(null)
  const running = useRef(false)
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState<string | null>(null)
  async function run(change: NotebookChange, complete?: () => void): Promise<boolean> {
    if (running.current) return false
    if (held.current && notebookFingerprint(held.current.change) !== notebookFingerprint(change)) {
      setIssue('The previous change is unconfirmed. Retry it before changing this metadata again. Your Note is kept.')
      return false
    }
    const original = held.current ?? { operationId: mintObjectId(), change, ...(complete ? { complete } : {}) }
    held.current = original
    running.current = true
    setBusy(true)
    setIssue(null)
    try {
      await changeNotebook(original.change, original.operationId)
      held.current = null
      original.complete?.()
      return true
    } catch (error) {
      if (original.change.kind === 'copy') {
        const receipt = await api.notebooks.inspectCopyOperation(original.operationId).catch(() => null)
        const code = (error as { code?: string } | null)?.code
        if (receipt?.status === 'not-applied' || !receipt && code === 'NOTEBOOK_COPY_SOURCE_CHANGED') held.current = null
        if (receipt?.status === 'registered') {
          await refreshNotebookLibrary().catch(() => {})
          held.current = null
          original.complete?.()
          return true
        }
      }
      setIssue(presentError(error))
      return false
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  return { run, busy, issue, pending: held.current, retry: () => held.current ? run(held.current.change) : Promise.resolve(false) }
}

export function NotebookOperationIssue({ operation }: { operation: ReturnType<typeof useNotebookOperation> }) {
  return operation.issue ? <div className="notebook-change-issue" role="status">{operation.issue}{operation.pending && <button className="note-text-button" disabled={operation.busy} onClick={() => void operation.retry()}>{operation.pending?.change.kind === 'copy' ? 'Check copy' : 'Retry change'}</button>}</div> : null
}
