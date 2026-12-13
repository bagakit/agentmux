import { watch, type FSWatcher } from 'node:fs'
import { lstat, opendir, realpath } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import type { OutputProvider } from '@agentmux/providers/machine-output'

// Discovery is an initial metadata budget, not a recurring transcript scan.
// Native subtree watches also catch an old conversation resumed outside today's directory.
const MAX_ENTRIES = 2048
const MAX_DIRECTORIES = 128
const MAX_PENDING = 256
const RECHECK = 16
const MAX_OUTPUT_FILES = 64
const nativeRecursive = process.platform === 'darwin' || process.platform === 'win32'

export type OutputFile = { path: string; provider: OutputProvider; dev: number; ino: number; size: number; mtimeMs: number }
export type OutputDiscovery = { files: OutputFile[]; partial: boolean }

const newest = (a: OutputFile, b: OutputFile) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path)

function childPath(root: string, path: string) {
  const local = relative(root, path)
  if (isAbsolute(path) && local && !isAbsolute(local) && local !== '..' && !local.startsWith('..' + sep)) return local
}

/** Share a single physical read budget across Providers, returning unused capacity to busy peers. */
export function selectOutputFiles(discovered: OutputDiscovery[]) {
  const unique = new Set<string>(), providers = new Map<string, OutputFile[]>()
  for (const file of discovered.flatMap(result => result.files).sort(newest)) {
    const identity = file.ino ? JSON.stringify([file.dev, file.ino]) : file.path
    if (unique.has(identity)) continue
    unique.add(identity)
    const group = providers.get(file.provider.id) ?? []
    group.push(file)
    providers.set(file.provider.id, group)
  }
  const files: OutputFile[] = []
  for (let index = 0; files.length < Math.min(unique.size, MAX_OUTPUT_FILES); index++) {
    for (const group of providers.values()) {
      const file = group[index]
      if (file && files.length < MAX_OUTPUT_FILES) files.push(file)
    }
  }
  return { files, partial: discovered.some(result => result.partial) || unique.size > files.length }
}

export function watchOutputRoot(provider: OutputProvider, configuredRoot: string, signal: AbortSignal) {
  let root = configuredRoot
  const watchers = new Map<string, FSWatcher>(), changes = new Set<string>()
  let initialized = false, incomplete = false, hot: string[] = []
  let known: string[] = [], offset = 0
  const dispose = () => {
    for (const watcher of watchers.values()) watcher.close()
    watchers.clear()
    changes.clear()
    hot = []
    known = []
  }
  signal.addEventListener('abort', dispose, { once: true })

  function observe(directory: string) {
    if (watchers.has(directory) || nativeRecursive && directory !== root) return
    if (watchers.size >= MAX_DIRECTORIES) { incomplete = true; return }
    const watcher = watch(directory, { persistent: false, recursive: nativeRecursive }, (_event, name) => {
      if (!name || changes.size >= MAX_PENDING) { incomplete = true; return }
      const path = join(directory, name)
      if (!childPath(root, path)) { incomplete = true; return }
      changes.add(path)
    })
    watchers.set(directory, watcher)
    watcher.on('error', () => { incomplete = true; watcher.close() })
    watcher.on('close', () => {
      if (watchers.get(directory) !== watcher) return
      watchers.delete(directory)
      if (!signal.aborted) incomplete = true
    })
  }

  return async function recent(since: number): Promise<OutputDiscovery> {
    signal.throwIfAborted()
    // A lost watch must not strand the original directory. Retry only the
    // watcher while it is unavailable, then reconcile the missed interval once.
    if (initialized && !watchers.has(root)) {
      try {
        observe(root)
        if (watchers.has(root)) {
          initialized = false
          incomplete = false
          known = []
        }
      } catch { incomplete = true }
    }
    let partial = incomplete
    const paths = new Set(hot), directories: string[] = []
    const files: OutputFile[] = []
    let remaining = MAX_ENTRIES, visited = 0
    // Directory notifications may coalesce an append through an existing open descriptor.
    // Rotate over a fixed number of cold metadata entries, never their contents.
    for (let i = 0; i < Math.min(RECHECK, known.length); i++) paths.add(known[offset++ % known.length]!)
    if (!initialized) {
      try { root = await realpath(root) }
      catch (error) { return { files, partial: (error as NodeJS.ErrnoException).code !== 'ENOENT' } }
      directories.push(root)
      initialized = true
    }
    const changed = Array.from(changes)
    changes.clear()
    for (const path of changed) {
      if (provider.accepts(basename(path))) paths.add(path)
      else if (!nativeRecursive && !watchers.has(path)) {
        try { if ((await lstat(path)).isDirectory()) directories.push(path) }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') partial = true }
      }
    }
    while (directories.length) {
      signal.throwIfAborted()
      if (++visited > MAX_DIRECTORIES || remaining <= 0) { incomplete = partial = true; break }
      const path = directories.pop()!
      try {
        // Failure to follow future changes must not take away readable sources.
        try { observe(path) } catch { partial = true }
        const children: string[] = []
        for await (const entry of await opendir(path)) {
          signal.throwIfAborted()
          if (--remaining < 0) { incomplete = partial = true; break }
          if (entry.isDirectory()) children.push(join(path, entry.name))
          if (entry.isFile() && provider.accepts(entry.name)) paths.add(join(path, entry.name))
        }
        // Prefer the newest date leaves in chronologically partitioned stores.
        directories.push(...children.sort())
      } catch (error) {
        signal.throwIfAborted()
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') partial = true
      }
    }
    if (!known.length) known = Array.from(paths).slice(0, MAX_ENTRIES)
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
        } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') partial = true }
      }))
    }
    signal.throwIfAborted()
    if (files.length > MAX_OUTPUT_FILES) {
      partial = true
      files.sort(newest)
      files.length = MAX_OUTPUT_FILES
    }
    hot = files.map(file => file.path)
    return { files, partial: partial || incomplete }
  }
}
