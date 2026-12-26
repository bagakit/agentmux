import { useEffect, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ContextSource, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import { isTransientContextError, readContext } from '../../../lib/context-observation'
import { invalidRequest, sourceKey } from '../../../lib/context-source'
import { api } from '../../../lib/api'

type ReadMethod = 'context.events' | 'context.read' | 'context.connectors' | 'context.accounts' | 'context.discover' | 'context.sources' | 'context.history' | 'context.item' | 'context.versions'

export function readContextPage<M extends ReadMethod>(method: M, input: UserContextParamsMap[M], current: () => boolean): Promise<UserContextResultMap[M]> {
  return api.userContext.call(method, input).catch(error => {
    // An older directory reader may reject the projection. Keep the exact filter and cursor.
    if (!invalidRequest(error) || !current()) throw error
    if (method === 'context.item' && 'presentation' in input) {
      if (input.presentation === 'identified') return readContextPage(method, { ...input, presentation:'expanded' }, current)
      if (input.presentation === 'expanded') return readContextPage(method, { ...input, presentation:true }, current)
      const { presentation: _, ...original } = input
      return api.userContext.call(method, original as UserContextParamsMap[M])
    }
    if (method === 'context.connectors' && 'acceptCapabilities' in input) return api.userContext.call(method, {} as UserContextParamsMap[M])
    if (method === 'context.sources' && 'includeCheckStatus' in input) {
      // A Host can support automatic checks before it can report their progress.
      const { includeCheckStatus, ...original } = input
      return readContextPage(method, original as UserContextParamsMap[M], current)
    }
    if (method !== 'context.sources' || !('includeCapabilities' in input)) throw error
    const { acceptCapabilities, includeCapabilities, ...original } = input
    return api.userContext.call(method, original as UserContextParamsMap[M])
  })
}

/** Retire late replies when leaving a page or choosing another source, filter or record. */
// Subscription inventory has delivery revisions and is read through useDeliveryPage.
export function useContextRead<M extends ReadMethod>(
  active: boolean, method: M, input: UserContextParamsMap[M] | undefined,
  options?: { refreshKey?: number; source?: ContextSource }
) {
  const [revision, refresh] = useState(0)
  const [result, setResult] = useState<{ key: string; page?: UserContextResultMap[M]; error?: string }>()
  const watch = options?.source && sourceKey(options.source)
  const history = method === 'context.history'
  // Retrying a local history page does not change the reading position.
  const key = JSON.stringify([method, input, history ? undefined : revision, options?.refreshKey, watch])
  useEffect(() => {
    if (!input) { setResult(undefined); return }
    if (!active) return
    if (!history) setResult(undefined)
    const saved = method === 'context.read' || method === 'context.sources' || method === 'context.history' || method === 'context.item' || method === 'context.versions'
    const directory = method === 'context.sources' && !('source' in input && input.source)
    let source = 'source' in input && input.source ? sourceKey(input.source) : watch
    return readContext(saved || method === 'context.events' ? change => {
      // An explicit cursor, including zero, is independent of the reviewed position.
      if (change.kind === 'review') return method === 'context.events' && 'subscriptionId' in input &&
        input.subscriptionId === change.subscriptionId && !('after' in input)
      if (change.kind === 'subscription' && 'subscriptionId' in input) return input.subscriptionId === change.subscriptionId
      if (directory && change.kind === 'collection') return sourceKey(change.source)
      if (source && source !== sourceKey(change.source)) return false
      return change.kind === 'collection' || (change.kind === 'source' && saved) ||
        (change.kind === 'activity' && method === 'context.history' && 'recent' in input && input.recent === true)
    } : undefined, async current => {
      try {
        const page = await readContextPage(method, input, current)
        if (!current(directory && 'sources' in page ? page.sources.map(row => sourceKey(row.source)) : undefined)) return
        if ('subscription' in page) source = sourceKey(page.subscription.source)
        setResult({ key, page })
      } catch (error) {
        if (!current()) return
        const retain = (directory || history) && isTransientContextError(error)
        setResult(previous => ({
          ...(retain && previous?.key === key && { page: previous.page }),
          key, error: presentError(error)
        }))
      }
    }, method === 'context.versions' ? () => setResult(undefined) : undefined)
  }, [active, key, revision])
  function update(transform: (page: UserContextResultMap[M]) => UserContextResultMap[M]) {
    setResult(current => current?.key === key && current.page ? { key, page: transform(current.page) } : current)
  }
  return { update, ...(result?.key === key ? result : undefined), reload: () => refresh(n => n + 1) }
}
