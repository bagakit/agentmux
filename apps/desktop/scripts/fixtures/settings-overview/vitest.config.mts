import { defineConfig } from 'vitest/config'
import base from '../../lib/vitest-desktop-source.mts'

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: [
      'apps/desktop/test/settings-overview.test.tsx',
      'apps/desktop/test/settings-structure.test.tsx',
      'apps/desktop/test/settings-workbench.test.tsx',
      'apps/desktop/test/settings-draft-conflict.test.tsx',
      'apps/desktop/test/settings-search.test.ts'
    ]
  }
})
