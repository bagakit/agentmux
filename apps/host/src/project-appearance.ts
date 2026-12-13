import { constants, open, readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import { boundedThumbnail, type RasterDecoder as ProjectIconDecoder } from './image-thumbnail.js'

export type { RasterDecoder as ProjectIconDecoder } from './image-thumbnail.js'
export type ProjectAppearance = { kind: 'repository' | 'directory'; icon: string | null }

// The renderer's CSP is `img-src 'self' data:` (no `file:`), so a filesystem path in an <img src>
// never loads — publish only a data: URI from the original host. Cap the size BEFORE reading the
// whole file: these bytes come from arbitrary user repositories, so an unbounded read is a memory DoS.
const MAX_ICON_BYTES = 1024 * 1024
const MAX_CANDIDATES = 128
const MAX_PROBE_BYTES = 4 * 1024 * 1024
// Real icons were measured 3–4 path segments deep (`apps/desktop/resources/icon.png`,
// `frontend/public-shell/icons/icon-192.png`), so a fixed prefix list alone scores 0/10 — it needs a
// bounded walk too. Descend at most this many directory levels below the root.
const MAX_DIR_DEPTH = 3
// A bounded-depth walk can still be expensive on a huge or network-mounted tree; cap the dirs scanned
// and return the neutral identity when no project asset is found within the budget.
const MAX_DIRS_SCANNED = 400
// Dependencies, build output and hidden tool data do not own the project's identity. In particular,
// temporary run directories must not exhaust the budget before actual source assets are reached.
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'out', 'coverage'])
// Conventional locations, tried before the walk so the common case costs a handful of stats, not a BFS.
const FIXED_CANDIDATES = [
  'icon.png', 'icon.svg', 'logo.svg', 'logo.png', 'favicon.svg', 'favicon.ico', 'favicon.png',
  'public/favicon.svg', 'public/favicon.ico', 'public/favicon.png', 'public/logo.svg', 'public/logo.png', 'public/icon.png',
  'app/icon.png', 'src-tauri/icons/icon.png', 'resources/icon.png', 'resources/icon-128.png', 'assets/icon.png',
  'static/favicon.ico', 'static/favicon.png'
]
// Filenames that read as "this is the project's mark". Covers `favicon-192.png`, `icon-512.webp`, etc.
const ICON_NAME = /^(icon|logo|favicon|appicon|app-icon|apple-touch-icon)([-.].*)?\.(png|svg|ico|jpe?g|gif|webp)$/i

/**
 * Sniff the image format from magic bytes — never trust the extension. A repo can ship `logo.png` that
 * is actually text (or a JPEG named `.png`); trusting the extension would encode garbage as image/png
 * and the renderer would show a broken image with no way to tell why.
 */
export function sniffImageMime(bytes: Buffer): string | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 6 && (bytes.toString('ascii', 0, 6) === 'GIF87a' || bytes.toString('ascii', 0, 6) === 'GIF89a')) return 'image/gif'
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  if (bytes.length >= 4 && bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0) return 'image/x-icon'
  // SVG has no binary signature; it is XML text. Accept it only if `<svg` actually appears near the top.
  const head = bytes.toString('utf8', 0, Math.min(bytes.length, 1024))
  if (/^\s*(<\?xml[\s\S]*?\?>\s*)?(<!--[\s\S]*?-->\s*)?<svg[\s>]/i.test(head)) return 'image/svg+xml'
  return null
}

type Hit = { icon: string; winner: string; winnerSig: string }
type ProbeBudget = { candidates: Set<string>; bytes: number; signal: AbortSignal | undefined }

async function fileSig(path: string): Promise<string | null> {
  try { const info = await stat(path); return info.isFile() ? `${info.mtimeMs}:${info.size}` : null } catch { return null }
}

/** Encode one candidate if it is a real, small-enough image. Returns null so callers try the next. */
async function tryFile(path: string, root: string, decode: ProjectIconDecoder, budget: ProbeBudget): Promise<Hit | null> {
  budget.signal?.throwIfAborted()
  if (budget.candidates.has(path) || budget.candidates.size >= MAX_CANDIDATES || budget.bytes >= MAX_PROBE_BYTES) return null
  budget.candidates.add(path)
  let handle
  try {
    // A conventional symlink can identify an asset only inside this original directory.
    const actual = await realpath(path)
    const pathWithinRoot = relative(root, actual)
    if (isAbsolute(pathWithinRoot) || pathWithinRoot === '..' || pathWithinRoot.startsWith('..' + sep)) return null
    handle = await open(actual, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = await handle.stat()
    if (!info.isFile() || info.size > MAX_ICON_BYTES || info.size > MAX_PROBE_BYTES - budget.bytes) return null
    const buffer = Buffer.alloc(Math.min(MAX_ICON_BYTES, MAX_PROBE_BYTES - budget.bytes) + 1)
    let count = 0
    while (count < buffer.length) {
      budget.signal?.throwIfAborted()
      const read = await handle.read(buffer, count, buffer.length - count, count)
      if (!read.bytesRead) break
      count += read.bytesRead
      budget.bytes += read.bytesRead
      if (budget.bytes > MAX_PROBE_BYTES) return null
    }
    if (count > MAX_ICON_BYTES) return null
    const bytes = buffer.subarray(0, count)
    const mime = sniffImageMime(bytes)
    if (!mime) return null
    const image = await boundedThumbnail(bytes, mime, decode, budget.signal)
    if (!image) return null
    return { icon: `data:${image.mime};base64,${image.bytes.toString('base64')}`, winner: path, winnerSig: `${info.mtimeMs}:${info.size}` }
  } catch (error) {
    // Absence, an invalid mark or an escaping link can try another asset. A storage failure
    // is unknown, not a confirmed directory with no icon.
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) return null
    throw error
  } finally { await handle?.close() }
}

