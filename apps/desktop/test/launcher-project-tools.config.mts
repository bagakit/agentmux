import { resolve } from 'node:path'
import original from './vitest.mote-context.config.mts'

export default { ...original, cacheDir: resolve(import.meta.dirname, '../../../.tmp/launcher-project-tools'),
  test: { ...original.test, passWithNoTests: false, testTimeout: 90000,
    include: ['apps/desktop/test/launcher-project-terminal.native.ts',
      'apps/desktop/test/launcher-secondary-surfaces.test.tsx', 'apps/desktop/test/launcher-utility-quality.test.tsx',
      'apps/desktop/test/browser-address-input-callers.test.tsx', 'apps/desktop/test/launcher-project-terminal.test.tsx'] } }
