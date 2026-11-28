import { defineConfig } from 'vitest/config'
import source from './vitest.mote-context.config.mts'

const parentMutation = process.env.AGENTMUX_TEST_IGNORE_FORK_PARENT
const mutation = parentMutation
  ? { name: 'ignore-fork-parent', before: 'if (forkedFrom) return', after: 'if (false && forkedFrom) return' }
  : process.env.AGENTMUX_TEST_SCAN_CREATION_GEOMETRY
  ? { name: 'scan-all-creation-geometry', before: 'of intersectingGeometry)', after: 'of tracked)' }
  : process.env.AGENTMUX_TEST_IGNORE_CREATION_PLACEMENT
    ? { name: 'ignore-opened-or-pointed-card', before: '(preferred ? [preferred] : slots).flatMap', after: 'slots.flatMap' }
    : process.env.AGENTMUX_TEST_ROUTE_BEFORE_INTERSECTION
      ? { name: 'route-before-intersection', before: 'if (awaitingGeometry.size) {', after: 'if (false) {' }
      : process.env.AGENTMUX_TEST_KEEP_CLIPPED_CREATION_ROUTE
        ? { name: 'keep-clipped-creation-route', before: 'retainPaths(path => visible.some(({ pair }) => pair.from === path.from && pair.to === path.to))', after: '' }
        : null

export default defineConfig({
  ...source,
  esbuild: { jsx: 'automatic' },
  plugins: mutation ? [{
    name: mutation.name,
    enforce: 'pre',
    transform(code, id) {
      if (!id.endsWith(parentMutation ? '/agent-child-relation.ts' : '/FocusCreationConnections.tsx')) return
      if (code.split(mutation.before).length !== 2) throw new Error('Expected one Focus creation mutation site')
      console.log('MUTATION_APPLIED=' + mutation.name)
      return { code: code.replace(mutation.before, mutation.after), map: null }
    }
  }] : [],
  test: { ...source.test, include: ['apps/desktop/test/focus-creation-placements.test.tsx', 'apps/desktop/test/focus-agent-pin-display.test.tsx',
    'apps/desktop/test/space-agent-relations.test.tsx'], passWithNoTests: false }
})
