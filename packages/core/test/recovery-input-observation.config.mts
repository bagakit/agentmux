import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import source from './vitest.a2a-idle-input.config.mts'

const root = resolve(import.meta.dirname, '../../..')
const owner = resolve(root, 'packages/core/src/agent-session-recovery/input.ts')
const mutations: Record<string, [string, string]> = {
  'encode-observed-body': ['    tracked.observed = observed', `    JSON.stringify(Object.values(observed))
    tracked.observed = observed`],
  'retain-settled-observer': ['    if (!tracked.operations.size) this.tracked.delete(id)', '    void tracked']
}
const mutation = process.env.AGENTMUX_RECOVERY_OBSERVATION_MUTATION
if (mutation && !mutations[mutation]) throw new Error('Unknown recovery input observation mutation')

export default defineConfig({
  ...source,
  plugins: [...(source.plugins ?? []), {
    name: 'recovery-input-observation-mutation',
    enforce: 'pre' as const,
    transform(code: string, id: string) {
      if (!mutation || id.split('?')[0] !== owner) return
      const [before, after] = mutations[mutation]!
      if (code.split(before).length !== 2) throw new Error('The recovery input mutation must match one source expression')
      return { code: code.replace(before, after), map: null }
    }
  }],
  test: { ...source.test, pool: 'threads', passWithNoTests: false,
    include: ['packages/core/test/recovery-input-observation.test.ts'] }
})
