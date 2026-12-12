import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vitest/config'
import base from './renderer-hosting-continuation.config.mts'
const owner = base.plugins![0] as Plugin
const anchor = "  return { adapterId, actor: structuredClone(actor), baseline: structuredClone(baseline), decision: 'rule', capabilities: [...capabilities],"
const variants = {
  'drop-empty-decision': ['lib/application-member-intent.ts', anchor, '  if (baseline === null && capabilities.length === 0) return undefined\n' + anchor],
  'expand-every-member': ['components/ConnectorMemberRow.tsx', 'const expanded = editing || needsAttention', 'const expanded = true'],
  'retain-stale-inheritance': ['components/ConnectorMemberAccess.tsx', "desiredSource === 'application' ? confirmed :", ''],
} as const
const mutation = process.env.APPLICATION_MEMBER_MUTANT as keyof typeof variants | undefined
if (mutation && !variants[mutation]) throw Error('Unknown member access mutation')
export default defineConfig({ ...base, cacheDir: resolve(base.root!, '.cache/application-member-access'), plugins: [{
  name: 'application-member-original-consumer', enforce: 'pre', resolveId: owner.resolveId,
  transform(original, id) {
    const path = relative(base.root!, id.split('?')[0]!)
    if (!/^(?:apps\/(?:host|desktop)|packages\/(?:core|connectors))\/src\/.+\.[cm]?[jt]sx?$/u.test(path)) return
    let loaded = original
    const selected = mutation && variants[mutation]
    if (selected && path === 'apps/desktop/src/renderer/src/' + selected[0]) {
      if (original.split(selected[1]).length !== 2) throw Error('The member access counterexample anchor changed')
      loaded = original.replace(selected[1], selected[2])
    }
    if (!process.env.APPLICATION_MEMBER_LOADED) return loaded === original ? undefined : loaded
    const sha = (text: string) => createHash('sha256').update(text).digest('hex')
    const marker = { path, originalSHA256: sha(original), loadedSHA256: sha(loaded), mutation: loaded === original ? null : process.env.APPLICATION_MEMBER_MUTANT }
    return { code: "import { appendFileSync as __applicationMemberLoaded } from 'node:fs'; __applicationMemberLoaded(" + JSON.stringify(process.env.APPLICATION_MEMBER_LOADED) + ', ' + JSON.stringify(JSON.stringify(marker) + '\n') + ');\n' + loaded, map: null }
  }
}], test: { ...base.test, include: ['apps/desktop/test/application-member-access.test.tsx'], passWithNoTests: false, fileParallelism: false } })
