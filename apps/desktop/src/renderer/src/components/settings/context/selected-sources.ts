import type { ContextSource } from '@agentmux/core'
import { readContext } from '../../../lib/context-observation'
import { readContextPage } from './useContextRead'
import { sourceKey } from '../../../lib/context-source'

// Only pinned source rows need timing capabilities. Grant previews keep the basic read.
export async function readSavedSource(source: ContextSource, timingReader?: () => boolean) {
  const { sources } = await readContextPage('context.sources', {
    source, ...(timingReader && { includeCapabilities: true, includeCheckStatus: true, acceptCapabilities: ['scheduled-history', 'media-archive'] })
  }, timingReader ?? (() => true))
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

// No keys on entry or reconnect means the entire selection needs confirmation.
// Take the pending keys before reading so changes during the read survive it.
export function readSelected(keys: ReadonlySet<string>, includeCollection: boolean,
  load: (current: () => boolean, changed?: ReadonlySet<string>) => Promise<void>) {
  let pending = new Set<string>()
  return readContext(change => {
    if (change.kind !== 'source' && !(includeCollection && change.kind === 'collection')) return false
    const key = sourceKey(change.source)
    if (!keys.has(key)) return false
    pending.add(key)
    return true
  }, async (current, full) => {
    const batch = pending
    pending = new Set()
    await load(current, full ? undefined : batch)
    if (!current()) for (const key of batch) pending.add(key)
  })
}
