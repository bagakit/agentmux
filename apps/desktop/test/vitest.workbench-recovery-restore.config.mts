import { defineConfig } from 'vitest/config'
import { appendFileSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'
import base from './vitest.mote-context.config.mts'
const root = resolve(import.meta.dirname, '../../..'), mutation = process.env.AGENTMUX_DESKTOP_RESTORE_MUTATION
const edits: Record<string, [string, string, string]> = {
  'queue-auto-replay': ['apps/desktop/src/main/workbench-recovery-restore.ts', 'awaitingExplicitSend: true', 'awaitingExplicitSend: false'],
  'replace-live-draft': ['apps/desktop/src/main/workbench-user-state.ts', "if (this.rootOpened) throw recoveryUnavailable('DESKTOP_DOCUMENT_ALREADY_OPEN')", "if (false) throw recoveryUnavailable('DESKTOP_DOCUMENT_ALREADY_OPEN')"],
  'admit-failed-read': ['apps/desktop/src/main/workbench-user-state.ts', "if (!knownGap || (await this.inspectRecoveryDocument()).availability !== 'missing')", 'if (true)'],
  'include-unrelated-point': ['apps/desktop/src/main/workbench-recovery.ts', "if (!generation.coverage?.some(member => exactMember(member) && member.kind === 'file')) return []", 'if (false) return []'],
  'skip-main-readback': ['apps/desktop/src/main/workbench-recovery.ts', 'await store.confirmRecoveredDocument()', 'await Promise.resolve()'],
  'trust-historical-admission': ['apps/desktop/src/main/workbench-user-state.ts', "if (availability === 'present' && target === this.databasePath && observation.state === 'admitted')", 'if (false)'],
  'close-auto-apply': ['apps/desktop/src/main/workbench-close-owner.ts', "outcome: 'unknown', diskDurability: 'unconfirmed'", "outcome: 'prepared', diskDurability: 'unconfirmed'"],
  'source-wrong-target': ['apps/desktop/src/main/workbench-recovery-restore.ts', 'member.target !== target', 'false']
}
if (mutation && !edits[mutation]) throw Error('Unknown Desktop restore mutation')
export default defineConfig({ ...base, cacheDir: resolve(root, '.tmp/workbench-recovery-restore'),
  plugins: [...base.plugins ?? [], { name: 'original-main-restoration-source', enforce: 'pre', transform(source, id) {
    const path = relative(root, id.split('?')[0]!), edit = mutation && edits[mutation]
    let code = source
    if (edit && path === edit[0]) {
      if (!code.includes(edit[1])) throw Error('Missing original Main restore mutation anchor')
      code = code.replaceAll(edit[1], edit[2])
    }
    const output = process.env.AGENTMUX_SOURCE_EXPORT_LOADED
    if (output && /^(?:apps\/(?:desktop|host)\/src|packages\/core\/src)\//u.test(path)) appendFileSync(output,
      JSON.stringify({ path, absolutePath: id.split('?')[0], diskSHA256: createHash('sha256').update(readFileSync(id.split('?')[0]!)).digest('hex'),
        sha256: createHash('sha256').update(code).digest('hex'), mutation: source === code ? null : mutation }) + '\n', { mode: 0o600 })
    return code === source ? undefined : { code, map: null }
  } }], test: { ...base.test, include: ['apps/desktop/test/workbench-recovery-restore.test.ts', 'apps/desktop/test/workbench-recovery-main.test.ts'],
    maxWorkers: 1, fileParallelism: false, passWithNoTests: false, testTimeout: 40_000 }
})
