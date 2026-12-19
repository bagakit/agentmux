import { useEffect, useState } from 'react'
import type { ContextSubscription } from '@agentmux/core'
import { api } from '../../../lib/api'
import { sourceKey } from '../../../lib/context-source'
import { forSelected, readSelected } from './selected-sources'

// Private labels are optional presentation data. Keep them out of grants and
// never delay a grant action while looking up a name on the local Host.
export function useSourceNames(key: string | undefined, subscriptions: ContextSubscription[] | undefined) {
  const [result, show] = useState(new Map<string, string>())
  const keys = JSON.stringify(subscriptions?.map(item => sourceKey(item.source)))
  useEffect(() => {
    if (!key || !subscriptions?.length) return
    const sources = new Map(subscriptions.map(({ source }) => [sourceKey(source), source]))
    return readSelected(new Set(sources.keys()), false, async (current, changed) => {
      const labels = new Map<string, string | undefined>()
      let missing = [...(changed ?? sources.keys())]
      // The first page serves most initial labels in one call. A rename already
      // identifies its exact source and never needs a directory scan.
      if (!changed && sources.size > 1) {
        const page = await api.userContext.call('context.sources', {}).catch(() => undefined)
        if (!page || !current()) return
        for (const row of page.sources) labels.set(sourceKey(row.source), row.displayName)
        missing = page.next ? missing.filter(id => !labels.has(id)) : []
      }
      await forSelected(missing, async id => {
        if (!current()) return
        const page = await api.userContext.call('context.sources', { source: sources.get(id)! }).catch(() => undefined)
        if (page) labels.set(id, page.sources.find(row => sourceKey(row.source) === id)?.displayName)
      })
      if (current()) show(previous => {
        const next = changed ? new Map(previous) : new Map<string, string>()
        for (const [id, name] of labels) {
          if (name && sources.has(id)) next.set(id, name)
          else next.delete(id)
        }
        return next
      })
    })
  }, [key, keys])
  return result
}
