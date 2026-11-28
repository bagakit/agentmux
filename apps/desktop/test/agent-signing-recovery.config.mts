import { defineConfig } from 'vitest/config'
import base from './vitest.mote-context.config.mts'

export default defineConfig({ ...base, test: { ...base.test, environment: 'happy-dom', include: [
  'apps/desktop/test/agent-signing-recovery-settings.test.tsx',
  'apps/desktop/test/host-creation-trust.test.tsx',
  'apps/desktop/test/host-message-trust.test.tsx'
], passWithNoTests: false } })
