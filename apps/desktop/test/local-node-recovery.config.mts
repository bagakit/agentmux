import { defineConfig } from 'vitest/config'
import { aliases, installedDependency, root } from '../scripts/fixtures/settings-resource-library/environment.mjs'

process.env.AGENTMUX_RESOURCE_LIBRARY_SECTION = 'hosts'
const mutations = {
  'hide-node-marker': ['SettingsSidebarNavigation.tsx', "item.id === 'network-node' && open && nodeAttention", 'false'],
  'observe-instead-of-reconnect': ['use-local-runtime-recovery.ts', 'await api.ui.retryLocalRuntimeRecovery()', 'await api.ui.readLocalRuntimeRecovery()'],
  'dismiss-connecting': ['use-local-runtime-recovery.ts', "result?.state === 'connecting'", 'false'],
} as const
const name = process.env.AGENTMUX_LOCAL_NODE_RECOVERY_MUTANT
if (name && !(name in mutations)) throw Error('Unknown local recovery mutation')
const mutation = mutations[name as keyof typeof mutations]
export default defineConfig({
  root, define: { __AGENTMUX_WEB_PREVIEW__: 'true' }, resolve: { alias: aliases },
  plugins: [{ name: 'local-node-settings-owner', enforce: 'pre', resolveId: installedDependency,
    transform(input, id) {
      if (!mutation || !id.endsWith('/' + mutation[0])) return
      if (input.split(mutation[1]).length !== 2) throw Error('Mutation must bind once to its production consumer')
      return { code: input.replace(mutation[1], mutation[2]), map: null }
    },
  }],
  test: { include: ['apps/desktop/test/local-node-recovery.test.tsx'], environment: 'happy-dom', maxWorkers: 1, testTimeout: 15000, passWithNoTests: false },
})
