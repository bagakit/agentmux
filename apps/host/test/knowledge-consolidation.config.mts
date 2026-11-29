import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import original from './agent-learning.config.mts'

export default defineConfig({
  ...original,
  resolve: { ...original.resolve, alias: [
    { find: '@agentmux/official-schedules/catalog.json', replacement: resolve(import.meta.dirname, '../../../packages/official-schedules/catalog.json') },
    ...(Array.isArray(original.resolve?.alias) ? original.resolve.alias : [])
  ] },
  test: { ...original.test, include: [
    'apps/host/test/knowledge-consolidation.test.ts',
    'apps/host/test/agent-learning-platform-task.test.ts',
    'packages/core/test/amux-protocol-catalog.test.ts',
    'packages/core/test/amux-protocol-includes.test.ts',
    'packages/core/test/knowledge-playbook.test.ts',
    'apps/desktop/test/mote-default-knowledge.test.ts'
  ] }
})
