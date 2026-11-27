import { defineConfig } from 'vitest/config'
import original from './vitest.goal-cross-host.config.mts'

const observeUnrelated = process.env.AMUX_GOAL_RECEIPT_MUTATION === 'observe-unrelated'
export default defineConfig({ ...original, plugins: [...(original.plugins ?? []), {
  name: 'goal-receipt-observation-mutation', enforce: 'pre', transform(source, id) {
    if (!observeUnrelated || !id.split('?')[0]?.endsWith('/apps/host/src/goal-delegation-owner.ts')) return
    const anchor = 'const quiet = receiptOnly || replaySavedReceipt'
    if (source.split(anchor).length !== 2) throw new Error('Expected one original Goal receipt mutation anchor.')
    return source.replace(anchor, "const quiet = method === 'goal.progress' || replaySavedReceipt")
  }
}], test: { ...original.test, include: ['apps/host/test/goal-semantic-thread.test.ts'], passWithNoTests: false } })
