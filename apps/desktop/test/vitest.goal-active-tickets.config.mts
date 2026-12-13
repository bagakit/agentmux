import { resolve } from 'node:path'
import original from './vitest.goal-links.config.mts'

const components = resolve(import.meta.dirname, '../src/renderer/src/components')
const mutation = process.env.GOAL_TICKET_MUTATION
const cuts: Record<string, [string, string, string]> = {
  project: ['GoalActiveTickets', '[owner.runtimeId, owner.namespace, projectId]', '[projectId]'],
  decisions: ['GoalActiveTickets', "!stale && (resultState === 'awaiting-acceptance' || resultState === 'awaiting-decision')", 'true'],
  delivery: ['RemoteTicketDetail', 'item.operationId === status?.attempt?.delegationOperationId', 'true'],
  refresh: ['GoalActiveTickets', '<RemoteTicketDetail hostId=', '<RemoteTicketDetail key={rows.length} hostId='],
  queue: ['GlobalBoardSurface', "setStageFilter(current => current === 'you' ? null : 'you')", "setStageFilter(null)"],
  sources: ['TicketSourceStatus', '!showAll && !failed && Boolean(result)', '!failed && Boolean(result)']
}
export default { ...original,
  resolve: { ...original.resolve, alias: [
    { find: '@agentmux/terminal-semantics/headless', replacement: resolve(import.meta.dirname, '../../../packages/terminal-semantics/dist/headless.js') },
    ...original.resolve.alias
  ] },
  plugins: [...original.plugins ?? [], { name: 'actual-active-ticket-navigation', enforce: 'pre' as const,
    transform(source: string, id: string) {
      const target = mutation ? cuts[mutation] : undefined
      if (id.split('?')[0] !== resolve(components, (target?.[0] ?? 'GoalActiveTickets') + '.tsx')) return
      const cut = process.env.GOAL_ACTIVE_TICKETS_DROP_OPEN
        ? ["await api.ui.openObjectLink(formatAmuxObjectLink({ kind: 'goal', goalId, nodeId: node.nodeId, ...owner }))", 'await Promise.resolve()']
        : process.env.GOAL_ACTIVE_TICKETS_DROP_SOURCE ? ['[result.owner.runtimeId, result.owner.namespace]', '[]'] : target?.slice(1)
      if (!cut) return
      if (source.split(cut[0]!).length !== 2) throw Error('Expected one active Ticket navigation call')
      process.stderr.write('Active Ticket navigation mutation loaded ' + (mutation ?? '') + '\n')
      return source.replace(cut[0]!, cut[1]!)
    }
  }],
  test: { ...original.test, include: ['apps/desktop/test/desktop-focus-navigation.test.tsx', 'apps/desktop/test/goal-ticket-discovery.test.tsx'],
    testNamePattern: /active Ticket links and the real CLI|Ticket discovery/, passWithNoTests: false }
}
