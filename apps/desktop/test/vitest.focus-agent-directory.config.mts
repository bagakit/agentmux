import { defineConfig } from 'vitest/config'
import source from './vitest.mote-context.config.mts'

export default defineConfig({ ...source, define: { ...source.define, __AGENTMUX_WEB_PREVIEW__: 'true' },
  plugins: process.env.AGENTMUX_TEST_AGENT_DIRECTORY_MUTANT ? [{ name: 'focus-agent-rank', enforce: 'pre', transform(code, id) {
    if (!id.endsWith('/src/lib/focus-agent-directory.ts')) return
    if (process.env.AGENTMUX_TEST_AGENT_DIRECTORY_MUTANT === 'omit-source') {
      const only = '!represented.has(identity)'
      if (code.split(only).length !== 2) throw Error('Expected one source-only identity filter')
      console.log('MUTATION_APPLIED=omit-source-only')
      return { code: code.replace(only, 'false'), map: null }
    }
    const rank = 'a.priority - b.priority'
    if (code.split(rank).length !== 2) throw Error('Expected one actual pin sort')
    console.log('MUTATION_APPLIED=reverse-pin-rank')
    return { code: code.replace(rank, 'b.priority - a.priority'), map: null }
  } }] : [],
  test: { ...source.test, include: ['apps/desktop/test/focus-agent-directory.test.ts', 'apps/desktop/test/composer-completion-consumers.test.tsx', 'apps/desktop/test/focus-source-agent-mentions.test.tsx'] }
})
