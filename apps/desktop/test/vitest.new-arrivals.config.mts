import { defineConfig } from 'vitest/config'
import base from './vitest.mote-context.config.mts'

export default defineConfig({
  ...base,
  cacheDir: '.tmp/new-arrivals-vitest',
  test: {
    ...base.test,
    include: [
      'apps/desktop/test/survey-browser-preferences.test.tsx',
      'apps/desktop/test/focus-current-project.test.tsx',
      'apps/desktop/test/survey-profile-creation.test.ts',
      'apps/desktop/test/focus-collection-layout.test.tsx'
    ]
  }
})
