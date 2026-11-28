import { defineConfig } from 'vitest/config'
import base from './vitest.mote-context.config.mts'

export default defineConfig({ ...base, cacheDir: '.cache/composer-image-preparation', test: { ...base.test,
  include: ['apps/desktop/test/composer-image-preparation.test.tsx', 'apps/desktop/test/composer-paste-selection.test.tsx',
    'apps/desktop/test/message-tool-attachments.test.tsx', 'apps/desktop/test/composer-original-image-port.test.tsx'],
  environment: 'happy-dom', fileParallelism: false, passWithNoTests: false } })
