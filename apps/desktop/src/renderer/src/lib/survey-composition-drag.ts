import type { KeyboardEvent, ReactNode } from 'react'
import { useDraggable } from '@dnd-kit/core'
import type { AgentMuxSurveyPageReference } from '@agentmux/core/control'

/** Ephemeral UI addresses; only the original composition planner can change their topology. */
export type SurveyContentReference = { kind: 'research'; zoneId: string } | { kind: 'tab'; tabId: string } | ({ kind: 'page' } & AgentMuxSurveyPageReference)
export type SurveyTabDrop = { kind: 'tab-order'; zoneId: string; tabId: string }
export type SurveyCompositionDropTarget = SurveyTabDrop | Exclude<SurveyContentReference, { kind: 'tab' }> | { kind: 'independent' } | { kind: 'list-group'; groupId: string | null }
export type SurveyContentDrag = { kind: 'content'; reference: SurveyContentReference; presentation?: { title: string; icon?: ReactNode } }
export type SurveyPageDrop = { kind: 'page-target'; reference: Extract<SurveyContentReference, { kind: 'page' }> }
export const surveyContentKey = (reference: SurveyContentReference) => reference.kind === 'page'
  ? JSON.stringify(['page', reference.regionId, reference.browserId]) : JSON.stringify([reference.kind, reference.kind === 'tab' ? reference.tabId : reference.zoneId])
export const surveyRowSelector = 'button[data-survey-content-key], .survey-list-group-toggle'
export function visibleSurveyRows(list: HTMLElement) {
  const collapsed = !!list.closest('.survey-navigation[data-collapsed="true"]')
  return [...list.querySelectorAll<HTMLElement>(surveyRowSelector)].filter(row =>
    !row.closest('[hidden],[inert]') && !(collapsed && row.closest('.survey-item-tabs')))
}

export const surveyRowKeys = 'ArrowUp ArrowDown Home End Meta+Enter Control+Enter Shift+Enter D T'

export function useSurveyContentDrag(reference: SurveyContentReference, enabled: boolean, presentation?: SurveyContentDrag['presentation']) {
  const drag = useDraggable({ id: 'survey-content:' + surveyContentKey(reference), data: { kind: 'content', reference, ...(presentation ? { presentation } : {}) } satisfies SurveyContentDrag, disabled: !enabled })
  // These activators are also navigation buttons. Leave unmodified Enter and Space to the browser.
  const listeners: typeof drag.listeners = enabled && drag.listeners ? {
    ...drag.listeners,
    onKeyDown(event: KeyboardEvent) {
      if (event.shiftKey && event.code === 'Space' && !event.nativeEvent.isComposing) drag.listeners?.onKeyDown?.(event)
    }
  } : undefined
  return { ...drag, attributes: enabled ? { ...drag.attributes, 'aria-keyshortcuts': surveyRowKeys + ' Shift+Space' } : { 'aria-keyshortcuts': surveyRowKeys }, listeners }
}

export type SurveyCompositionSelectionControl = { checked: boolean; partial: boolean; toggle(checked: boolean): void }
