import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import base from './vitest.goal-current-work.config.mts'

const consumer = resolve(import.meta.dirname, '../src/renderer/src/components/GlobalBoardSurface.tsx')
const compactConsumer = resolve(import.meta.dirname, '../src/renderer/src/components/GoalsCollection.tsx')
const teamConsumer = resolve(import.meta.dirname, '../src/renderer/src/components/GoalAgentGroup.tsx')
const projection = resolve(import.meta.dirname, '../src/renderer/src/lib/global-demand-board.ts')
const bypassedStage = 'const columns = useMemo(() => goalBoardColumns(visibleDemands, statusFilter), [visibleDemands, statusFilter])'
const mergedCloseout = 'goalConclusion(goal).closed ? finished : pending'
function withEvidence(source: string, changed: string, mutation: string) {
  const evidence = process.env.GOALS_WORKFLOW_MUTATION_EVIDENCE
  if (!evidence) return changed
  const hash = (text: string) => createHash('sha256').update(text).digest('hex')
  return `import {writeFileSync as __compactProof} from 'node:fs';__compactProof(${JSON.stringify(evidence)},${JSON.stringify(JSON.stringify({ originalSHA256: hash(source), loadedSHA256: hash(changed), mutation }) + '\n')});\n` + changed
}
export default {
  ...base,
  plugins: [...base.plugins ?? [], {
    name: 'goals-workflow-board-consumer-mutation',
    enforce: 'pre' as const,
    transform(source: string, id: string) {
      const file = id.split('?')[0], mutation = process.env.GOALS_WORKFLOW_MUTATION
      if (mutation === 'compact-keeps-preview' && file === compactConsumer) {
        const original = '{board && !compact && !inHistory ? <GoalPlanThumbnail'
        if (source.split(original).length !== 2) throw new Error('Expected one compact workflow preview consumer')
        return withEvidence(source, source.replace(original, '{board && !inHistory ? <GoalPlanThumbnail'), mutation)
      }
      if (mutation === 'compact-keeps-verbose-team' && file === teamConsumer) {
        const original = 'const label = compact ? null : <GoalTeamMenu'
        if (source.split(original).length !== 2) throw new Error('Expected one compact team label consumer')
        return withEvidence(source, source.replace(original, 'const label = <GoalTeamMenu'), mutation)
      }
      if (mutation === 'compact-keeps-tall-header' && file === consumer) {
        const original = "data-goals-density={compactGoals && !selectedDemandId && !tickets ? 'compact' : 'regular'}"
        if (source.split(original).length !== 2) throw new Error('Expected one compact header density consumer')
        return withEvidence(source, source.replace(original, "data-goals-density=\"regular\""), mutation)
      }
      if (mutation === 'compact-drops-alert-mark' && file === compactConsumer) {
        const original = 'const responsibilityAlert = compact ? goalResponsibilityAlert(demand) : null'
        if (source.split(original).length !== 2) throw new Error('Expected one compact responsibility alert consumer')
        return withEvidence(source, source.replace(original, 'const responsibilityAlert = null'), mutation)
      }
      if (mutation === 'merge-closeout' && file === projection) {
        if (source.split(mergedCloseout).length !== 2) throw new Error('Expected one closeout lane projection')
        return source.replace(mergedCloseout, 'finished')
      }
      if (mutation !== 'ignore-stage' || file !== consumer) return
      if (source.split(bypassedStage).length !== 2) throw new Error('Expected exactly one Goals board column consumer')
      return source.replace(bypassedStage, 'const columns = useMemo(() => goalBoardColumns(filteredDemands, statusFilter), [filteredDemands, statusFilter])')
    }
  }],
  test: { ...base.test, include: ['apps/desktop/test/goal-workflow-filter.test.tsx'], passWithNoTests: false }
}
