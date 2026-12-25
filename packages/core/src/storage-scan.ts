import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readSync, realpathSync, type BigIntStats } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { nativeStorageRoots } from './providers/native-storage-roots.js'
import { StorageBlocks } from './storage-blocks.js'
import { providerSource, sessionSource } from './storage-snapshot.js'
import type { RecoveryManifest } from './storage-recovery.js'
import type { StorageGroup, StorageReading, StorageSnapshot } from './storage-observation.js'

/** Only supplied by the local host. No caller-provided paths cross the metrics port. */
export interface StorageScope { home?: string; userData: string; application?: string }

const labels = {
  application: 'Installed application', desktop: 'Other desktop data', session: 'Session database',
  cold: 'Session cold storage', timelines: 'Session timelines', capsules: 'Capsules and resources',
  browser: 'Browser sites and caches', updates: 'Updates and releases', snapshots: 'Native source snapshots',
  recovery: 'Recovery points and metadata', nativeRecovery: 'Native history recovery', sessionRecovery: 'Session recovery',
  staging: 'Recovery staging', legacy: 'Legacy desktop files', user: 'Other AgentMux data',
  connectors: 'Connectors', executors: 'Executors', attachments: 'Attachments and pasted files',
  runtime: 'Runtime state', hooks: 'Hook runtimes', replay: 'Terminal replay', private: 'Private workspace data',
  archives: 'Archived runtimes', backups: 'Repair and machine backups', repairs: 'Past recovery operations',
  runtimeHistory: 'Previous runtime state'
}
type Group = keyof typeof labels
const empty = (): StorageReading => ({ files: 0, logicalBytes: 0, bytes: 0, allocatedBytes: 0, sharedBytes: 0, fallbackBytes: 0, complete: true })
const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'

function desktop(name: string): Group {
  if (name === 'recovery') return 'recovery'
  if (name === 'connectors') return 'connectors'
  if (name.startsWith('agent-sessions.sqlite.cold')) return 'cold'
  if (name.includes('backup') || name.includes('.original') || name.includes('.before-')) return 'legacy'
  if (name.startsWith('agent-sessions.sqlite')) return 'session'
  if (name === 'agent-timelines') return 'timelines'
  if (name === 'native-source-snapshots') return 'snapshots'
  if (name === 'capsules') return 'capsules'
  if (/^(Partitions$|.*Cache$|Shared Dictionary$|browser-)/u.test(name)) return 'browser'
  if (/builds|upgrades|renderer-updates/u.test(name)) return 'updates'
  return 'desktop'
}

function user(name: string): Group {
  if (name === 'state') return 'runtime'
  if (name === 'runtime-archives') return 'archives'
  if (name === 'recovery') return 'repairs'
  if (name === 'backups' || name === 'connectors' || name === 'executors') return name
  if (/attachments|pasted/u.test(name)) return 'attachments'
  return 'user'
}

// Read only bounded recovery metadata. Untrusted targets are never opened for
// their content. They can contribute shared blocks only inside a native root.
function indexRecovery(scope: StorageScope, blocks: StorageBlocks, partial: () => void, checked: () => void) {
  const objects = new Map<string, Group>()
  const roots = scope.home ? nativeStorageRoots(scope.home).map(root => root + sep) : []
  const originals = new Set<string>()
  let device: bigint | undefined
  const directory = join(scope.userData, 'recovery', 'generations')
  let remaining = 64 * 1024 * 1024
  function index(path: string) {
    const noFollow = process.platform === 'darwin' ? 0x20000000 : constants.O_NOFOLLOW // O_NOFOLLOW_ANY
    const fd = openSync(path, constants.O_RDONLY | noFollow | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.size > 8 * 1024 * 1024 || stat.size > remaining) return partial()
      remaining -= stat.size
      const data = Buffer.alloc(stat.size)
      if (readSync(fd, data) !== stat.size) return partial()
      const manifest = JSON.parse(data.toString()) as RecoveryManifest
      if (manifest.schema !== 'agentmux.recovery-generation.v1') return partial()
      for (const source of manifest.sources) {
        const id = source.id === providerSource ? 'nativeRecovery' : source.id === sessionSource ? 'sessionRecovery' : 'recovery'
        for (const { sha256, target } of source.members) {
          if (!/^[a-f0-9]{64}$/u.test(sha256)) { partial(); continue }
          const prior = objects.get(sha256)
          if (!prior || prior === 'recovery' || id === 'sessionRecovery') objects.set(sha256, id)
          if (id === 'nativeRecovery' && resolve(target) === target && roots.some(root => target.startsWith(root))) originals.add(target)
        }
      }
    } finally { closeSync(fd) }
  }
  try {
    if (realpathSync.native(directory) !== directory) { partial(); return objects }
    device = lstatSync(directory, { bigint: true }).dev
    visitDirectory(directory, entry => {
      if (!entry.isFile() || !entry.name.endsWith('.json')) return
      try { index(join(directory, entry.name)) } catch { partial() }
    })
  } catch (error) { if (!missing(error)) partial() }
  for (const path of originals) {
    try {
      const stat = lstatSync(path, { bigint: true })
      if (stat.dev === device && stat.isFile() && realpathSync.native(path) === path) blocks.measure(path, stat)
    } catch (error) { if (!missing(error)) partial() }
    checked()
  }
  return objects
}

