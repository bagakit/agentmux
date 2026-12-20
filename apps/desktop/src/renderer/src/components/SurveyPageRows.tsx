import { memo, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react'
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { useShallow } from 'zustand/react/shallow'
import type { AgentMuxSurveyPageReference as Page } from '@agentmux/core/control'
import type { BrowserWorkbenchSurface } from '../lib/workbench-tabs'
import type { SurveyCompositionSelectionControl } from '../lib/survey-composition-drag'
import { surveyPageTitle } from '../lib/survey-page-labels'
import { surveyPageOrderKey } from '../lib/survey-page-order'
import { SortableSurveyPage } from './SortableSurveyPage'
import { SurveyPageItem } from './SurveyPageItem'
import { SurveyItemOptions, SurveyPageOptionsContext, type SurveyItemOptionsProps } from './SurveyItemOptions'

type PageActions = {
  select(page: Page, event: React.MouseEvent): void
  close(page: Page): void
  context(page: Page, button: HTMLElement): void
}
type PageState = {
  browser: BrowserWorkbenchSurface | null
  hint: string | undefined
  ordinal: number | undefined
  regionUnconfirmed: boolean
  selected: boolean
  pinned: boolean
  selection: SurveyCompositionSelectionControl | undefined
}
type Visibility = { enabled: boolean; visible: boolean }

const SavedPage = memo(function SavedPage({ page, order, browser, hint, ordinal, regionUnconfirmed, selected, pinned, selection, enabled, visible, actions }:
  PageState & Visibility & { page: Page; order: readonly Page[] | null; actions: RefObject<PageActions> }) {
  const title = [surveyPageTitle(browser), hint].filter(Boolean).join(' · ')
  const item = (dragHandle?: ReactNode) => <SurveyPageItem page={page} browser={browser} title={title} hint={hint} ordinal={ordinal} visible={visible} regionUnconfirmed={regionUnconfirmed} pinned={pinned} selected={selected}
    enabled={enabled} selection={selection} dragHandle={dragHandle} onSelect={event => actions.current.select(page, event)}
    onClose={browser ? () => actions.current.close(page) : undefined}
    onContextMenu={button => actions.current.context(page, button)}
    actions={<SurveyItemOptions savedPage={page} title={title} visible={visible} zone={null} rowAction compact />} />
  return order ? <SortableSurveyPage page={page} order={order} title={title} enabled={enabled}>{item}</SortableSurveyPage> : item()
})

/** Preserve the entire drag and keyboard order. An unrelated page update
 * must not recreate every sortable, menu and drag subscription. */
export function SurveyPageRows({ pages, mixed, reorderable, visible, enabled, state, commands, options }:
  Visibility & { mixed?: ((rows: ReadonlyMap<string, ReactNode>) => ReactNode) | undefined
    pages: readonly Page[]; reorderable: boolean; state(page: Page): PageState
    commands: PageActions; options(page: Page): SurveyItemOptionsProps }) {
  const actions = useRef(commands)
  useLayoutEffect(() => { actions.current = commands }, [commands])
  const stablePages = useShallow((rows: readonly Page[]) => rows)(pages)
  const ids = useMemo(() => reorderable ? stablePages.map(surveyPageOrderKey) : [], [reorderable, stablePages])
  const rows = stablePages.map(page => <SavedPage key={surveyPageOrderKey(page)}
    page={page} order={reorderable ? stablePages : null} visible={visible} enabled={enabled}
    actions={actions} {...state(page)} />)
  return <SurveyPageOptionsContext.Provider value={options}>
    {mixed ? mixed(new Map(rows.map((row, index) => [ids[index]!, row]))) : <SortableContext items={ids} strategy={verticalListSortingStrategy}>
      <div aria-label="Saved Survey pages">{rows}</div>
    </SortableContext>}
  </SurveyPageOptionsContext.Provider>
}
