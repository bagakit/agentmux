import { useCallback, useEffect, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'

type Directory<T> = { rows: T[]; issue?: string | undefined }
type Observation<T> = Directory<T> & { scope: string; pending: boolean }

/** The key is the full source identity. Filtering the same open directory never starts another read. */
export function useComposerDirectory<T>(scope: string | null, read: (signal: AbortSignal) => Promise<Directory<T>>) {
  const [current, setCurrent] = useState<Observation<T> | null>(null)
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => setAttempt(n => n + 1), [])
  useEffect(() => {
    if (!scope) { setCurrent(null); return }
    const controller = new AbortController()
    const { signal } = controller
    setCurrent(old => ({ scope, rows: old?.scope === scope ? old.rows : [], pending: true }))
    void read(signal).then(directory => {
      if (!signal.aborted) setCurrent({ ...directory, scope, pending: false })
    }, error => {
      if (!signal.aborted) setCurrent({ rows: [], scope, pending: false, issue: presentError(error) })
    })
    return () => controller.abort()
  }, [scope, attempt])
  return { result: scope && current?.scope === scope ? current : null, retry }
}
