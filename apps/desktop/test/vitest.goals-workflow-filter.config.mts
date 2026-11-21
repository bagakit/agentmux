import { resolve } from 'node:path'
import base from './vitest.goal-current-work.config.mts'

const consumer = resolve(import.meta.dirname, '../src/renderer/src/components/GlobalBoardSurface.tsx')
const projection = resolve(import.meta.dirname, '../src/renderer/src/lib/global-demand-board.ts')
const bypassedStage = 'const columns = useMemo(() => goalBoardColumns(visibleDemands, statusFilter), [visibleDemands, statusFilter])'
const mergedCloseout = 'goalConclusion(goal).closed ? finished : pending'
export default {
  ...base,
  plugins: [...base.plugins ?? [], {
    name: 'goals-workflow-board-consumer-mutation',
    enforce: 'pre' as const,
    transform(source: string, id: string) {
      const file = id.split('?')[0], mutation = process.env.GOALS_WORKFLOW_MUTATION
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
