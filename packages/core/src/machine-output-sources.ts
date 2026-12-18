import { watch, type FSWatcher } from 'node:fs'
import { lstat, opendir, realpath } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import type { OutputProvider } from '@agentmux/providers/machine-output'
import { OUTPUT_WINDOW_MS } from './output-throughput.js'

// Per-poll metadata budgets. Only recent files qualify for transcript reads.
const MAX_ENTRIES = 2048
const MAX_DIRECTORIES = 128
const MAX_PENDING = 256
const MAX_OUTPUT_FILES = 64
const nativeRecursive = process.platform === 'darwin' || process.platform === 'win32'

export type OutputFile = { path: string; provider: OutputProvider; dev: number; ino: number; size: number; mtimeMs: number }
export type OutputDiscovery = { files: OutputFile[]; partial: boolean }

const newest = (a: OutputFile, b: OutputFile) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path)

function childPath(root: string, path: string) {
  const local = relative(root, path)
  if (isAbsolute(path) && local && !isAbsolute(local) && local !== '..' && !local.startsWith('..' + sep)) return local
}

function uniqueFiles(files: OutputFile[]) {
  const seen = new Set<string>()
  return files.sort(newest).filter(file => {
    const identity = file.ino ? JSON.stringify([file.dev, file.ino]) : file.path
    if (seen.has(identity)) return false
    seen.add(identity)
    return true
  })
}

/** Share a single physical read budget across Providers, returning unused capacity to busy peers. */
export function selectOutputFiles(discovered: OutputDiscovery[]) {
  const unique = uniqueFiles(discovered.flatMap(result => result.files))
  const providers = new Map<string, OutputFile[]>()
  for (const file of unique) {
    const group = providers.get(file.provider.id) ?? []
    group.push(file)
    providers.set(file.provider.id, group)
  }
  const files: OutputFile[] = []
  for (let index = 0; files.length < Math.min(unique.length, MAX_OUTPUT_FILES); index++) {
    for (const group of providers.values()) {
      const file = group[index]
      if (file && files.length < MAX_OUTPUT_FILES) files.push(file)
    }
  }
  return { files, partial: discovered.some(result => result.partial) || unique.length > files.length }
}

