import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import base from './vitest.conversation-unified-consumers.config.mts'

const view = resolve(import.meta.dirname, '../src/renderer/src/components/ActivityView.tsx')
export default defineConfig({ ...base, cacheDir: '.cache/conversation-reading-feedback', plugins: [...base.plugins ?? [], {
  name: 'reading-feedback-regression', enforce: 'pre', transform(source, id) {
    if (process.env.AGENTMUX_DUPLICATE_READING_RECOVERY !== '1' || id.split('?')[0] !== view) return
    const guard = 'const needsReturnToLatest = !emptyInterruption && ('
    if (source.split(guard).length !== 2) throw Error('Expected one reading recovery guard')
    return source.replace(guard, 'const needsReturnToLatest = (')
  }
}], test: { ...base.test, include: ['apps/desktop/test/conversation-read-failure-presentation.test.tsx', 'apps/desktop/test/focus-conversation-reading.test.tsx'],
  passWithNoTests: false, fileParallelism: false } })
