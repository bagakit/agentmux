import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import base from '../scripts/fixtures/settings-overview/vitest.config.mts'

const mutation = process.env.RECOVERY_ACTIVITY_DROP_FILTER_FILE
const pane = fileURLToPath(new URL('../src/renderer/src/components/settings/RecoveryActivityPane.tsx', import.meta.url))
export default {
  ...base,
  plugins: mutation ? [{ name: 'drop-recovery-chart-selection', enforce: 'pre' as const, transform(code: string, id: string) {
    if (id.split('?')[0] !== pane) return
    const before = 'setFilter(next); setSelection(undefined); setRowLimit(24)'
    if (code.split(before).length !== 2) throw Error('Expected one chart selection consumer in the loaded Settings pane')
    const changed = code.replace(before, 'setFilter(null); setSelection(undefined); setRowLimit(24)')
    const sha256 = (source: string) => createHash('sha256').update(source).digest('hex')
    appendFileSync(mutation, JSON.stringify({ originalSHA256: sha256(code), loadedSHA256: sha256(changed) }) + '\n')
    return { code: changed, map: null }
  } }] : [],
  test: { ...base.test, include: ['apps/desktop/test/recovery-activity.test.tsx', 'apps/desktop/test/session-continuity-settings.test.tsx'], passWithNoTests: false }
}
