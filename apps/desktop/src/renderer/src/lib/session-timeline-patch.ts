import type { RendererAgentTimelineSnapshot } from './session-state'

type SessionTimelines = Record<string, RendererAgentTimelineSnapshot>
type TimelineVersion = { generation: symbol; patch?: { before: symbol; ids: readonly string[] } }
const timelineVersions = new WeakMap<SessionTimelines, TimelineVersion>()

// Only a validated delta can carry this identity forward. Replacements and in-place
// preview revisions start a new reading. Keep neither the old timeline nor any items.
const inputVersions = new WeakMap<RendererAgentTimelineSnapshot, { revision: number; generation: symbol }>()

export function timelineInputVersion(timeline: RendererAgentTimelineSnapshot | undefined): symbol | undefined {
  if (!timeline) return
  const version = inputVersions.get(timeline)
  if (version?.revision === timeline.revision) return version.generation
  const generation = Symbol()
  inputVersions.set(timeline, { revision: timeline.revision, generation })
  return generation
}

export function preserveTimelineInputs(before: RendererAgentTimelineSnapshot, next: RendererAgentTimelineSnapshot): void {
  const version = inputVersions.get(before)
  if (version?.revision === before.revision && before.sourceHostId === next.sourceHostId &&
    before.stream?.epoch === next.stream?.epoch && before.bodyAvailable === next.bodyAvailable) {
    inputVersions.set(next, { revision: next.revision, generation: version.generation })
  }
}

/** Exact slots written by the existing Timeline projection owner. Keep no prior projection alive. */
export function patchSessionTimelines(
  before: SessionTimelines,
  updates: Readonly<Record<string, RendererAgentTimelineSnapshot | null>>
): SessionTimelines {
  const ids = Object.keys(updates)
  if (!ids.length) return before
  const next = { ...before, ...updates } as SessionTimelines
  for (const id of ids) if (updates[id] === null) delete next[id]
  let previous = timelineVersions.get(before)
  if (!previous) {
    previous = { generation: Symbol() }
    timelineVersions.set(before, previous)
  }
  timelineVersions.set(next, { generation: Symbol(), patch: { before: previous.generation, ids } })
  return next
}

/** A replacement or skipped version needs an exact read of the requested slots. */
export function changedTimelineIds(before: SessionTimelines, next: SessionTimelines): readonly string[] | undefined {
  const generation = timelineVersions.get(before)?.generation
  const patch = timelineVersions.get(next)?.patch
  return patch && patch.before === generation ? patch.ids : undefined
}
