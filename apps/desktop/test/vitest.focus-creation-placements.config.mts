import { defineConfig } from 'vitest/config'
import source from '../scripts/lib/vitest-desktop-source.mts'

export default defineConfig({
  ...source,
  esbuild: { jsx: 'automatic' },
  plugins: process.env.AGENTMUX_TEST_IGNORE_CREATION_PLACEMENT ? [{
    name: 'ignore-opened-or-pointed-card',
    enforce: 'pre',
    transform(code, id) {
      if (!id.endsWith('/FocusCreationConnections.tsx')) return
      const occurrence = '(preferred ? [preferred] : slots).flatMap'
      if (code.split(occurrence).length !== 2) throw new Error('Expected one creation endpoint occurrence choice')
      console.log('MUTATION_APPLIED=ignore-opened-or-pointed-card')
      return { code: code.replace(occurrence, 'slots.flatMap'), map: null }
    }
  }] : [],
  test: { ...source.test, include: ['apps/desktop/test/focus-creation-placements.test.tsx'], passWithNoTests: false }
})
