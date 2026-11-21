import { useCallback, useRef, useState } from 'react'

type OriginalCandidate = {
  path: string
  returnFocus: HTMLElement | null
  install(): void
}

export type PendingOriginal = OriginalCandidate & { edit: number }

/** The two file hosts validate and own their own receipts. This tracks only the live editor revision and its offered replacement. */
export function useOriginalHandoff(initiallyUnsaved = false) {
  const edits = useRef(0)
  const savedEdit = useRef(initiallyUnsaved ? null : 0)
  const pending = useRef<PendingOriginal | null>(null)
  const [replacement, setReplacement] = useState<PendingOriginal | null>(null)

  const dismiss = useCallback(() => {
    if (pending.current === null) return
    pending.current = null
    setReplacement(null)
  }, [])

  function edited() {
    edits.current += 1
    dismiss()
  }

  function install(candidate: OriginalCandidate) {
    edits.current += 1
    savedEdit.current = edits.current
    candidate.install()
  }

  function offer(candidate: OriginalCandidate) {
    if (savedEdit.current === edits.current) {
      install(candidate)
      return
    }
    const requested = { ...candidate, edit: edits.current }
    pending.current = requested
    setReplacement(requested)
  }

  function replace(candidate: PendingOriginal) {
    if (pending.current !== candidate || edits.current !== candidate.edit) return
    dismiss()
    install(candidate)
  }

  function saved(edit: number, path: string, afterSave?: PendingOriginal) {
    savedEdit.current = edit
    if (!afterSave || pending.current !== afterSave || edits.current !== edit) return
    // A save to the proposed file has superseded the earlier read of that same path.
    if (path === afterSave.path) {
      dismiss()
      return
    }
    replace(afterSave)
  }

  return { edits, replacement, isSaved: edits.current === savedEdit.current, edited, offer, replace, dismiss, saved }
}
