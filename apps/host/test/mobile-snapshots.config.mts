import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import base from '../../../packages/core/test/hook-postcommit-observation.vitest.config.mts'

const owner = resolve(import.meta.dirname, '../src/mobile-snapshots.ts')
const mutations = {
  'extend-replay': ['return structuredClone(receipt)\n    }', 'return { ...receipt, expiresAt: Date.now() + lifetime }\n    }'],
  'lose-withdrawal': ['previous || this.lookup(earlyWithdrawal(devicePrincipalId, shareId))', 'previous'],
  'lose-device-limit': ['deviceImages >= limits.deviceImages', 'false'],
  'leave-timer': ['clearTimeout(original.timer)', 'void original.timer'],
} as const
export default defineConfig(({ mode }) => ({
  ...base,
  test: { ...base.test, include: ['apps/host/test/mobile-snapshots.test.ts'], fileParallelism: false, passWithNoTests: false },
  plugins: [{ name: 'mobile-snapshot-owner-mutations', enforce: 'pre' as const, transform(source: string, id: string) {
    if (id.split('?')[0] !== owner || mode === 'test') return
    const mutation = mutations[mode as keyof typeof mutations]
    if (!mutation || source.split(mutation[0]).length !== 2) throw Error('Expected one snapshot owner mutation target')
    return source.replace(mutation[0], mutation[1])
  } }],
}))
