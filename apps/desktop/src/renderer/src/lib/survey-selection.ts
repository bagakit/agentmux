import { useCallback, useState, type SetStateAction } from 'react'
import type { AgentMuxSpaceCatalog } from '@agentmux/core/control'
import { batchPages, originalSource } from './survey-batch'
import { surveyPageKey } from './survey-page-organization'
import type { surveyProfileReferences } from './survey-profile-view'
import type { SurveyCompositionSource } from './survey-tab-composition'
import type { WorkbenchTab } from './workbench-tabs'

/** Temporary choices belong to the resolved environment, including updates from a late action. */
export function useSurveySelection<T>(scope: string | undefined) {
  const [byProfile, setByProfile] = useState(() => new Map<string | undefined, T[]>())
  const update = useCallback((change: SetStateAction<T[] | undefined>) => {
    setByProfile(previous => {
      const original = previous.get(scope)
      const selection = typeof change === 'function' ? change(original) : change
      if (selection === original) return previous
      const next = new Map(previous)
      if (selection) next.set(scope, selection)
      else next.delete(scope)
      return next
    })
  }, [scope])
  return [byProfile.get(scope), update] as const
}

/** Recheck captured identities, never reconstruct a choice from a new occupant of its row.
 * The Profile filters research entries. An explicitly selected Tab still owns every panel. */
export function availableSurveySources(selected: SurveyCompositionSource[] | undefined,
  references: ReturnType<typeof surveyProfileReferences>, tabs: Record<string, WorkbenchTab>,
  facts: ReadonlyMap<string, AgentMuxSpaceCatalog['tabs'][number]> | undefined) {
  if (!selected?.length) return []
  const pages = new Set(references.pages.map(surveyPageKey))
  return selected.filter(source => {
    if (source.kind === 'page') {
      if (!pages.has(surveyPageKey(source))) return false
    } else if (!source.zoneId || !references.zoneIds.has(source.zoneId) || (facts && facts.get(source.tab.id)?.zoneId !== source.zoneId)) return false
    return originalSource(source, tabs)
  })
}

export const surveyCount = (count: number, unit: string) => count + ' ' + unit + (count === 1 ? '' : 's')

export function surveyActionScope(sources: readonly SurveyCompositionSource[]) {
  const pages = batchPages(sources).length
  const wholeTabs = sources.filter(source => source.kind === 'tab')
  const exact = sources.length - wholeTabs.length
  const panels = wholeTabs.reduce((sum, source) => sum + Object.keys(source.tab.regions).length, 0)
  const contents = [wholeTabs.length && surveyCount(wholeTabs.length, 'Tab'), exact && surveyCount(exact, 'page')].filter(Boolean).join(' + ')
  return { pages, contents, close: panels > wholeTabs.length ? contents + ' · ' + surveyCount(panels + exact, 'panel') : contents }
}
