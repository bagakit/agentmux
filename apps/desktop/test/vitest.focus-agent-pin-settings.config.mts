import { defineConfig } from 'vitest/config'
import source from '../scripts/lib/vitest-desktop-source.mts'

export default defineConfig({ ...source, esbuild: { jsx: 'automatic' },
  plugins: process.env.AGENTMUX_TEST_PIN_DEFAULT_MUTANT ? [{ name: 'pin-default-first-edit', enforce: 'pre', transform(code, id) {
    if (!id.endsWith('/src/shared/config-edit.ts')) return
    const field = 'defaultAgentPinMode: resolveFocusAgentPinMode,'
    if (code.split(field).length !== 2) throw Error('Expected exactly one authored Focus pin mode default')
    console.log('MUTATION_APPLIED=pin-default-first-edit')
    return { code: code.replace(field, ''), map: null }
  } }] : [],
  test: { ...source.test, include: ['apps/desktop/test/focus-agent-pin-settings.test.tsx'] }
})
