import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import original from '../../../vitest.config.ts'
const root = resolve(import.meta.dirname, '../../..'), mutation = process.env.AGENTMUX_TEST_APPLICATION_ACCESS_MUTATION
const edits = {
  'allow-stale-local': ['if (current && (current.grantId !== head?.grantId', 'if (false && current && (current.grantId !== head?.grantId'],
  'ignore-application-preview': ['if (preview) {', 'if (false && preview) {'],
  'reuse-old-inheritance': ['!head && inheritanceId(this.database, binding.bindingId, input.actor)', 'false && !head && inheritanceId(this.database, binding.bindingId, input.actor)'],
  'lose-saved-receipt': ["if (operation?.state !== 'applied') throw error", 'throw error']
}
if (mutation && !['ignore-local-override', 'revive-inherited-request', ...Object.keys(edits)].includes(mutation)) throw Error('Unknown application access mutation')
export default defineConfig({ ...original, root, cacheDir: resolve(root, '.cache/application-access'), plugins: [{ name: 'actual-application-access', enforce: 'pre', transform(source, id) {
  const path = relative(root, id.split('?')[0]!)
  if (!/^packages\/((core|connectors)\/(src|dist))\//u.test(path)) return
  let code = source
  if (mutation && Object.hasOwn(edits, mutation) && path === 'packages/connectors/src/room-binding.ts') {
    const [before, after] = edits[mutation as keyof typeof edits]!
    if (source.split(before!).length !== 2) throw Error('Member edit seam missing')
    code = source.replace(before!, after!)
  }
  if (mutation === 'ignore-local-override' && path === 'packages/connectors/src/room-binding.ts') {
    const anchor = 'if (local) return this.localAccess(binding, local).effective'
    if (source.split(anchor).length !== 2) throw Error('Original local precedence seam missing')
    code = source.replace(anchor, 'if (false && local) return null')
  }
  if (mutation === 'revive-inherited-request' && ['packages/connectors/src/effective-grant.ts', 'packages/connectors/dist/effective-grant.js'].includes(path)) {
    const anchor = 'return row ? String(row.operation_id) : undefined'
    if (source.split(anchor).length !== 2) throw Error('Original inheritance continuity seam missing')
    code = source.replace(anchor, 'return undefined')
  }
  const sha = (text: string) => createHash('sha256').update(text).digest('hex')
  if (process.env.AGENTMUX_TEST_APPLICATION_ACCESS_LOADED) appendFileSync(process.env.AGENTMUX_TEST_APPLICATION_ACCESS_LOADED, JSON.stringify({ path, originalSHA256: sha(source), loadedSHA256: sha(code), mutation: source === code ? null : mutation }) + '\n')
  return source === code ? undefined : { code, map: null }
} }], test: { ...original.test, include: ['packages/connectors/test/application-access.test.ts', 'packages/connectors/test/feishu-permission-actions.test.ts', 'packages/connectors/test/feishu-question-actions.test.ts'], testNamePattern: process.env.AGENTMUX_TEST_APPLICATION_ACCESS_CASES ?? 'application access', fileParallelism: false, passWithNoTests: false } })
