import { readdir, stat } from 'node:fs/promises'
import { basename, join, relative, resolve, sep } from 'node:path'
import { verifyPackageBuild } from './scripts/package-build-identity.mjs'

// Desktop distribution scripts also use these timestamp utilities for their own artifacts.
export async function extremeModification(
  directory: string,
  wins: (candidate: number, incumbent: number) => boolean
): Promise<{ path: string; at: number } | undefined> {
  let held: { path: string; at: number } | undefined
  for (const entry of await readdir(directory, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    const at = (await stat(path)).mtimeMs
    if (!held || wins(at, held.at)) held = { path, at }
  }
  return held
}

export function distIsStale(
  newestSource: { path: string; at: number },
  oldestArtifact: { path: string; at: number }
): boolean {
  // `<=` 而不是 `<`：同一毫秒落地的源码与产物说明不了「产物晚于源码」，按陈旧处理是安全的那一侧。
  return oldestArtifact.at <= newestSource.at
}

export async function staleDistComplaint(packageDirectory: string, entry = 'dist/index.js'): Promise<string | null> {
  try {
    await stat(join(packageDirectory, entry))
    await verifyPackageBuild(packageDirectory)
    return null
  } catch (error) {
    const name = basename(packageDirectory)
    return `Rebuild @agentmux/${name} with \`pnpm --filter @agentmux/${name}... build\` to verify ${entry}. ${error instanceof Error ? error.message : String(error)}`
  }
}

// Vite resolves both bare workspace imports and relative dist imports to their owning file.
export function workspaceBuildIdentityPlugin(root: string) {
  const verified = new Map<string, Promise<void>>()
  return {
    name: 'workspace-build-identity',
    enforce: 'pre' as const,
    buildStart() { verified.clear() },
    watchChange() { verified.clear() },
    async load(id: string) {
      const [directory, output, ...path] = relative(join(root, 'packages'), id.split('?')[0]!).split(sep)
      if (!directory || directory === '..' || output !== 'dist' || !path.length) return
      if (!verified.has(directory)) {
        const check = staleDistComplaint(join(root, 'packages', directory), join(output, ...path)).then(complaint => {
          if (complaint) throw new Error(complaint)
        })
        verified.set(directory, check)
      }
      await verified.get(directory)
    }
  }
}

export async function assertWorkspaceDistBuiltFromCurrentSource(root: string): Promise<void> {
  // Demand's pure subpath is now consumed by both Core and Renderer. A fresh Core alone cannot
  // prove that the Goal validators being exercised belong to the current source.
  for (const [directory, entry] of [['core', 'dist/index.js'], ['conversation', 'dist/index.js'], ['message-engine', 'dist/index.js'], ['demand', 'dist/src/index.js'], ['git', 'dist/index.js'], ['providers', 'dist/antigravity/hook-response.js']] as const) {
    const complaint = await staleDistComplaint(resolve(root, 'packages', directory), entry)
    if (complaint) throw new Error(complaint)
  }
}

export default async function assertCoreDistBuiltFromCurrentSource(): Promise<void> {
  await assertWorkspaceDistBuiltFromCurrentSource(import.meta.dirname)
}
