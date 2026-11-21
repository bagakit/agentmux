import { defineConfig } from 'vitest/config'
import source from './performance-capture.config.mts'

export default defineConfig({
  ...source,
  plugins: [...(source.plugins ?? []), {
    name: 'session-service-notices-mutation',
    enforce: 'pre',
    transform(code, id) {
      const mutant = process.env.AGENTMUX_SESSION_NOTICE_MUTATION
      const mutation = mutant === 'unbound-operation'
        ? ['src/renderer/src/store.ts', "failure?.step === 'resume' && failure.operationId === lifecycle.operationId", "failure?.step === 'resume'"]
        : mutant === 'drop-storage-reason'
          ? ['packages/core/src/delivery-attempt.ts', '...(storageCapacity ? { storageCapacity } : {}),', ''] : null
      if (!mutation || !id.endsWith('/' + mutation[0])) return
      const [, original, replacement] = mutation
      if (code.split(original!).length !== 2) throw new Error('The mutation must target one exact original expression')
      process.stderr.write(`MUTATION_APPLIED=${mutant}\n`)
      return code.replace(original!, replacement!)
    }
  }],
  test: { ...source.test, include: ['apps/desktop/test/session-service-notices.test.tsx'], maxWorkers: 1, passWithNoTests: false }
})
