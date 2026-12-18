import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import base from './vitest.goal-current-work.config.mts'
import source from './vitest.mote-context.config.mts'

const surface = 'components/GlobalBoardSurface.tsx'
const row = 'components/GoalsCollection.tsx'
const mutations: Record<string, [string, string, string]> = {
  'ignore-stage': [surface, 'goalBoardColumns(visibleDemands, statusFilter)', 'goalBoardColumns(filteredDemands, statusFilter)'],
  'leak-history': [surface, 'if (historyScope) setMatchPage', 'if (historyScope) setHistoryLimit(more(pageLimit))\n    if (historyScope) setMatchPage'],
  'ignore-project': [surface, "&& projectFilter === 'all' && routingFilter", '&& routingFilter'],
  'ignore-routing': [surface, "&& routingFilter === 'all' && assigneeFilter", '&& assigneeFilter'],
  'ignore-assignee': [surface, "&& assigneeFilter === 'all') return null", ') return null'],
  'stale-search-page': [surface, 'const pageLimit = matchPage?.scope === historyScope ? matchPage.limit',
    'useLayoutEffect(() => setMatchPage(null), [historyScope])\n  const pageLimit = historyScope && matchPage ? matchPage.limit'],
  'reset-manual-page': [surface, 'if (collectionRef.current) collectionRef.current.scrollTop = 0', 'setHistoryLimit(defaultLimit)\n    if (collectionRef.current) collectionRef.current.scrollTop = 0'],
  'keep-scroll': [surface, 'collectionRef.current.scrollTop = 0', 'void collectionRef.current.scrollTop'],
  'reverse-stage-order': ['lib/goal-groups.tsx', 'GOAL_STAGES.flatMap', '[...GOAL_STAGES].reverse().flatMap'],
  'merge-closeout': ['lib/global-demand-board.ts', '!goalConclusion(goal).closed', 'false'],
  'compact-done': [row, 'finished: GOAL_GROUP_LABELS.finished', "finished: 'Done'"],
  'compact-keeps-preview': [row, '{board && !compact && !inHistory ? <GoalPlanThumbnail', '{board && !inHistory ? <GoalPlanThumbnail'],
  'compact-keeps-verbose-team': ['components/GoalAgentGroup.tsx', 'const label = compact ? null : <GoalTeamMenu', 'const label = <GoalTeamMenu'],
  'compact-keeps-tall-header': [surface, "data-goals-density={compactGoals && !selectedDemandId && !tickets ? 'compact' : 'regular'}", 'data-goals-density="regular"'],
  'compact-drops-alert-mark': [row, 'const responsibilityAlert = compact && !inHistory ? goalResponsibilityAlert(demand) : null', 'const responsibilityAlert = null']
}
export default {
  ...base,
  resolve: source.resolve,
  plugins: [...base.plugins ?? [], {
    name: 'goals-workflow-board-consumer-mutation',
    enforce: 'pre' as const,
    transform(source: string, id: string) {
      const mutation = process.env.GOALS_WORKFLOW_MUTATION
      if (!mutation) return
      const [file, original, replacement] = mutations[mutation]!
      if (id.split('?')[0] !== resolve(import.meta.dirname, '../src/renderer/src', file)) return
      if (source.split(original).length !== 2) throw new Error('Expected one Goals consumer for ' + mutation)
      const changed = source.replace(original, replacement)
      const evidence = process.env.GOALS_WORKFLOW_MUTATION_EVIDENCE
      if (!evidence) return changed
      const hash = (value: string) => createHash('sha256').update(value).digest('hex')
      const record = { file, mutation, originalSHA256: hash(source), loadedSHA256: hash(changed) }
      return `import {writeFileSync as __boardProof} from 'node:fs';__boardProof(${JSON.stringify(evidence)},${JSON.stringify(JSON.stringify(record) + '\n')});\n` + changed
    }
  }],
  test: { ...base.test, include: ['apps/desktop/test/goal-workflow-filter.test.tsx'], passWithNoTests: false }
}
