import type { AgentMuxSurveyOrganization, AgentMuxSurveyPageReference as Page } from '@agentmux/core/control'
import { surveyPageKey, type SurveyPageTimes } from './survey-page-organization'

// These are presentation identities only. They never identify a Core move destination.
export const surveyPageOrderKey = (page: Page) => 'survey-page-order:' + surveyPageKey(page)
export const surveyZoneOrderKey = (zoneId: string) => 'survey-item:' + zoneId
export const surveyGroupOrderKey = (groupId: string) => 'survey-group:' + groupId
export type SurveyRecents = { order: string[]; grouped: boolean }
type List = {
  surveyOrganization: AgentMuxSurveyOrganization
  surveyCollectedZones: Record<string, true>
  surveyPageReferences: readonly Page[]
  surveyPageAddedAt?: SurveyPageTimes
  surveyRecents?: SurveyRecents
}

export function readSurveyRecents(value: unknown): SurveyRecents {
  const raw = value && typeof value === 'object' ? value as Partial<SurveyRecents> : {}
  return { grouped: raw.grouped === true, order: Array.isArray(raw.order) ? [...new Set(raw.order.filter(key => typeof key === 'string'))] : [] }
}

function members({ surveyOrganization: { groups, ungrouped }, surveyCollectedZones: collected, surveyPageReferences: pages }: List) {
  const nested = new Set(groups.flatMap(group => group.zoneIds))
  const zones = [...new Set([...ungrouped, ...Object.keys(collected)])].filter(id => collected[id] === true && !nested.has(id))
  return new Set([...pages.map(surveyPageOrderKey), ...zones.map(surveyZoneOrderKey), ...groups.map(group => surveyGroupOrderKey(group.groupId))])
}

// Rank the full list before filtering by profile or pin. Seed only missing entries from
// the old opening times. No historical visits can be inferred for undated research.
export function surveyRecentOrder(state: List): string[] {
  const remaining = members(state)
  const saved = (state.surveyRecents?.order ?? []).filter(key => remaining.delete(key))
  if (!remaining.size) return saved
  const pages = state.surveyPageReferences.flatMap(page => {
    const key = surveyPageOrderKey(page), time = state.surveyPageAddedAt?.[surveyPageKey(page)]
    return time !== undefined && remaining.delete(key) ? [{ key, time }] : []
  })
  return [...saved, ...pages.sort((a, b) => b.time - a.time).map(page => page.key), ...remaining]
}

export function visitSurveyItem(state: List & { surveyRecents: SurveyRecents }, item: Page | { zoneId: string }) {
  const group = 'zoneId' in item && state.surveyOrganization.groups.find(group => group.zoneIds.includes(item.zoneId))
  const key = group ? surveyGroupOrderKey(group.groupId) : 'zoneId' in item ? surveyZoneOrderKey(item.zoneId) : surveyPageOrderKey(item)
  if (state.surveyRecents.order[0] === key) return state.surveyRecents
  const order = surveyRecentOrder(state), index = order.indexOf(key)
  if (index < 0) return state.surveyRecents
  order.splice(index, 1)
  order.unshift(key)
  return { ...state.surveyRecents, order }
}

// Replace a merged page in situ. Membership additions without a drop anchor start at the front.
export function reconcileSurveyRecents(before: List, next: List, replace?: { page: Page; zoneId: string }): SurveyRecents {
  const fresh = members(next)
  const anchor = replace && surveyPageOrderKey(replace.page)
  const retained = surveyRecentOrder(before).flatMap(key => {
    const id = replace && key === anchor ? surveyZoneOrderKey(replace.zoneId) : key
    return fresh.delete(id) ? [id] : []
  })
  return { grouped: before.surveyRecents?.grouped ?? false, order: [...fresh, ...retained] }
}

export function moveSurveyRecents(order: readonly string[], visible: readonly string[], moving: ReadonlySet<string>, to: string, after: boolean) {
  const slots = new Set(visible)
  const remaining = visible.filter(key => !moving.has(key)), index = remaining.indexOf(to)
  if (index < 0) return [...order]
  remaining.splice(index + Number(after), 0, ...visible.filter(key => moving.has(key)))
  let slot = 0
  return order.map(key => slots.has(key) ? remaining[slot++]! : key)
}