function visitDirectory(path: string, visit: (entry: import('node:fs').Dirent) => void) {
  const dir = opendirSync(path)
  try {
    for (let entry; (entry = dir.readSync());) visit(entry)
  } finally { dir.closeSync() }
}

/** Synchronous by design. Run only inside the single observation worker. */
export function scanStorage(scope: StorageScope, progress: (files: number) => void): StorageSnapshot {
  const blocks = new StorageBlocks()
  const groups = new Map<Group, StorageGroup>()
  function group(id: Group) {
    let item = groups.get(id)
    if (!item) groups.set(id, item = { id, label: labels[id], ...empty() })
    return item
  }
  // Progress includes external sharing probes. Only owned files enter totals.
  let files = 0, last = -Infinity
  function checked() {
    files++
    const now = performance.now()
    if (now - last >= 250) { last = now; progress(files) }
  }
  const objects = indexRecovery(scope, blocks, () => { group('recovery').complete = false }, checked)
  const roots = new Map<string, Group>()
  if (scope.home) {
    roots.set(join(scope.home, '.agentmux'), 'user')
    roots.set(join(scope.home, '.local', 'share', 'agentmux-private'), 'private')
  }
  roots.set(resolve(scope.userData), 'desktop')
  if (scope.application) roots.set(resolve(scope.application), 'application')
  // Keep the same attribution order when the filesystem reorders entries.
  const history: Group[] = ['recovery', 'backups', 'repairs', 'archives', 'runtimeHistory', 'legacy']
  const later: { id: Group; path: string; depth: number; device: bigint }[] = []
  function account(path: string, stat: BigIntStats, id: Group) {
    const value = group(id), usage = blocks.measure(path, stat)
    value.files++
    value.logicalBytes += Number(stat.size)
    value.allocatedBytes += usage.allocated
    value.sharedBytes += usage.shared
    value.fallbackBytes += usage.fallback
    value.bytes += usage.allocated - usage.shared
    checked()
  }

  function walk(path: string, id: Group, depth: number, device?: bigint) {
    try {
      const stat = lstatSync(path, { bigint: true })
      if ((device !== undefined && stat.dev !== device) || depth > 96) { group(id).complete = false; return }
      if (stat.isFile()) { account(path, stat, id); return }
      if (!stat.isDirectory()) {
        if (depth === 0) group(id).complete = false
        return
      }
      // Avoid traversing an intermediate symlink to another tree.
      if (realpathSync.native(path) !== path) { group(id).complete = false; return }
      visitDirectory(path, ({ name }) => {
        const child = join(path, name)
        if (roots.has(child)) return
        let next = id
        if (depth === 0 && id === 'desktop') next = desktop(name)
        if (depth === 0 && id === 'user') next = user(name)
        if (id === 'runtime' && depth === 2 && /^(backups|\.ctxmux-backup|ctxmux-cold)/u.test(name)) next = 'runtimeHistory'
        if (id === 'runtime' && depth === 3 && path.endsWith(sep + 'ctxmux')) {
          if (name === 'replay') next = 'replay'
          if (name === 'hooks') next = 'hooks'
        }
        if (id === 'recovery' && depth === 1 && name === 'pending') next = 'staging'
        if (id === 'recovery' && depth === 2 && path.endsWith(sep + 'objects')) next = objects.get(name) ?? 'recovery'
        if (next !== id && history.includes(next)) {
          later.push({ path: child, id: next, depth: depth + 1, device: stat.dev })
        } else walk(child, next, depth + 1, stat.dev)
      })
    } catch (error) {
      if (depth || id === 'desktop' || id === 'application' || !missing(error)) group(id).complete = false
    }
  }
  for (const [root, id] of roots) walk(root, id, 0)
  later.sort((a, b) => history.indexOf(a.id) - history.indexOf(b.id))
  for (const item of later) walk(item.path, item.id, item.depth, item.device)
  const result = [...groups.values()].sort((a, b) => b.bytes - a.bytes || a.id.localeCompare(b.id))
  const total = empty()
  for (const item of result) {
    for (const field of ['files', 'bytes', 'logicalBytes', 'allocatedBytes', 'sharedBytes', 'fallbackBytes'] as const) total[field] += item[field]
    total.complete &&= item.complete
  }
  progress(files)
  return { ...total, groups: result, observedAt: Date.now() }
}
