import base from './startup-native-activity.config.mts'

export default { ...base, plugins: [{
  name: 'startup-recovery-cohort-mutation', enforce: 'pre' as const, transform(code: string, id: string) {
    const mutation = process.env.AMX_STARTUP_COHORT_MUTANT
    if (!mutation) return
    if (mutation === 'misclassify-lifecycle-read') {
      if (!id.endsWith('/agent-session-recovery/continuity-attempt.ts')) return
      const decision = "return pending('lifecycle-unverified', evidence,"
      if (code.split(decision).length !== 2) throw new Error('Missing unique lifecycle observation decision')
      return code.replace(decision, "return pending('operation-unconfirmed', evidence,")
    }
    if (mutation === 'drop-start-fence') {
      if (!id.endsWith('/agent-session-recovery/continuity-attempt.ts')) return
      const guard = '    assertStartupObservation(value)\n    if (standing)'
      if (code.split(guard).length !== 2) throw new Error('Missing unique startup write fence')
      return code.replace(guard, '    if (standing)')
    }
    if (!id.endsWith('/agent-session-recovery/supervisor.ts')) return
    const edits = {
      'drop-observation': ['if (startup) this.startupObservations.set(id, startup.operationId)', 'if (false) this.startupObservations.set(id, startup!.operationId)'],
      'no-progress-acceleration': ['progressed ? startupRecoveryProgressMs : startupRecoverySampleMs', 'startupRecoverySampleMs'],
      'unbounded-failure-rate': ['const startupRecoverySampleMs = 5000', 'const startupRecoverySampleMs = 25']
    } as const
    const edit = edits[mutation as keyof typeof edits]
    if (!edit || code.split(edit[0]).length !== 2) throw new Error('Missing unique startup recovery mutation: ' + mutation)
    return code.replace(edit[0], edit[1])
  }
}], test: { ...base.test, include: ['packages/core/test/startup-recovery-cohort.test.ts'], testTimeout: 35_000 } }
