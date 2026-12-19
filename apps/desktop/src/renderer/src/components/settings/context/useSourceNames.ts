import { useEffect, useState } from 'react'
import type { ContextSubscription } from '@agentmux/core'
import { api } from '../../../lib/api'
import { readContext } from '../../../lib/context-observation'
import { sourceKey } from '../../../lib/context-source'
import { forSelected, readSavedSource } from './selected-sources'

// Private labels are optional presentation data. Keep them out of grants and
// never delay a grant action while looking up a name on the local Host.
export function useSourceNames(key: string | undefined, subscriptions: ContextSubscription[] | undefined) {
  const [result, show] = useState(new Map<string, string>())
  const keys = JSON.stringify(subscriptions?.map(item => sourceKey(item.source)))
  useEffect(() => {
    if (!key || !subscriptions?.length) return
    const rows = subscriptions
    const sources = new Set(rows.map(row => sourceKey(row.source)))
    return readContext(change => change.kind === 'source' && sources.has(sourceKey(change.source)), async current => {
      // Keep the previous labels until the replacement is complete. A label
      // belongs to the original account and conversation, never to a row index.
      const page = await api.userContext.call('context.sources', rows.length === 1 ? { source: rows[0]!.source } : {}).catch(() => undefined)
      if (!current() || !page) return
      const names = new Map<string, string>()
      for (const item of page.sources) if (item.displayName) names.set(sourceKey(item.source), item.displayName)
      if (page.next) {
        const listed = new Set(page.sources.map(item => sourceKey(item.source)))
        await forSelected(rows.filter(row => !listed.has(sourceKey(row.source))), async ({ source }) => {
          if (!current()) return
          const item = await readSavedSource(source).catch(() => undefined)
          if (item?.displayName) names.set(sourceKey(source), item.displayName)
        })
      }
      if (current()) show(names)
    })
  }, [key, keys])
  return result
}
