import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: [{ find: /^@agentmux\/core$/, replacement: resolve('packages/core/src/index.ts') }] },
  plugins: [{
    name: 'mesh-diagnostic-scope-proof',
    transform(code, id) {
      if (process.env.AGENTMUX_MESH_DIAGNOSTIC_MUTANT !== 'original-in-separate' || !id.endsWith('/main/mesh-local-diagnostics.ts')) return
      const original = 'return await inspectScope(scope, bounded)'
      if (code.split(original).length !== 2) throw Error('Diagnostic scope mutation lost its product target')
      return { code: code.replace(original, 'return await inspectScope({ profile: source.profile, storePath: source.storePath, socketPath: defaultAgentMuxControlSocketPath() }, bounded)'), map: null }
    }
  }],
  test: { include: ['apps/desktop/test/mesh-local-diagnostics.test.ts'], maxWorkers: 1, fileParallelism: false, testTimeout: 60000 }
})
