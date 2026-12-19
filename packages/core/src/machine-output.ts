import type { AgentExecutorConfig } from './types.js'
import { outputProviders, type OutputSource } from '@agentmux/providers/machine-output'
import { MAX_USAGE_SCAN_BYTES } from './model-usage-history.js'
import { decodeTimings } from './decode-timing.js'
import { NativeJsonlHistoryReader } from './native-jsonl-history-reader.js'
import { selectOutputFiles, watchOutputRoot, type OutputFile } from './machine-output-sources.js'
import { OUTPUT_WINDOW_MS, outputThroughput, type MachineOutputSnapshot, type OutputEvent } from './output-throughput.js'
import { SESSION_HISTORY_MAX_PAGE_BYTES } from './session-history.js'

const MAX_REPORTS = 2048
// Separate the size of one materialized line from the amount of history
// between two receipts. Share additional lookback across the whole poll.
const EXTRA_LOOKBACK_PER_POLL = 2 * MAX_USAGE_SCAN_BYTES

type Fact = Exclude<ReturnType<OutputSource['project']>, undefined>
type Amount = Omit<NonNullable<Fact>, 'responseId' | 'model'>
type Reading = {
  file: OutputFile
  source: OutputSource
  cursor: string
  responses: Map<string, Amount>
  deltas: Amount[]
  baseline?: Amount
  retryLookback?: boolean
  uncertainAt: number
  counterGapAt?: number
}

function expire(reading: Reading, since: number) {
  for (const [id, row] of reading.responses) if (row.at <= since) reading.responses.delete(id)
  reading.deltas = reading.deltas.filter(row => row.at > since)
}

function accept(reading: Reading, fact: Fact, now: number) {
  if (!fact || fact.at > Date.now()) { reading.uncertainAt = now; delete reading.baseline; return }
  const { responseId, model: _model, ...amount } = fact
  const { at, outputTokens, inputTokens, cachedInputTokens } = amount
  if (responseId !== undefined) {
    if (at <= now - OUTPUT_WINDOW_MS) return
    const previous = reading.responses.get(responseId)
    // One report per response. Keep the latest receipt, including its bucket,
    // so a replay and an incrementally observed file project the same window.
    if (!previous && reading.responses.size >= MAX_REPORTS) { reading.uncertainAt = now; return }
    reading.responses.set(responseId, amount)
    return
  }
  const previous = reading.baseline
  reading.baseline = amount
  // A first counter, reset or collection gap never turns into a burst of historic output.
  if (!previous || at <= now - OUTPUT_WINDOW_MS) return
  if (outputTokens < previous.outputTokens || at < previous.at || at - previous.at > OUTPUT_WINDOW_MS ||
      reading.deltas.length >= MAX_REPORTS) { reading.counterGapAt = at; return }
  const delta: Amount = { at, outputTokens: outputTokens - previous.outputTokens }
  if (inputTokens !== undefined && previous.inputTokens !== undefined && inputTokens >= previous.inputTokens) {
    delta.inputTokens = inputTokens - previous.inputTokens
    if (cachedInputTokens !== undefined && previous.cachedInputTokens !== undefined &&
        cachedInputTokens >= previous.cachedInputTokens && cachedInputTokens - previous.cachedInputTokens <= delta.inputTokens) {
      delta.cachedInputTokens = cachedInputTokens - previous.cachedInputTokens
    }
  }
  reading.deltas.push(delta)
}

async function readFile(file: OutputFile, old: Reading | undefined, signal: AbortSignal, now: number, lookback: { remaining: number }): Promise<Reading | undefined> {
  const { dev, ino, path, size, provider } = file
  const same = old && old.file.dev === dev && old.file.ino === ino
  const scanBytes = Math.min(MAX_USAGE_SCAN_BYTES, SESSION_HISTORY_MAX_PAGE_BYTES + lookback.remaining)
  const retry = same && old.retryLookback && scanBytes === MAX_USAGE_SCAN_BYTES
  if (same && !retry && old.file.size === size && old.file.mtimeMs === file.mtimeMs) return old
  const append = same && !retry && old.file.size < size
  const budget = { startedAt: Date.now(), bytesRead: 0, maxBytes: scanBytes + SESSION_HISTORY_MAX_PAGE_BYTES }
  const reader = await NativeJsonlHistoryReader.open({
    source: { providerId: provider.id, nativeSessionId: 'machine-output' },
    transcriptPath: path, command: '', args: [], env: {}, workspacePath: '', limit: 1, signal
  }, budget)
  try {
    if (reader.sourceIdentity.dev !== dev || reader.sourceIdentity.ino !== ino) return
    let reading: Reading
    if (append) {
      await reader.seekChanges(old.cursor)
      reading = { ...old, file, responses: new Map(old.responses), deltas: old.deltas.slice() }
    } else {
      const source = await provider.open(path, () => reader.readFirst())
      if (!source) return
      reading = { file, source, cursor: '', responses: new Map(), deltas: [], uncertainAt: old && !retry ? now : -Infinity }
    }
    const since = now - OUTPUT_WINDOW_MS
    expire(reading, since)
    const facts: Fact[] = []
    let clipped = false
    for await (const row of reader.recentChanges(provider.markers, scanBytes)) {
      const fact = row && reading.source.project(row)
      if (fact === undefined) continue
      facts.push(fact)
      // Keep one preceding report so a cumulative counter has its original baseline.
      if (fact && fact.at <= since) break
      if (facts.length >= MAX_REPORTS * 2) { clipped = true; break }
    }
    // A sibling used this poll's spare capacity. Rebuild once with a full
    // allowance even if no further bytes arrive. Never rescan a hard cap.
    if (reader.recentChangesClipped && scanBytes < MAX_USAGE_SCAN_BYTES) reading.retryLookback = true
    if (clipped || reader.recentChangesClipped) { reading.uncertainAt = now; delete reading.baseline }
    for (const fact of facts.reverse()) accept(reading, fact, now)
    reading.cursor = await reader.changesCursor()
    return reading
  } finally {
    lookback.remaining = Math.max(0, lookback.remaining - Math.max(0, budget.bytesRead - SESSION_HISTORY_MAX_PAGE_BYTES))
    await reader.close()
  }
}

