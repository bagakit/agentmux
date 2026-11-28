import type { FocusAgentPinMode } from '../../../shared/focus-preferences'
import type { FocusContext } from './focus-context'
import { focusScanPreferenceKey, type FocusScanLane } from './focus-collection-lanes'
import { focusContextIdentityKey } from './focus-context-identity'
import { useAppStore } from '../store'

export const FOCUS_AGENT_PIN_SCOPE = 'focus:agents'
export const EMPTY_FOCUS_AGENT_PINS: readonly string[] = []
export const focusAgentPinScope = (group: string) => `${FOCUS_AGENT_PIN_SCOPE}:${group}`
export type FocusAgentPinGroup = { scope: string; originalPins: readonly string[]; runtimeByHost?: ReadonlyMap<string, string> }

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

/** Source and configured views may address the same Session through a witnessed execution route. */
export function focusAgentPinKeys(context: FocusContext, runtimeByHost?: ReadonlyMap<string, string>): readonly string[] {
  const primary = focusAgentPinKey(context)
  if (!primary) return EMPTY_FOCUS_AGENT_PINS
  const access = context.access
  if (access) {
    const route = access.executionRouteHostId
    return route ? [primary, JSON.stringify(['host', route, access.identity.agentSessionId])] : [primary]
  }
  const control = context.control!
  const runtime = runtimeByHost?.get(control.hostId)
  return runtime ? [primary, JSON.stringify(['runtime', runtime, control.agentSessionId])] : [primary]
}

/** The original saved preference can only project into a uniquely confirmed group. */
export function originalFocusPinGroups(keys: readonly string[], contexts: readonly FocusContext[], lanes: readonly FocusScanLane[], runtimeByHost?: ReadonlyMap<string, string>) {
  const resolved = new Map<string, string[]>()
  if (!keys.length) return resolved
  const wanted = new Set(keys), subjectsByRow = new Map<string, string[]>(), groupBySubject = new Map<string, string | null>()
  for (const context of contexts) {
    const keys = focusAgentPinKeys(context, runtimeByHost).filter(key => wanted.has(key))
    if (keys.length) subjectsByRow.set(focusContextIdentityKey(context.hostId, context.id), keys)
  }
  for (const lane of lanes) {
    const group = focusScanPreferenceKey(lane)
    for (const ref of lane.contextRefs) {
      for (const subject of subjectsByRow.get(focusContextIdentityKey(ref.hostId, ref.id)) ?? []) {
        const previous = groupBySubject.get(subject)
        if (!group || (previous !== undefined && previous !== group)) groupBySubject.set(subject, null)
        else groupBySubject.set(subject, group)
      }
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

export function savedFocusAgentPinKeys(items: Record<string, string[]>): ReadonlySet<string> {
  const keys = new Set<string>()
  for (const [scope, values] of Object.entries(items)) {
    if (scope === FOCUS_AGENT_PIN_SCOPE || scope.startsWith(FOCUS_AGENT_PIN_SCOPE + ':')) {
      for (const entry of values) keys.add(readPin(entry).key)
    }
  }
  return keys
}

export function existingFocusAgentPin(pins: readonly FocusAgentPin[], keys: readonly string[]) {
  for (const key of keys) {
    const found = pins.find(pin => pin.key === key)
    if (found) return found
  }
}

export function setFocusAgentPinMode(group: FocusAgentPinGroup, subject: string | readonly string[], next: FocusAgentPinMode | null): void {
  const keys = typeof subject === 'string' ? [subject] : subject
  useAppStore.setState(state => {
    const items = state.pinnedItems
    const saved = items[group.scope] ?? EMPTY_FOCUS_AGENT_PINS
    const original = items[FOCUS_AGENT_PIN_SCOPE] ?? EMPTY_FOCUS_AGENT_PINS
    const inherited = group.originalPins.filter(id => original.includes(id))
    const pins = resolveFocusAgentPins(saved, inherited)
    const current = existingFocusAgentPin(pins, keys)
    const key = current?.key ?? keys[0]
    if (!key || (current?.mode ?? null) === next) return state

    const pinnedItems = { ...items }
    // On editing an inherited pin, freeze its uniquely observed group in one
    // write. Keeping the group together preserves its original visible order.
    const wasInherited = keys.some(id => inherited.includes(id))
    const scoped = wasInherited ? pins : resolveFocusAgentPins(saved, [])
    const updated = scoped.filter(pin => !keys.includes(pin.key) || (next !== null && pin.key === key))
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

export type FocusLanePinEntry = FocusAgentPin & { context: FocusContext }

/** Only a unique observed shortcut can take the place of its ordinary row in this group. */
export function focusLanePinEntries(pins: readonly FocusAgentPin[], contexts: readonly FocusContext[], runtimeByHost?: ReadonlyMap<string, string>) {
  const entries: FocusLanePinEntry[] = []
  if (!pins.length) return { entries, ordinary: contexts }
  const observed = new Map<string, FocusContext | null | undefined>(pins.map(({ key }) => [key, undefined]))
  const preferred = new Map<FocusContext, string>()
  for (const context of contexts) {
    for (const key of focusAgentPinKeys(context, runtimeByHost)) {
      if (!observed.has(key)) continue
      observed.set(key, observed.get(key) === undefined ? context : null)
      if (!preferred.has(context)) preferred.set(context, key)
    }
  }
  const shortcuts: FocusLanePinEntry[] = []
  const only = new Set<FocusContext>()
  for (const pin of pins) {
    const context = observed.get(pin.key)
    if (!context || preferred.get(context) !== pin.key) continue
    if (pin.mode === 'pinned-only') {
      entries.push({ ...pin, context })
      only.add(context)
    } else {
      shortcuts.push({ ...pin, context })
    }
  }
  return { entries: entries.concat(shortcuts), ordinary: only.size ? contexts.filter(context => !only.has(context)) : contexts }
}
