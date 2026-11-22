import base from './hook-postcommit-observation.vitest.config.mts'
import { resolve } from 'node:path'
export default { ...base, resolve: { alias: [
  { find: '@agentmux/identity/runtime-source', replacement: resolve(import.meta.dirname, '../../identity/dist/runtime-source.js') }, ...base.resolve.alias
] }, plugins: [{ name: 'loaded-startup-activity-mutation', enforce: 'pre' as const, transform(code: string, id: string) {
  const mutant = process.env.AGENTMUX_TEST_STARTUP_ACTIVITY_MUTANT
  if (!mutant || !id.endsWith('/agent-session-recovery/continuity-attempt.ts')) return
  if (mutant !== 'projection-admission' && mutant !== 'drop-idle-predecessor') throw new Error('Unknown startup activity mutation')
  const from = mutant === 'projection-admission'
    ? 'if (!nativeConversationAbsent) admission = agentContinuityAdmission({ session: current, trigger: receipt.trigger, policy,'
    : 'resumedIdleAt: observed.observedAt'
  if (code.split(from).length !== 2) throw new Error('Expected one owning startup admission mutation target')
  return code.replace(from, mutant === 'projection-admission'
    ? from.replace('session: current', 'session: ports.events.projectSession(current)') : 'resumedIdleAt: undefined')
} }], test: { ...base.test, include: ['packages/core/test/startup-native-activity.test.ts'], passWithNoTests: false,
  testTimeout: 30_000, hookTimeout: 20_000 } }
