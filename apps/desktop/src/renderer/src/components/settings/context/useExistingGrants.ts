import { forSelected } from './selected-sources'
import { useLayoutEffect, useRef, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ContextSource, ContextSubscription, UserContextResultMap } from '@agentmux/core'
import { sameMotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { api } from '../../../lib/api'
import type { GrantLookup } from './grantPolicy'
import { sourceKey } from '../../../lib/context-source'
import type { Home } from './LocalMotePane'

type Page = ContextSubscription[] | undefined

// Absence is conclusive only on a complete page or at the end of this source's
// sharing history. Never reuse another page's negative observation on refresh.
export function useExistingGrants(home: Home, sources: readonly ContextSource[], subscriptions: Page, paginated: boolean, error: string | undefined, typing = false) {
  const checked = useRef<readonly ContextSource[]>(undefined)
  const [extra, setExtra] = useState<{ membership: string; sources: readonly ContextSource[]; results: Map<string, GrantLookup> }>()
  const known = new Map<string, ContextSubscription>()
  for (const item of subscriptions ?? []) if (item.active) known.set(sourceKey(item.source), item)
  // Progress on an already listed grant does not change which off-page
  // sources still need checking. A retired confirmation clears the lookup.
  const membership = subscriptions && paginated
    ? JSON.stringify([home.target, [...known.keys()]]) : undefined
  useLayoutEffect(() => {
    if (!membership) {
      setExtra(undefined)
      return
    }
    let active = true
    const results = new Map<string, GrantLookup>()
    const report = (key: string, result: GrantLookup) => {
      results.set(key, result)
      setExtra({ membership, sources, results: new Map(results) })
    }
    const missing = sources.filter(source => !known.has(sourceKey(source)))
    if (!missing.length) return
    function check() {
      checked.current = sources
      void forSelected(missing, lookup)
    }
    async function lookup(source: ContextSource) {
      const key = sourceKey(source)
      try {
        let after: string | null = null
        while (active) {
          const page: UserContextResultMap['context.sharing'] = await api.userContext.call('context.sharing',
            { source, ...(after && { after }) })
          if (!active) return
          const match = page.items.find(({ subscription }) => subscription.active &&
            sourceKey(subscription.source) === key && sameMotePreferencesTarget(subscription.target, home.target))
          if (match || !page.next) {
            report(key, { item: match?.subscription ?? null })
            return
          }
          if (page.next === after) throw new Error('The sharing list could not advance.')
          after = page.next
        }
      } catch (cause) { if (active) report(key, { error: presentError(cause) }) }
    }
    // Only free text can produce multiple valid prefixes. A changed selection
    // invalidates the previous lookup immediately, before the next read starts.
    let timer: ReturnType<typeof setTimeout> | undefined
    if (typing && checked.current !== sources) timer = setTimeout(check, 250)
    else check()
    return () => { active = false; clearTimeout(timer) }
  }, [membership, sources, typing])
  return (key: string): GrantLookup | undefined => {
    if (!subscriptions) return error ? { error } : undefined
    const item = known.get(key)
    if (item || !paginated) return { item: item ?? null }
    return extra && extra.membership === membership && extra.sources === sources ? extra.results.get(key) : undefined
  }
}
