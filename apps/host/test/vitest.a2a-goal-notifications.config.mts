import { defineConfig } from 'vitest/config'
import original from './vitest.goal-cross-host.config.mts'

export default defineConfig({ ...original, plugins: [...(original.plugins ?? []), {
  name: 'a2a-settled-reference-mutation', enforce: 'pre', transform(source, id) {
    const mutation = process.env.AGENTMUX_TEST_A2A_SETTLEMENT_MUTATION
    if (mutation === 'remote-collection-skips-original-inbox' && id.endsWith('/apps/host/src/goal-delegation-owner.ts')) {
      const branch = 'if (!core?.settleAutomaticMessageReference)'
      if (source.split(branch).length !== 2) throw new Error('The Goal settlement mutation anchor must be unique.')
      return { code: source.replace(branch, "if (saved.hostId !== 'local' || !core?.settleAutomaticMessageReference)"), map: null }
    }
    if (mutation === 'progress-waits-for-live-observations' && id.endsWith('/apps/host/src/goal-delegation-owner.ts')) {
      const branch = "const receiptOnly = reportReceipt || method === 'goal.progress'"
      if (source.split(branch).length !== 2) throw new Error('The Goal progress receipt mutation anchor must be unique.')
      return { code: source.replace(branch, 'const receiptOnly = reportReceipt'), map: null }
    }
    if (mutation === 'collection-waits-for-remote-inbox' && id.endsWith('/apps/host/src/goal-delegation-owner.ts')) {
      const branch = '    if (!this.pendingInboxSettlements.has(operationId)) {'
      if (source.split(branch).length !== 2) throw new Error('The remote Inbox flight mutation anchor must be unique.')
      return { code: source.replace(branch, `    await core.settleAutomaticMessageReference(saved.hostId, input)\n${branch}`), map: null }
    }
    if (mutation === 'borrowed-reminder-accepts-callback' && id.endsWith('/apps/host/src/goal-runtime.ts')) {
      const branch = 'if (isLocalInputOwner(hostId, client))'
      if (source.split(branch).length !== 2) throw new Error('The reminder input owner mutation anchor must be unique.')
      return { code: source.replace(branch, "if (hostId === 'local')"), map: null }
    }
    if (mutation === 'report-dedup-is-group-wide' && id.endsWith('/packages/demand/src/goal-patrol.ts')) {
      const branch = "  if (originalReport) return JSON.stringify([target.hostId, target.agentSessionId, originalReport])"
      if (source.split(branch).length !== 2) throw new Error('The report scope mutation anchor must be unique.')
      return { code: source.replace(branch, ''), map: null }
    }
    if (mutation === 'future-reservation-ignored' && id.endsWith('/packages/core/src/agent-global-message-queue.ts')) {
      const branch = "      if (unresolved || reference.submitted === 1) return 'covered'"
      const coverage = "      if (coverage !== 'available') return coverage"
      if (source.split(branch).length !== 2 || source.split(coverage).length !== 2) throw new Error('The Core reminder reservation mutation anchors must be unique.')
      return { code: source.replace(branch, '').replace(coverage, "      if (coverage === 'unconfirmed' || coverage === 'independent') return coverage"), map: null }
    }
    if (mutation === 'ignore-late-native-receipt' && id.endsWith('/packages/core/src/agent-global-message-queue.ts')) {
      const branch = "      if (!original?.turnEnd || original.key.agentSessionId !== target.agentSessionId ||"
      if (source.split(branch).length !== 2) throw new Error('The native receipt mutation anchor must be unique.')
      return { code: source.replace(branch, "      if (!original?.turnEnd || original.state === 'unconfirmed' || original.key.agentSessionId !== target.agentSessionId ||"), map: null }
    }
    if (process.env.AGENTMUX_TEST_A2A_SETTLEMENT_MUTATION === 'duplicate-goal-reminder' && id.endsWith('/apps/host/src/goal-advance-observer.ts')) {
      const branch = '          if (await port.reportInbox?.covers(goal, item.attempt, hostId, observation.session, signal, original?.operationId ?? operationFor(context))) continue'
      if (source.split(branch).length !== 2) throw new Error('The Goal report selection anchor must be unique.')
      return { code: source.replace(branch, ''), map: null }
    }
    if (process.env.AGENTMUX_TEST_A2A_SETTLEMENT_MUTATION !== '1' || !id.endsWith('/packages/core/src/agent-global-message-queue.ts')) return
    const filter = '        AND message_id NOT IN (SELECT message_id FROM a2a_settled_references)\n        AND message_sequence>'
    if (source.split(filter).length !== 2) throw new Error('The automatic reference selection anchor must be unique.')
    return { code: source.replace(filter, '        AND message_sequence>'), map: null }
  },
}], test: { ...original.test,
  include: ['apps/host/test/a2a-goal-notifications.test.ts', 'apps/host/test/goal-runtime-client-leases.test.ts', 'packages/core/test/a2a-claude-idle-queue.test.ts'], passWithNoTests: false,
} })
