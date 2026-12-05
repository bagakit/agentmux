import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: { environment: 'happy-dom', include: ['packages/client-ui/test/composer-editing.test.tsx'], passWithNoTests: false, maxWorkers: 1 }
})