type Executors = () => readonly Pick<AgentExecutorConfig, 'providerId' | 'env' | 'rotation'>[]

function* outputEnvironments(configured: ReturnType<Executors>, providerId: string) {
  yield process.env
  for (const executor of configured) {
    if (executor.providerId !== providerId) continue
    yield executor.env
    // Pausing a profile affects new launches only. Its existing Sessions can still write.
    for (const profile of executor.rotation?.profiles ?? []) {
      if (profile.env) yield { ...executor.env, ...profile.env }
    }
  }
}

function subscription(signal: AbortSignal, executors: Executors) {
  const roots = new Map<string, { controller: AbortController; discover: ReturnType<typeof watchOutputRoot> }>()
  let cache = new Map<string, Reading>()
  signal.addEventListener('abort', () => {
    for (const root of roots.values()) root.controller.abort()
    roots.clear()
    cache.clear()
  }, { once: true })

  return async (): Promise<MachineOutputSnapshot> => {
    const now = Date.now(), since = now - OUTPUT_WINDOW_MS
    const configured = executors()
    const wanted = new Set<string>()
    // Keep external defaults alongside the distinct native directories of
    // local Executor templates. Editing an unrelated setting preserves cursors.
    for (const provider of outputProviders) {
      for (const env of outputEnvironments(configured, provider.id)) for (const path of provider.roots(env)) {
        const key = JSON.stringify([provider.id, path])
        wanted.add(key)
        if (roots.has(key)) continue
        const controller = new AbortController()
        roots.set(key, { controller, discover: watchOutputRoot(provider, path, controller.signal) })
      }
    }
    for (const [key, root] of roots) if (!wanted.has(key)) { root.controller.abort(); roots.delete(key) }
    const catalogs = await Promise.all([...roots.values()].map(root => root.discover(since)))
    signal.throwIfAborted()
    const selected = selectOutputFiles(catalogs)
    let partial = selected.partial
    const next = new Map<string, Reading>()
    const lookback = { remaining: EXTRA_LOOKBACK_PER_POLL }
    for (const file of selected.files) {
      signal.throwIfAborted()
      let reading: Reading | undefined
      try { reading = await readFile(file, cache.get(file.path), signal, now, lookback) }
      catch { signal.throwIfAborted() }
      if (!reading) { partial = true; continue }
      next.set(file.path, reading)
    }
    signal.throwIfAborted()
    cache = next
    const observedAt = Date.now(), start = observedAt - OUTPUT_WINDOW_MS
    const owned = new Set<string>(), providers = new Set<string>()
    const events: OutputEvent[] = []
    using timings = decodeTimings()
    for (const reading of next.values()) {
      const { file } = reading
      expire(reading, start)
      if (reading.uncertainAt > start ||
          (!reading.responses.size && reading.counterGapAt !== undefined && reading.counterGapAt > start)) partial = true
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
      for (const { timingKey, ...amount } of amounts) {
        const generationMs = timingKey && amount.outputTokens > 1 ? timings.get(timingKey) : undefined
        events.push({ source, ...amount, ...(generationMs !== undefined && { generationMs }) })
      }
    }
    return outputThroughput(events, observedAt, owned.size, [...providers], partial)
  }
}

/** One lease per signal. No process-wide scans, timers, Session adoption or durable cache. */
export function createMachineOutputReader(executors: Executors = () => []): (signal: AbortSignal) => Promise<MachineOutputSnapshot> {
  const leases = new WeakMap<AbortSignal, { sample: () => Promise<MachineOutputSnapshot>; pending?: Promise<MachineOutputSnapshot> }>()
  return async signal => {
    signal.throwIfAborted()
    let lease = leases.get(signal)
    if (!lease) {
      lease = { sample: subscription(signal, executors) }
      leases.set(signal, lease)
      signal.addEventListener('abort', () => leases.delete(signal), { once: true })
    }
    lease.pending ??= lease.sample().finally(() => { delete lease.pending })
    return lease.pending
  }
}