async function findIcon(root: string, decode: ProjectIconDecoder, signal?: AbortSignal): Promise<Hit | null> {
  const budget: ProbeBudget = { candidates: new Set(), bytes: 0, signal }
  for (const candidate of FIXED_CANDIDATES) {
    const hit = await tryFile(join(root, candidate), root, decode, budget)
    if (hit) return hit
  }
  // Breadth-first so shallower icons win; the fixed list already handled the conventional exact paths.
  const queue: { dir: string; depth: number }[] = [{ dir: root, depth: 0 }]
  let scanned = 0
  while (queue.length > 0 && scanned < MAX_DIRS_SCANNED && budget.candidates.size < MAX_CANDIDATES && budget.bytes < MAX_PROBE_BYTES) {
    signal?.throwIfAborted()
    const { dir, depth } = queue.shift()!
    scanned += 1
    // No annotation: `readdir` is overloaded, and naming the return type picks the Buffer-flavoured
    // overload — `entry.name` then types as Buffer and every use of it below fails. Control-flow
    // inference from the call site gets `Dirent[]` right (same shape as core's agent-skills.ts).
    let entries
    try { entries = await readdir(dir, { withFileTypes: true }) }
    catch (error) { if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) continue; throw error }
    signal?.throwIfAborted()
    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    // Sort for a deterministic winner across filesystems; conventional names sort ahead of the rest.
    const files = entries.filter((entry) => entry.isFile() && ICON_NAME.test(entry.name)).map((entry) => entry.name).sort()
    for (const name of files) {
      const hit = await tryFile(join(dir, name), root, decode, budget)
      if (hit) return hit
    }
    if (depth < MAX_DIR_DEPTH) {
      for (const entry of entries) {
        if (entry.isDirectory() && !entry.name.startsWith('.') && !SKIP_DIRS.has(entry.name)) queue.push({ dir: join(dir, entry.name), depth: depth + 1 })
      }
    }
  }
  return null
}

type CacheEntry = { appearance: ProjectAppearance; rootMtime: bigint; winner: string | null; winnerSig: string | null; probedAt: number }
// Each cached image is at most 256 KiB before base64. Bound memory across long-lived clients.
const MAX_CACHED_PROJECTS = 64
const cache = new Map<string, CacheEntry>()
// A permanently stale icon is a small lie that never heals, so the cache re-validates on every hit:
// (1) if a root-level entry was added/removed the root dir mtime changes → full re-probe (catches a
// newly-added `public/` or top-level icon at once); (2) if the winning icon file was changed or deleted
// its signature no longer matches → re-probe. A deep icon added under an unchanged tree heals when this
// TTL lapses. ponytail: TTL ceiling; drop to an fs.watch per project only if 60s ever feels stale.
const CACHE_TTL_MS = 60_000

/** Probe a project root for its own icon, magic-byte-verified and encoded as a data: URI; cached. */
export async function projectAppearance(root: string, decode: ProjectIconDecoder, home = homedir(), signal?: AbortSignal): Promise<ProjectAppearance> {
  signal?.throwIfAborted()
  root = await realpath(root)
  // The device home has its own identity. Check before even consulting a cached
  // project image so an alias of home cannot borrow artwork from a child project.
  const [directory, userHome] = await Promise.all([stat(root, { bigint: true }), stat(home, { bigint: true })])
  signal?.throwIfAborted()
  if (directory.dev === userHome.dev && directory.ino === userHome.ino) return { kind: 'directory', icon: null }
  const rootMtime = directory.mtimeNs

  const cached = cache.get(root)
  if (
    cached &&
    Date.now() - cached.probedAt < CACHE_TTL_MS &&
    cached.rootMtime === rootMtime &&
    (cached.winner === null || (await fileSig(cached.winner)) === cached.winnerSig)
  ) {
    signal?.throwIfAborted()
    cache.delete(root)
    cache.set(root, cached)
    return cached.appearance
  }

  let kind: ProjectAppearance['kind'] = 'directory'
  try { await stat(join(root, '.git')); kind = 'repository' } catch { /* ordinary folder */ }
  const hit = await findIcon(root, decode, signal)
  signal?.throwIfAborted()
  const appearance: ProjectAppearance = { kind, icon: hit?.icon ?? null }
  cache.delete(root)
  if (cache.size >= MAX_CACHED_PROJECTS) cache.delete(cache.keys().next().value!)
  cache.set(root, { appearance, rootMtime, winner: hit?.winner ?? null, winnerSig: hit?.winnerSig ?? null, probedAt: Date.now() })
  return appearance
}
