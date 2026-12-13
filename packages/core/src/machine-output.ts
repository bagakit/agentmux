import { outputProviders, type OutputSource } from '@agentmux/providers/machine-output'
import { NativeJsonlHistoryReader } from './native-jsonl-history-reader.js'
import { selectOutputFiles, watchOutputRoot, type OutputFile } from './machine-output-sources.js'
import { OUTPUT_WINDOW_MS, outputThroughput, type MachineOutputSnapshot } from './output-throughput.js'

const TAIL_BYTES = 512 * 1024
const MAX_REPORTS = 2048

type Amount = { at: number; outputTokens: number }
type Reading = {
  file: OutputFile
  source: OutputSource
  cursor: string
  responses: Map<string, Amount>
  deltas: Amount[]
  baseline?: Amount
  uncertainAt: number
}

function expire(reading: Reading, since: number) {
  for (const [id, row] of reading.responses) if (row.at <= since) reading.responses.delete(id)
  reading.deltas = reading.deltas.filter(row => row.at > since)
}

function accept(reading: Reading, row: Record<string, unknown>, now: number) {
  const fact = reading.source.project(row)
  if (fact === undefined) return
  if (!fact || fact.at > Date.now()) { reading.uncertainAt = now; delete reading.baseline; return }
  const { responseId, at, outputTokens } = fact
  if (responseId !== undefined) {
    if (at <= now - OUTPUT_WINDOW_MS) return
    const previous = reading.responses.get(responseId)
    if (previous?.outputTokens === outputTokens) return
    if (!previous && reading.responses.size >= MAX_REPORTS) { reading.uncertainAt = now; return }
    reading.responses.set(responseId, { at, outputTokens })
    return
  }
  const previous = reading.baseline
  reading.baseline = { at, outputTokens }
  // A first counter, reset or collection gap never turns into a burst of historic output.
  if (!previous || at <= now - OUTPUT_WINDOW_MS) return
  if (outputTokens < previous.outputTokens || at < previous.at || at - previous.at > OUTPUT_WINDOW_MS ||
      reading.deltas.length >= MAX_REPORTS) { reading.uncertainAt = now; return }
  reading.deltas.push({ at, outputTokens: outputTokens - previous.outputTokens })
}

async function readFile(file: OutputFile, old: Reading | undefined, signal: AbortSignal, now: number): Promise<Reading | undefined> {
  const { dev, ino, path, size, provider } = file
  const same = old && old.file.dev === dev && old.file.ino === ino
  if (same && old.file.size === size && old.file.mtimeMs === file.mtimeMs) return old
  const append = same && old.file.size < size && size - old.file.size <= TAIL_BYTES
  const reader = await NativeJsonlHistoryReader.open({
    source: { providerId: provider.id, nativeSessionId: 'machine-output' },
    transcriptPath: path, command: '', args: [], env: {}, workspacePath: '', limit: 1, signal
  }, { startedAt: now, bytesRead: 0, maxBytes: 4 * TAIL_BYTES })
  try {
    if (reader.sourceIdentity.dev !== dev || reader.sourceIdentity.ino !== ino) return
    let reading: Reading
    if (append) {
      await reader.seekChanges(old.cursor)
      reading = { ...old, file, responses: new Map(old.responses), deltas: old.deltas.slice() }
    } else {
      const source = await provider.open(path, () => reader.readFirst())
      if (!source) return
      const clipped = await reader.seekRecentChanges(TAIL_BYTES)
      reading = { file, source, cursor: '', responses: new Map(), deltas: [], uncertainAt: clipped || old ? now : -Infinity }
    }
    expire(reading, now - OUTPUT_WINDOW_MS)
    for (let record = await reader.readNext(); record; record = await reader.readNext()) accept(reading, record.value, now)
    reading.cursor = await reader.changesCursor()
    return reading
  } finally { await reader.close() }
}

function subscription(signal: AbortSignal) {
  const roots = outputProviders.flatMap(provider =>
    provider.roots(process.env).map(root => watchOutputRoot(provider, root, signal)))
  let cache = new Map<string, Reading>()
  signal.addEventListener('abort', () => cache.clear(), { once: true })

  return async (): Promise<MachineOutputSnapshot> => {
    const now = Date.now(), since = now - OUTPUT_WINDOW_MS
    const catalogs = await Promise.all(roots.map(recent => recent(since)))
    signal.throwIfAborted()
    const selected = selectOutputFiles(catalogs)
    let partial = selected.partial
    const next = new Map<string, Reading>()
    for (const file of selected.files) {
      signal.throwIfAborted()
      let reading: Reading | undefined
      try { reading = await readFile(file, cache.get(file.path), signal, now) }
      catch { signal.throwIfAborted() }
      if (!reading) { partial = true; continue }
      next.set(file.path, reading)
    }
    signal.throwIfAborted()
    cache = next
    const observedAt = Date.now(), start = observedAt - OUTPUT_WINDOW_MS
    const owned = new Set<string>(), providers = new Set<string>()
    const events: (Amount & { source: string })[] = []
    for (const reading of next.values()) {
      const { file } = reading
      expire(reading, start)
      if (reading.uncertainAt > start) partial = true
      // New and legacy counters may coexist in one transcript. They report the same output.
      if (!reading.responses.size && !reading.deltas.length) {
        if (reading.baseline && reading.baseline.at > start) partial = true
        continue
      }
      const source = JSON.stringify([file.provider.id, reading.source.id])
      if (owned.has(source)) { partial = true; continue }
      owned.add(source)
      providers.add(file.provider.id)
      const amounts = reading.responses.size ? reading.responses.values() : reading.deltas
      for (const amount of amounts) events.push({ source, ...amount })
    }
    return outputThroughput(events, observedAt, owned.size, [...providers], partial)
  }
}

/** One lease per signal. No process-wide scans, timers, Session adoption or durable cache. */
export function createMachineOutputReader(): (signal: AbortSignal) => Promise<MachineOutputSnapshot> {
  const leases = new WeakMap<AbortSignal, { sample: () => Promise<MachineOutputSnapshot>; pending?: Promise<MachineOutputSnapshot> }>()
  return async signal => {
    signal.throwIfAborted()
    let lease = leases.get(signal)
    if (!lease) {
      lease = { sample: subscription(signal) }
      leases.set(signal, lease)
      signal.addEventListener('abort', () => leases.delete(signal), { once: true })
    }
    lease.pending ??= lease.sample().finally(() => { delete lease.pending })
    return lease.pending
  }
}
