import { defineConfig } from 'vitest/config'
import source from '../scripts/lib/vitest-desktop-source.mts'

const mutation = process.env.AGENTMUX_TEST_SCAN_CREATION_GEOMETRY
  ? { name: 'scan-all-creation-geometry', before: 'of intersectingGeometry)', after: 'of tracked)' }
  : process.env.AGENTMUX_TEST_IGNORE_CREATION_PLACEMENT
    ? { name: 'ignore-opened-or-pointed-card', before: '(preferred ? [preferred] : slots).flatMap', after: 'slots.flatMap' }
    : null

export default defineConfig({
  ...source,
  esbuild: { jsx: 'automatic' },
  plugins: mutation ? [{
    name: mutation.name,
    enforce: 'pre',
    transform(code, id) {
      if (!id.endsWith('/FocusCreationConnections.tsx')) return
      if (code.split(mutation.before).length !== 2) throw new Error('Expected one Focus creation mutation site')
      console.log('MUTATION_APPLIED=' + mutation.name)
      return { code: code.replace(mutation.before, mutation.after), map: null }
    }
  }] : [],
  test: { ...source.test, include: ['apps/desktop/test/focus-creation-placements.test.tsx'], passWithNoTests: false }
})