export function watchOutputRoot(provider: OutputProvider, configuredRoot: string, signal: AbortSignal) {
  let root = configuredRoot
  let identity: { dev: number; ino: number } | undefined
  const watchers = new Map<string, FSWatcher>(), changes = new Set<string>()
  let hot: string[] = []
  let scan: ReturnType<typeof catalogue> | undefined
  let startedAt = -Infinity, coveredAt = -Infinity, omittedAt = -Infinity
  // A lost event warrants reconciliation. A failed scan waits for the next
  // scheduled sweep so one inaccessible subtree cannot force a hot loop.
  let missed = false, failed = false

  function release() {
    for (const watcher of watchers.values()) watcher.close()
    watchers.clear()
    changes.clear()
    hot = []
    identity = undefined
    startedAt = coveredAt = omittedAt = -Infinity
    missed = failed = false
    // A page can end in the middle of a directory. Unwind its for-await lease.
    void scan?.return([]).catch(() => {})
    scan = undefined
  }
  signal.addEventListener('abort', release, { once: true })

  function observe(directory: string) {
    if (watchers.has(directory) || nativeRecursive && directory !== root) return
    // Non-recursive platforms use the metadata sweep beyond the watch budget.
    if (watchers.size >= MAX_DIRECTORIES) return
    const watcher = watch(directory, { persistent: false, recursive: nativeRecursive }, (_event, name) => {
      if (watchers.get(directory) !== watcher) return
      if (!name || changes.size >= MAX_PENDING) { missed = true; return }
      const path = join(directory, name)
      if (!childPath(root, path)) { missed = true; return }
      changes.add(path)
    })
    watchers.set(directory, watcher)
    watcher.on('error', () => {
      if (watchers.get(directory) !== watcher) return
      watchers.delete(directory)
      failed = true
      watcher.close()
    })
    watcher.on('close', () => {
      if (watchers.get(directory) !== watcher) return
      watchers.delete(directory)
      if (!signal.aborted) missed = true
    })
  }

  // Keep the native directory cursor between batches, never a list of all
  // transcripts. A page break must not lose the rest of the current leaf.
  async function* catalogue(): AsyncGenerator<string[], string[]> {
    let entries = 0, visited = 0, batch: string[] = []
    function take() {
      const page = batch
      entries = visited = 0
      batch = []
      return page
    }
    async function* visit(path: string): AsyncGenerator<string[]> {
      if (visited === MAX_DIRECTORIES || entries === MAX_ENTRIES) yield take()
      signal.throwIfAborted()
      visited++
      const children: string[] = []
      async function* descend() {
        // Prefer recent date leaves. Drain very wide trees in bounded groups.
        children.sort()
        while (children.length) yield* visit(children.pop()!)
      }
      try {
        try { observe(path) } catch { failed = true }
        for await (const entry of await opendir(path)) {
          if (entries === MAX_ENTRIES) yield take()
          signal.throwIfAborted()
          entries++
          if (entry.isDirectory()) {
            children.push(join(path, entry.name))
            if (children.length === MAX_PENDING) yield* descend()
          } else if (entry.isFile() && provider.accepts(entry.name)) batch.push(join(path, entry.name))
        }
      } catch (error) {
        signal.throwIfAborted()
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') failed = true
      }
      yield* descend()
    }
    yield* visit(root)
    return batch
  }

  return async function recent(since: number): Promise<OutputDiscovery> {
    signal.throwIfAborted()
    // The configured name may be rebound while a subscription stays alive.
    // Never carry notifications or candidates across physical roots.
    try {
      const target = await realpath(configuredRoot)
      const { dev, ino } = await lstat(target)
      if (root !== target || identity?.dev !== dev || identity.ino !== ino) {
        release()
        root = target
        identity = { dev, ino }
      }
    } catch (error) {
      release()
      return { files: [], partial: (error as NodeJS.ErrnoException).code !== 'ENOENT' }
    }
    signal.throwIfAborted()
    const paths = new Set(hot)
    let files: OutputFile[] = []
    let partial = false
    const changed = Array.from(changes)
    changes.clear()
    for (const path of changed) {
      if (provider.accepts(basename(path))) paths.add(path)
      else if (!nativeRecursive && !watchers.has(path)) {
        try { if ((await lstat(path)).isDirectory()) missed = true }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') partial = true }
      }
    }
    // Reconcile silent writes each half window, even without a native index.
    const now = since + OUTPUT_WINDOW_MS
    if (!scan && (missed || now - startedAt >= OUTPUT_WINDOW_MS / 2)) {
      signal.throwIfAborted()
      if (missed || failed) coveredAt = -Infinity
      missed = failed = false
      scan = catalogue()
      startedAt = now
    }
    if (scan) {
      const page = await scan.next()
      if (page.done) {
        scan = undefined
        if (!missed && !failed) coveredAt = startedAt
      }
      for (const path of page.value) paths.add(path)
    }
    if (coveredAt <= since) partial = true
    // An already open writer may never produce a directory notification. Reconcile
    // every poll, then verify hints through the same path and file checks as the watch.
    if (provider.recentPaths) {
      try {
        const recent = await provider.recentPaths(configuredRoot, since, MAX_OUTPUT_FILES + 1)
        if (recent.length > MAX_OUTPUT_FILES) partial = true
        for (const path of recent) {
          const local = childPath(configuredRoot, path) ?? childPath(root, path)
          if (local && provider.accepts(basename(local))) paths.add(join(root, local))
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') partial = true
      }
    }
    const candidates = Array.from(paths)
    for (let start = 0; start < candidates.length; start += 16) {
      signal.throwIfAborted()
      await Promise.all(candidates.slice(start, start + 16).map(async path => {
        try {
          const file = await lstat(path), { dev, ino, size, mtimeMs } = file
          if (mtimeMs < since || !size || !file.isFile()) return
          // Never follow a symlinked subtree reported by a recursive directory watch.
          if (await realpath(path) !== path) { partial = true; return }
          files.push({ path, provider, dev, ino, size, mtimeMs })
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
          partial = true
          if (changes.size < MAX_PENDING) changes.add(path)
          else missed = true
        }
      }))
    }
    signal.throwIfAborted()
    if (files.length > MAX_OUTPUT_FILES) files = uniqueFiles(files)
    if (files.length > MAX_OUTPUT_FILES) {
      // A quiet next poll cannot certify that omitted activity has expired.
      omittedAt = Math.max(omittedAt, Math.min(now, files[MAX_OUTPUT_FILES]!.mtimeMs))
      files.length = MAX_OUTPUT_FILES
    }
    hot = files.map(file => file.path)
    return { files, partial: partial || missed || failed || omittedAt > since }
  }
}
