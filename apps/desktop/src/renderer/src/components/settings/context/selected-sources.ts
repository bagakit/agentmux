import type { ContextSource, HumanSource } from '@agentmux/core'
import { api } from '../../../lib/api'
import { sourceKey } from '../../../lib/context-source'

export async function readSavedSource(source: ContextSource): Promise<HumanSource> {
  const { sources } = await api.userContext.call('context.sources', { source })
  const current = sources[0]
  if (!current || sourceKey(current.source) !== sourceKey(source)) throw new Error('Saved source unavailable.')
  return current
}

// A batch is a collection of independent requests. Bound in-flight IPC without
// imposing a limit on the selection or changing the order shown to the user.
export async function forSelected<T>(entries: T[], run: (entry: T) => Promise<void>) {
  const queue = entries.values()
  await Promise.all(Array.from({ length: Math.min(4, entries.length) }, async () => {
    for (const entry of queue) await run(entry)
  }))
}
