import { useEffect, useState } from 'react'
import type { ContextSubscription } from '@agentmux/core'
import { api } from '../../../lib/api'
import { sourceKey } from '../../../lib/context-source'
import { forSelected, readSavedSource } from './selected-sources'

// Private labels are optional presentation data. Keep them out of grants and
// never delay a grant action while looking up a name on the local Host.
export function useSourceNames(key: string | undefined, subscriptions: ContextSubscription[] | undefined) {
  const [result, show] = useState<{ key: string; names: Map<string, string> }>()
  useEffect(() => {
    // Local updates to receiving and individual batch receipts do not invalidate
    // names. Refresh once when the Host returns the next inventory.
    show(undefined)
    if (!key || !subscriptions?.length) return
    let current = true
    const names = new Map<string, string>()
    async function load(key: string, rows: ContextSubscription[]) {
      const page = await api.userContext.call('context.sources', rows.length === 1 ? { source: rows[0]!.source } : {})
      if (!current) return
      for (const item of page.sources) if (item.displayName) names.set(sourceKey(item.source), item.displayName)
      show({ key, names: new Map(names) })
      if (!page.next) return
      const listed = new Set(page.sources.map(item => sourceKey(item.source)))
      await forSelected(rows.filter(row => !listed.has(sourceKey(row.source))), async ({ source }) => {
        if (!current) return
        const item = await readSavedSource(source).catch(() => undefined)
        if (current && item?.displayName) names.set(sourceKey(source), item.displayName)
      })
      if (current) show({ key, names })
    }
    void load(key, subscriptions).catch(() => { /* IDs remain available when personal sources cannot be read. */ })
    return () => { current = false }
  }, [key])
  return result && result.key === key ? result.names : new Map<string, string>()
}
