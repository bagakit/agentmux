import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import base from './vitest.mote-context.config.mts'

const root = resolve(import.meta.dirname, '../../..')
const mutation = process.env.AGENTMUX_RETENTION_SETTINGS_MUTATION
const edits: Record<string, [string, string, string]> = {
  'bypass-confirmation': ['apps/desktop/src/renderer/src/components/settings/RecoveryRetentionSettings.tsx',
    'if (plan.removeGenerations.length) setReview(reviewed)', 'if (false) setReview(reviewed)'],
  'omit-retention-reasons': ['apps/desktop/src/renderer/src/components/settings/RecoveryRetentionSettings.tsx',
    "point.reasons.map(reason => reasonLabels[reason]).join(' · ')", "''"],
  'discard-host-fence': ['apps/desktop/src/main/runtime-controller.ts',
    'callOriginalDesktopHost(client, method, input, context, owner)', 'callOriginalDesktopHost(client, method, input, context, undefined)']
}
if (mutation && !edits[mutation]) throw new Error('Unknown recovery retention settings mutation.')

export default defineConfig({ ...base,
  plugins: [...base.plugins ?? [], { name: 'original-recovery-retention-settings', enforce: 'pre', transform(source, id) {
    const path = relative(root, id.split('?')[0]!), edit = mutation && edits[mutation]
    let code = source
    if (edit && path === edit[0]) {
      if (!code.includes(edit[1])) throw new Error('Missing original retention settings mutation anchor.')
      code = code.replace(edit[1], edit[2])
    }
    const output = process.env.AGENTMUX_RETENTION_SETTINGS_LOADS
    if (output && path.startsWith('apps/desktop/src/')) appendFileSync(output, JSON.stringify({ path,
      sourceSHA256: createHash('sha256').update(code).digest('hex'), mutation: code === source ? null : mutation }) + '\n', { mode: 0o600 })
    return code === source ? undefined : { code, map: null }
  } }],
  test: { ...base.test, include: ['apps/desktop/test/storage-recovery-retention-settings.test.tsx'] }
})
