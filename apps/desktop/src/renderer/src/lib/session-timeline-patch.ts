import type { RendererAgentTimelineSnapshot } from './session-state'

type SessionTimelines = Record<string, RendererAgentTimelineSnapshot>
type TimelineVersion = { generation: symbol; patch?: { before: symbol; ids: readonly string[] } }
const timelineVersions = new WeakMap<SessionTimelines, TimelineVersion>()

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
