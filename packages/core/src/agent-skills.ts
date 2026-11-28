import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { parse } from 'yaml'
import type { AgentCatalogEntry } from './types.js'
import { AgentMuxError } from './errors.js'
import { rpcRecord, rpcString } from './rpc-data.js'
import { parseAdoptedHostRoute, type AdoptedHostRoute } from './host-route.js'

export type AgentSkill = { name: string; description: string; path: string; source: 'project' | 'user'; version?: string }

export type AgentSkillPreviewInput = {
  hostId: string
  executorId: string
  workspacePath: string | null
  executorRevision?: string
  expectedRuntimeId?: string
  adoptedRoute?: AdoptedHostRoute
}
export type AgentSkillPreview = Omit<AgentSkillPreviewInput, 'expectedRuntimeId' | 'adoptedRoute'> & {
  runtimeId: string
  providerId: string
  executorRevision: string
  skills: AgentSkill[]
}

export function parseAgentSkillPreviewInput(value: unknown): AgentSkillPreviewInput {
  const input = rpcRecord(value, ['hostId', 'executorId', 'workspacePath', 'executorRevision', 'expectedRuntimeId', 'adoptedRoute'])
  const workspacePath = input.workspacePath === null ? null : rpcString(input.workspacePath, 'Selected execution directory')
  const adoptedRoute = input.adoptedRoute === undefined ? undefined : parseAdoptedHostRoute(input.adoptedRoute)
  if (adoptedRoute && workspacePath !== null) throw new AgentMuxError(
    'The adopted launch route allocates its execution directory at launch. Use a managed Skills preview.', 'INVALID_CONTROL_REQUEST')
  return {
    hostId: rpcString(input.hostId, 'Original execution Host'),
    executorId: rpcString(input.executorId, 'Selected Executor'),
    workspacePath,
    ...(input.executorRevision === undefined ? {} : { executorRevision: rpcString(input.executorRevision, 'Selected Executor revision') }),
    ...(input.expectedRuntimeId === undefined ? {} : { expectedRuntimeId: rpcString(input.expectedRuntimeId, 'Original execution Runtime') }),
    ...(adoptedRoute === undefined ? {} : { adoptedRoute })
  }
}

// Directories that never hold a skill but are enormous or noise: dependency trees, VCS internals and
// build output. Without this prune, discovery walks the whole workspace — a real repo's node_modules
// alone was measured at 68% of its directories, turning an 85ms scan into ~6s finding 0 extra skills.
// This is the SAME measured set as apps/desktop/src/main/project-appearance.ts (SKIP_DIRS); it is
// duplicated rather than imported because packages/core must not depend on the desktop app (AGENTS.md).
// Keep the two in sync.
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'coverage', '.next', '.cache', '.worktrees'])
// A skill sits a level or two under a declared root (`<root>/<name>/SKILL.md`), so the declared roots are
// already the "conventional locations" — no separate fixed-candidate list is needed. This depth cap only
// stops a stray symlink or a mislabelled root from turning discovery into a full-tree descent.
const MAX_DEPTH = 6
// Ceiling on directories visited per declared root, so a pathological tree degrades to "fewer skills from
// that root", never a hang. Counting per root keeps one noisy root from taking discovery from the next.
const MAX_DIRS = 2048

function isMissingPath(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('code' in error)) return false
  return error.code === 'ENOENT' || error.code === 'ENOTDIR'
}

