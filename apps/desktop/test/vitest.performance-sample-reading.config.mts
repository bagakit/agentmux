import { defineConfig } from 'vitest/config'
import original from '../scripts/lib/vitest-desktop-source.mts'

export default defineConfig({ ...original, esbuild: { jsx: 'automatic' },
  resolve: { ...original.resolve, conditions: ['browser', 'module', 'development|production'] },
  test: { ...original.test, include: ['apps/desktop/test/performance-sample-reading.test.tsx'], passWithNoTests: false, fileParallelism: false }
})
