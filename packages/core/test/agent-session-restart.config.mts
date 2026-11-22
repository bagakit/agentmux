import { strict as assert } from 'node:assert'
import { defineConfig } from 'vitest/config'

const variants = {
  'inspect-loses-unknown': {
    before: '      try { run = await this.inspectPreparedResume(reservation) }\n      catch (error) {',
    after: '      try { run = await this.inspectPreparedResume(reservation) }\n      catch (error) {\n        throw error'
  },
  'retry-resends-prepared-start': {
    before: "        if (!reservation) throw new AgentMuxError('The original restart reservation is unconfirmed.', 'AGENT_RESTART_UNCONFIRMED')\n        if (reservation.preparedSession) {\n          const restored = await this.completePreparedResume(reservation)",
    after: `        if (!reservation) throw new AgentMuxError('The original restart reservation is unconfirmed.', 'AGENT_RESTART_UNCONFIRMED')
        if (reservation.preparedSession) {
          if (reservation.preparedDispatch) {
            const dispatch = reservation.preparedDispatch
            await this.ports.runtime.kernel.startPrepared(decodePreparedRun(dispatch.prepared).request, reservation.operationId, dispatch.runtime)
          }
          const restored = await this.completePreparedResume(reservation)`
  }
} as const
const selected = process.env.AGENTMUX_RESTART_PROOF_MUTANT
const variant = selected ? variants[selected as keyof typeof variants] : undefined
if (selected) assert.ok(variant, 'Unknown Restart proof mutation')

export default defineConfig({
  plugins: variant ? [{ name: 'restart-proof-mutation', enforce: 'pre', transform(source, id) {
    if (!id.endsWith('/packages/core/src/agent-session-recovery/lifecycle.ts')) return
    assert.equal(source.split(variant.before).length, 2)
    process.stderr.write(`MUTATION_APPLIED=${selected}\n`)
    return { code: source.replace(variant.before, variant.after), map: null }
  } }] : [],
  test: { include: ['packages/core/test/agent-session-restart.test.ts'], maxWorkers: 1, testTimeout: 20_000, hookTimeout: 20_000, passWithNoTests: false }
})
