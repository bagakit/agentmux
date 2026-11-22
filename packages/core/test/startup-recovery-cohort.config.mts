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
    const edits = {
      'block-earlier-recovery': ['/recovery-scheduler/src/index.ts', 'candidate.notBefore === undefined ? now + this.schedule.quietIntervalMs : now', 'candidate.notBefore ?? now + this.schedule.quietIntervalMs'],
      'drop-start-capacity-fence': ['/agent-session-recovery/continuity-attempt.ts', "if (result.kind === 'pending' && result.reason === 'start-capacity') assertStartupStartState(value)", "if (false) assertStartupStartState(value)"],
      'drop-start-capacity': ['/agent-session-recovery/continuity-attempt.ts', "if (needsPermit && !release) return pending('start-capacity', evidence)", "if (false) return pending('start-capacity', evidence)"],
      'drop-observation': ['/agent-session-recovery/supervisor.ts', 'if (startup) this.startupObservations.offer(', 'if (false) this.startupObservations.offer('],
      'merge-observation-groups': ['/agent-session-recovery/supervisor.ts', "if (reason === 'lifecycle-unverified') return JSON.stringify(['store', session.hostId])", "if (reason === 'lifecycle-unverified') return JSON.stringify(['runtime', session.hostId])"],
      'no-progress-acceleration': ['/recovery-scheduler/src/index.ts', 'Math.max(this.schedule.progressIntervalMs, Math.ceil(group.interval / 2))', 'this.schedule.quietIntervalMs'],
      'unbounded-failure-rate': ['/agent-session-recovery/supervisor.ts', 'quietIntervalMs: 5000', 'quietIntervalMs: 25']
    } as const
    const edit = edits[mutation as keyof typeof edits]
    if (!edit || !id.endsWith(edit[0])) return
    if (code.split(edit[1]).length !== 2) throw new Error('Missing unique startup recovery mutation: ' + mutation)
    return code.replace(edit[1], edit[2])
  }
}], test: { ...base.test, include: ['packages/core/test/startup-recovery-cohort.test.ts', 'packages/core/test/startup-recovery-start-capacity.test.ts', 'packages/recovery-scheduler/test/recovery-scheduler.test.ts'], testTimeout: 35_000 } }
