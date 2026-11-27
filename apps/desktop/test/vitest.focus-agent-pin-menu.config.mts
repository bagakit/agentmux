import { defineConfig } from 'vitest/config'
import source from '../scripts/lib/vitest-desktop-source.mts'

export default defineConfig({
  ...source,
  test: { ...source.test, include: ['apps/desktop/test/focus-agent-pin-menu.test.tsx', 'apps/desktop/test/focus-agent-pin-modes.test.ts'] },
  plugins: process.env.AGENTMUX_TEST_PIN_MENU_ENTRY_MUTANT ? [{
    name: 'ignore-default-pin-entry', enforce: 'pre', transform(code, id) {
      if (!id.endsWith('/FocusContextMenu.tsx')) return
      const original = "item.isDefault || (mode !== 'unpinned' && item.value === mode)"
      if (code.split(original).length !== 2) throw Error('Expected one keyboard entry point for the pin row')
      console.log('MUTATION_APPLIED=ignore-default-pin-entry')
      return { code: code.replace(original, 'item.value === mode'), map: null }
    }
  }] : []
})
