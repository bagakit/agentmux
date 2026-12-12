import { useCallback, useEffect, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'

type Directory<T> = { rows: T[]; issue?: string | undefined }
// A fulfilled read may have no rows or report partial coverage. Neither the rows
// nor the text of an issue is evidence that this read actually succeeded.
type Observation<T> = Directory<T> & { scope: string } & (
  | { pending: true; received: false }
  | { pending: false; received: true }
  | { pending: false; received: false; issue: string }
)

/** The key is the full source identity. Filtering the same open directory never starts another read. */
export function useComposerDirectory<T>(scope: string | null, read: (signal: AbortSignal) => Promise<Directory<T>>) {
  const [current, setCurrent] = useState<Observation<T> | null>(null)
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => setAttempt(n => n + 1), [])
  useEffect(() => {
    if (!scope) { setCurrent(null); return }
    const controller = new AbortController()
    const { signal } = controller
    setCurrent(old => ({ scope, rows: old?.scope === scope ? old.rows : [], pending: true, received: false }))
    void read(signal).then(directory => {
      if (!signal.aborted) setCurrent({ ...directory, scope, pending: false, received: true })
    }, error => {
      if (!signal.aborted) setCurrent({ rows: [], scope, pending: false, received: false, issue: presentError(error) || 'The directory read failed.' })
    })
    return () => controller.abort()
  }, [scope, attempt])
  return { result: scope && current?.scope === scope ? current : null, retry }
}
