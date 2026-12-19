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
      'ignore-initial-pressure': ['/agent-session-recovery/continuity-attempt.ts', "if (pressured) return pending('start-capacity', evidence)", "if (false) return pending('start-capacity', evidence)"],
      'reuse-expired-idle-window': ['/agent-session-recovery/continuity-attempt.ts', "if (checked.kind === 'pending') return pending(checked.reason, evidence, checked.nextActionAt)", ''],
      'repeat-idle-preflight': ['/agent-session-recovery/supervisor.ts', "if (active === root && active.reason === 'start-capacity'", "if (false && active === root && active.reason === 'start-capacity'"],
      'ignore-dispatch-pressure': ['/agent-session-recovery/supervisor.ts', 'if (ready.idle) {', 'if (false) {'],
      'ignore-queued-work': ['/agent-session-recovery/supervisor.ts', 'expedite: expediteStartup(session, root)', 'expedite: false'],
      'forget-observed-work': ['/agent-session-recovery/supervisor.ts', 'expedite: expediteStartup(session, startup)', 'expedite: false'],
      'starve-ordinary-recovery': ['/resurge/src/index.ts', 'group.consecutiveExpedited < 2', 'true'],
      'block-earlier-recovery': ['/resurge/src/index.ts', 'entry.notBefore === undefined ? this.schedule.quietIntervalMs : 0', 'entry.notBefore === undefined ? this.schedule.quietIntervalMs : Math.max(0, entry.notBefore - now)'],
      'reuse-recovery-entry': ['/resurge/src/index.ts', 'const entry = Object.freeze({ ...candidate })', 'const entry = candidate'],
      'forget-recovery-cooldown': ['/resurge/src/index.ts', 'else this.wakeBy(group.nextCheckAt)\n  }\n\n  private async run', 'else group.nextCheckAt = Date.now()\n  }\n\n  private async run'],
      'drop-start-capacity-fence': ['/agent-session-recovery/continuity-attempt.ts', "if (result.kind === 'pending' && result.reason === 'start-capacity') assertStartupStartState(value)", "if (false) assertStartupStartState(value)"],
      'drop-start-capacity': ['/agent-session-recovery/continuity-attempt.ts', "if (!release) return pending('start-capacity', evidence)", "if (!release) return await start()"],
      'charge-retry-before-qualification': ['/agent-session-recovery/supervisor.ts', 'attemptCount: staged ? supervision.attemptCount : attemptCount', 'attemptCount'],
      'let-one-dependency-fill-ready-list': ['/agent-session-recovery/supervisor.ts', 'if (source.dependency === candidate.dependency) return false', 'if (false) return false'],
      'keep-busy-ready-start': ['/agent-session-recovery/supervisor.ts', "if (this.tails.has(id)) {\n      requalify()\n      return 'finished'\n    }", "if (this.tails.has(id)) {\n      this.readyStartupStarts.set(id, ready)\n      return 'waiting'\n    }"],
      'drop-parked-staged-retry': ['/agent-session-recovery/supervisor.ts', 'root.policy.recheckMaxAttempts > 0 && isUnstartedStartupRetry(root, active)', 'false'],
      'ignore-disabled-staged-recheck': ['/agent-session-recovery/supervisor.ts', 'root.policy.recheckMaxAttempts > 0 && isUnstartedStartupRetry(root, active)', 'isUnstartedStartupRetry(root, active)'],
      'occupy-start-during-qualification': ['/agent-session-recovery/supervisor.ts', 'const session = await this.observation(() => this.deps.readStartup(id))',
        'const release = this.startupStarts.tryAcquire(candidate.dependency)\n      const session = await this.observation(() => this.deps.readStartup(id)).finally(() => release?.(\'finished\'))'],
      'keep-expired-ready-start': ['/agent-session-recovery/continuity-attempt.ts', 'startupStartDependency(value) !== dependency || currentAdmission &&', 'startupStartDependency(value) !== dependency || false && currentAdmission &&'],
      'read-predecessor-before-original-start': ['/agent-session-recovery/continuity-attempt.ts',
        'if (current && originalStart && (exactPreparedStart || originalStart.kind', 'if (false && current && originalStart && (exactPreparedStart || originalStart.kind'],
      'confuse-live-frontend-with-original-start': ['/agent-session-recovery/continuity-attempt.ts',
        "(originalStart.evidence.kind === 'run-ended' || originalStart.evidence.kind === 'run-missing')", 'true'],
      'drop-observation': ['/agent-session-recovery/supervisor.ts', 'if (startup) this.startupObservations.offer(', 'if (false) this.startupObservations.offer('],
      'merge-observation-groups': ['/agent-session-recovery/supervisor.ts', "if (reason === 'lifecycle-unverified') return JSON.stringify(['store', session.hostId])", "if (reason === 'lifecycle-unverified') return JSON.stringify(['runtime', session.hostId])"],
      'no-progress-acceleration': ['/resurge/src/index.ts', 'Math.max(this.schedule.progressIntervalMs, Math.ceil(interval / 2))', 'this.schedule.quietIntervalMs'],
      'unbounded-failure-rate': ['/agent-session-recovery/supervisor.ts', 'quietIntervalMs: 5000', 'quietIntervalMs: 25']
    } as const
    const edit = edits[mutation as keyof typeof edits]
    if (!edit || !id.endsWith(edit[0])) return
    if (code.split(edit[1]).length !== 2) throw new Error('Missing unique startup recovery mutation: ' + mutation)
    return code.replace(edit[1], edit[2])
  }
}], test: { ...base.test, include: ['packages/core/test/startup-recovery-cohort.test.ts', 'packages/core/test/startup-recovery-start-capacity.test.ts', 'packages/resurge/test/recovery-queue.test.ts'], testTimeout: 35_000 } }
