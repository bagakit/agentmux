import { defineConfig } from 'vitest/config'
import original from './vitest.goal-planning-discussion.config.mts'

export default defineConfig({
  ...original,
  test: { ...original.test, include: ['apps/host/test/goal-cli-background.test.ts'], testTimeout: 90_000 },
})
