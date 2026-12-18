import { useEffect, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import { api } from '../../../lib/api'

/** Retire late replies when leaving a page or choosing another source, filter or record. */
// Subscription inventory has delivery revisions and is read through useDeliveryPage.
export function useContextRead<M extends 'context.events' | 'context.connectors' | 'context.accounts' | 'context.discover' | 'context.sources' | 'context.history' | 'context.item'>(
  active: boolean, method: M, input: UserContextParamsMap[M], refreshKey?: number
) {
  const [revision, refresh] = useState(0)
  const [result, setResult] = useState<{ key: string; page?: UserContextResultMap[M]; error?: string }>()
  const key = JSON.stringify([method, input, revision, refreshKey])
  useEffect(() => {
    if (!active) return
    let current = true
    setResult(undefined)
    void api.userContext.call(method, input).then(
      page => { if (current) setResult({ key, page }) },
      error => { if (current) setResult({ key, error: presentError(error) }) }
    )
    return () => { current = false }
  }, [active, key])
  function update(transform: (page: UserContextResultMap[M]) => UserContextResultMap[M]) {
    setResult(current => current?.key === key && current.page ? { key, page: transform(current.page) } : current)
  }
  return { update, ...(result?.key === key ? result : undefined), reload: () => refresh(n => n + 1) }
}
