import { defineConfig } from 'vitest/config'
import source from '../scripts/lib/vitest-desktop-source.mts'

export default defineConfig({ ...source, esbuild: { jsx: 'automatic' },
  plugins: process.env.AGENTMUX_TEST_AGENT_DIRECTORY_MUTANT ? [{ name: 'focus-agent-rank', enforce: 'pre', transform(code, id) {
    if (!id.endsWith('/src/lib/focus-agent-directory.ts')) return
    const rank = 'a.priority - b.priority'
    if (code.split(rank).length !== 2) throw Error('Expected one actual pin sort')
    console.log('MUTATION_APPLIED=reverse-pin-rank')
    return { code: code.replace(rank, 'b.priority - a.priority'), map: null }
  } }] : [],
  test: { ...source.test, include: ['apps/desktop/test/focus-agent-directory.test.ts', 'apps/desktop/test/composer-completion-consumers.test.tsx'] }
})
