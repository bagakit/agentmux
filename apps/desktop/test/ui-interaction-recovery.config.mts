import { defineConfig } from 'vitest/config'
import base from './selection-field.config.mts'

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: [
      'test/focus-toolbar.test.tsx',
      'test/focus-card-age.test.tsx',
      'test/composer-local-feedback.test.tsx',
      'test/agent-session-composer.test.tsx',
      'test/region-execution-host.test.tsx',
      'test/pdf-content.test.tsx',
      'test/terminal-search-visibility.test.tsx'
    ]
  }
})