/** Walk the declared skill roots for actual SKILL.md files, without executing any skill content. */
async function walkSkills(bases: readonly (readonly [string, AgentSkill['source']])[], roots: readonly string[]): Promise<AgentSkill[]> {
  const found: AgentSkill[] = []
  const seen = new Set<string>()
  // Directories visited under the root currently being walked; reset for each declared root.
  let visited = 0
  async function visit(directory: string, source: AgentSkill['source'], depth = 0): Promise<void> {
    if (depth > MAX_DEPTH || visited >= MAX_DIRS) return
    let physical: string
    try { physical = await realpath(directory) } catch (error) {
      if (isMissingPath(error)) return
      throw error
    }
    // check+add is synchronous, so even the concurrent sibling walk below visits each physical dir once.
    if (seen.has(physical)) return
    // Siblings start together and all pass the entry check; this synchronous check keeps the ceiling exact.
    if (visited >= MAX_DIRS) return
    seen.add(physical)
    visited++
    let text: string | undefined
    try { text = await readFile(join(directory, 'SKILL.md'), 'utf8') } catch (error) {
      if (!isMissingPath(error)) throw error
    }
    if (text !== undefined) try {
      const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1]
      const data = frontmatter ? parse(frontmatter) : {}
      const version = typeof data?.metadata?.version === 'string' ? data.metadata.version.trim() : ''
      found.push({
        name: typeof data?.name === 'string' ? data.name : basename(directory),
        description: typeof data?.description === 'string' ? data.description : '',
        path: join(directory, 'SKILL.md'), source,
        ...(version ? { version } : {})
      })
      return
    } catch { /* Invalid skill frontmatter does not prevent discovering siblings. */ }
    let entries
    try { entries = await readdir(directory, { withFileTypes: true }) } catch (error) {
      if (isMissingPath(error)) return
      throw error
    }
    // Concurrent, not serial: sibling skill directories are independent reads. Pruned first — SKIP_DIRS
    // is the difference between a scan proportional to real skill directories and one proportional to the
    // whole workspace.
    await Promise.all(entries.flatMap((entry) => (
      (entry.isDirectory() || entry.isSymbolicLink()) && !SKIP_DIRS.has(entry.name)
        ? [visit(join(directory, entry.name), source, depth + 1)]
        : []
    )))
  }
  // Roots are walked project-before-user so a skill reachable from both wins its `project` source; the
  // `seen` set then keeps the user walk from re-visiting a directory the project walk already claimed.
  for (const [base, source] of bases) {
    for (const root of roots) { visited = 0; await visit(join(base, root), source) }
  }
  return found.sort((a, b) => a.name.localeCompare(b.name))
}

// 打开菜单不是"目录变了"的证据；只有目录真的变了才重新发现（设计 SSOT）. The freshness signature is the
// metadata of each declared skill-root directory: adding or removing a skill changes its root's mtime,
// and mode/ctime keep a root permission change from being hidden by a warm cache. A changed root
// re-discovers at once while an unchanged one is served from cache. Two changes this cannot catch — an edit to an existing
// SKILL.md's frontmatter, and a skill added below a root's direct child — heal when the TTL lapses.
// This lives in Core, not in the composer component: the component's inputs (workspace/provider) mutate
// in place without a remount, so it cannot tell a re-open apart from a real change. Both entry points
// (Session-side and Workspace-side) call this one function, so both share the one cache and one strategy.
// ponytail: TTL ceiling + unbounded Map keyed by workspace/home/roots; both mirror project-appearance and
// are bounded by real usage. Drop to an fs.watch only if 60s ever feels stale.
type CacheEntry = { skills: AgentSkill[]; signature: string; at: number }
const cache = new Map<string, CacheEntry>()
const CACHE_TTL_MS = 60_000

async function rootSignature(rootPaths: readonly string[]): Promise<string> {
  const parts = await Promise.all(rootPaths.map(async (path) => {
    try {
      const metadata = await stat(path)
      return `${path}\n${metadata.mtimeMs}\n${metadata.ctimeMs}\n${metadata.mode}`
    } catch (error) {
      if (isMissingPath(error)) return `${path}\n-`
      throw error
    }
  }))
  return parts.join('|')
}

/** Discover an Agent's referenceable skills, memoized so a menu re-open with unchanged folders is free. */
export async function discoverAgentSkills(input: {
  catalog: AgentCatalogEntry; workspacePath: string | null; home: string
}): Promise<AgentSkill[]> {
  const roots = input.catalog.composer?.skillRoots ?? []
  // A managed launch has no project directory until the original creation.
  const bases: [string, AgentSkill['source']][] = [[input.home, 'user']]
  if (input.workspacePath !== null) bases.unshift([input.workspacePath, 'project'])
  const rootPaths = bases.flatMap(([base]) => roots.map((root) => join(base, root)))
  const key = JSON.stringify([input.workspacePath, input.home, roots])

  const signature = await rootSignature(rootPaths)
  const cached = cache.get(key)
  if (cached && cached.signature === signature && Date.now() - cached.at < CACHE_TTL_MS) return cached.skills

  const skills = await walkSkills(bases, roots)
  cache.set(key, { skills, signature, at: Date.now() })
  return skills
}
