import { defineConfig } from 'vitest/config'
import base from './vitest.mote-context.config.mts'
import { relative, resolve } from 'node:path'
import { agentOperationMutation } from './vitest.agent-operation-feedback.config.mts'
const root = resolve(import.meta.dirname, '../../..')
export default defineConfig({ ...base,
  cacheDir: resolve(root, '.tmp/workbench-close-cache'),
  plugins: [...base.plugins ?? [], agentOperationMutation, { name: 'native-workbench-close-consumer', enforce: 'pre', transform(source, id) {
    const file = relative(root, id.split('?')[0]!)
    // Select the shipping persistence consumers. Only the IPC adapter remains
    // the private test port; the Store and both original durable owners are real.
    if (['apps/desktop/test/closed-agent-tabs.test.ts', 'apps/desktop/src/renderer/src/store.ts', 'apps/desktop/src/renderer/src/lib/desktop-user-state.ts',
      'apps/desktop/src/renderer/src/lib/launcher-state.ts'].includes(file)) return { code: source.replaceAll('__AGENTMUX_WEB_PREVIEW__', 'false'), map: null }
  } }],
  test: { ...base.test, include: ['apps/desktop/test/workbench-close-cli.test.ts', 'apps/desktop/test/closed-agent-tabs.test.ts'], testTimeout: 30_000, passWithNoTests: false }
})
