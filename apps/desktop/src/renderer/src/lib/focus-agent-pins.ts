import { resolveFocusAgentPinMode, type FocusAgentPinMode } from '../../../shared/focus-preferences'
import type { FocusContext } from './focus-context'
import { focusScanPreferenceKey, type FocusScanLane } from './focus-collection-lanes'
import { focusContextIdentityKey } from './focus-context-identity'
import { useAppStore } from '../store'

export const FOCUS_AGENT_PIN_SCOPE = 'focus:agents'
export const EMPTY_FOCUS_AGENT_PINS: readonly string[] = []
export const focusAgentPinScope = (group: string) => `${FOCUS_AGENT_PIN_SCOPE}:${group}`
export type FocusAgentPinGroup = { scope: string; originalPins: readonly string[] }

/** Use the original Agent identity. Run, display position, and name can change. */
export function focusAgentPinKey(context: FocusContext): string | undefined {
  if (context.kind !== 'agent') return undefined
  if (context.access) {
    const identity = context.access.identity
    return identity.runtimeId ? JSON.stringify(['runtime', identity.runtimeId, identity.agentSessionId]) : undefined
  }
  const control = context.control
  return control ? JSON.stringify(['host', control.hostId, control.agentSessionId]) : undefined
}

/** Preserve an unobserved preference without deriving an actionable target from saved text. */
export function focusAgentPinLabel(key: string): string {
  try {
    const parts: unknown = JSON.parse(key)
    if (Array.isArray(parts) && parts.length === 3 && (parts[0] === 'host' || parts[0] === 'runtime') && typeof parts[2] === 'string') {
      return `Agent · ${parts[2]}`
    }
  } catch { /* The saved key is still removable. */ }
  return 'Saved Agent'
}

/** The original saved preference can only project into a uniquely confirmed group. */
export function originalFocusPinGroups(keys: readonly string[], contexts: readonly FocusContext[], lanes: readonly FocusScanLane[]) {
  const resolved = new Map<string, string[]>()
  if (!keys.length) return resolved
  const wanted = new Set(keys), subjectByRow = new Map<string, string>(), groupBySubject = new Map<string, string | null>()
  for (const context of contexts) {
    const key = focusAgentPinKey(context)
    if (key && wanted.has(key)) subjectByRow.set(focusContextIdentityKey(context.hostId, context.id), key)
  }
  for (const lane of lanes) {
    const group = focusScanPreferenceKey(lane)
    for (const ref of lane.contextRefs) {
      const subject = subjectByRow.get(focusContextIdentityKey(ref.hostId, ref.id))
      if (!subject) continue
      const previous = groupBySubject.get(subject)
      if (!group || (previous !== undefined && previous !== group)) groupBySubject.set(subject, null)
      else groupBySubject.set(subject, group)
    }
  }
  for (const subject of keys) {
    const group = groupBySubject.get(subject)
    if (!group) continue
    const scope = focusAgentPinScope(group), items = resolved.get(scope) ?? []
    items.push(subject)
    resolved.set(scope, items)
  }
  return resolved
}

export type FocusAgentPin = { key: string; mode: FocusAgentPinMode }

// Plain identity keys are the original on-disk representation. Only the second
// display mode needs a tag. Identity tuples always start with an opening bracket.
const ONLY = 'pinned-only:'

function readPin(entry: string): FocusAgentPin {
  return entry.startsWith(ONLY) ? { key: entry.slice(ONLY.length), mode: 'pinned-only' } : { key: entry, mode: 'both' }
}

function storePin({ key, mode }: FocusAgentPin): string {
  return mode === 'pinned-only' ? ONLY + key : key
}

export function resolveFocusAgentPins(saved: readonly string[], originalPins: readonly string[]): FocusAgentPin[] {
  const ordered = new Map<string, FocusAgentPin>()
  for (const key of originalPins) ordered.set(key, { key, mode: 'both' })
  for (const entry of saved) {
    const pin = readPin(entry)
    ordered.set(pin.key, pin)
  }
  return Array.from(ordered.values())
}

function writePin(group: FocusAgentPinGroup, key: string, next: FocusAgentPinMode | null, newPinOnly = false): void {
  useAppStore.setState(state => {
    const items = state.pinnedItems
    const saved = items[group.scope] ?? EMPTY_FOCUS_AGENT_PINS
    const original = items[FOCUS_AGENT_PIN_SCOPE] ?? EMPTY_FOCUS_AGENT_PINS
    const inherited = group.originalPins.filter(id => original.includes(id))
    const pins = resolveFocusAgentPins(saved, inherited)
    const current = pins.find(pin => pin.key === key)
    if (next === null && !current) return state
    if (current && (newPinOnly || current.mode === next)) return state

    const pinnedItems = { ...items }
    // On editing an inherited pin, freeze its uniquely observed group in one
    // write. Keeping the group together preserves its original visible order.
    const wasInherited = inherited.includes(key)
    const scoped = wasInherited ? pins : resolveFocusAgentPins(saved, [])
    const updated = scoped.filter(pin => next !== null || pin.key !== key)
    if (next) {
      const pin = updated.find(pin => pin.key === key)
      if (pin) pin.mode = next
      else updated.push({ key, mode: next })
    }
    if (updated.length) pinnedItems[group.scope] = updated.map(storePin)
    else delete pinnedItems[group.scope]
    if (wasInherited) {
      const remaining = original.filter(id => !inherited.includes(id))
      if (remaining.length) pinnedItems[FOCUS_AGENT_PIN_SCOPE] = remaining
      else delete pinnedItems[FOCUS_AGENT_PIN_SCOPE]
    }
    return { pinnedItems }
  })
}

export function setFocusAgentPinMode(group: FocusAgentPinGroup, key: string, mode: FocusAgentPinMode): void {
  writePin(group, key, mode)
}

export function setFocusAgentPinned(group: FocusAgentPinGroup, key: string, wanted: boolean): void {
  writePin(group, key, wanted ? resolveFocusAgentPinMode(useAppStore.getState().config?.focus?.defaultAgentPinMode) : null, wanted)
}

export type FocusLanePinEntry = FocusAgentPin & { context: FocusContext | undefined }

/** Only a unique observed shortcut can take the place of its ordinary row in this group. */
export function focusLanePinEntries(pins: readonly FocusAgentPin[], contexts: readonly FocusContext[], filtering: boolean) {
  const entries: FocusLanePinEntry[] = []
  if (!pins.length) return { entries, ordinary: contexts }
  const observed = new Map<string, FocusContext | null | undefined>(pins.map(({ key }) => [key, undefined]))
  for (const context of contexts) {
    const key = focusAgentPinKey(context)
    if (key && observed.has(key)) observed.set(key, observed.get(key) === undefined ? context : null)
  }
  const shortcuts: FocusLanePinEntry[] = []
  const only = new Set<FocusContext>()
  for (const pin of pins) {
    const context = observed.get(pin.key) ?? undefined
    if (context || !filtering) (pin.mode === 'pinned-only' ? entries : shortcuts).push({ ...pin, context })
    if (context && pin.mode === 'pinned-only') only.add(context)
  }
  return { entries: entries.concat(shortcuts), ordinary: only.size ? contexts.filter(context => !only.has(context)) : contexts }
}
