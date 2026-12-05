import { useEffect, useState } from 'react'
import type { SessionSnapshot } from '../../../shared/contracts'
import { focusActivityEntryTime, focusBucketForSession } from './focus-context'
import { observeAgentSession } from './agent-observation'
import type { CollaborationAgent } from './agent-collaboration'
import { sessionPresentationReplacementPosition } from './session-presentation'

export const COLLABORATION_ACTIVITY_MS = 3200

function sameMapSession(left: SessionSnapshot, right: SessionSnapshot) {
  if (left === right) return true
  const keys = Object.keys(left) as (keyof SessionSnapshot)[]
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) &&
    (key === 'latestOutputBytes' || Object.is(left[key], right[key])))
}

/** The map reads Agent metadata, never the Terminal byte cursor. Keep all other fields live. */
export function createCollaborationSessionSelector() {
  let previous: WeakRef<SessionSnapshot[]> | undefined
  let visible: SessionSnapshot[] | undefined
  return (sessions: SessionSnapshot[]) => {
    const before = previous?.deref() ?? visible
    if (visible && before === sessions) return visible
    previous = new WeakRef(sessions)
    if (visible && before && before.length === sessions.length) {
      const slot = sessionPresentationReplacementPosition(before, sessions)
      if (slot === undefined ? sessions.every((row, index) => sameMapSession(before[index]!, row))
        : sameMapSession(before[slot]!, sessions[slot]!)) return visible
    }
    return visible = sessions
  }
}

/** Original activity facts choose visual weight; no activity is inferred from map use or output. */
export function collaborationAgentPresentation(session: Extract<SessionSnapshot, { kind: 'agent' }>, name?: string): Pick<CollaborationAgent, 'name' | 'tier' | 'lastActivityAt' | 'providerId' | 'executorId'> {
  const bucket = focusBucketForSession(session, false)
  const tier = session.processState === 'exited' && !session.runUnobserved ? 'closed'
    : bucket === 'working' || bucket === 'attention' ? 'active'
      : session.processState === 'running' && observeAgentSession(session, Date.now()).semantic === 'idle' ? 'idle' : 'unknown'
  return { name: name ?? session.label, tier, lastActivityAt: focusActivityEntryTime(session) ?? null, providerId: session.providerId, executorId: session.executorId }
}
/** Read only when admitting an occurrence or explicitly arranging. Live facts
 * keep their existing slot, including a compact member becoming active. */
export function collaborationNodeSize(tier: CollaborationAgent['tier'], step?: CollaborationRecencyStep) {
  return tier === 'closed' || tier === 'idle' && step === 'older' ? { width: 24, height: 24 }
    : tier === 'idle' || tier === 'unknown' ? { width: 154, height: 38 } : { width: 250, height: 94 }
}
export const collaborationCardSlot = (box: { width: number; height: number }) => box.width >= 250 && box.height >= 94

/** Three steps the eye can actually rank. A continuous curve flattens after a day. */
export type CollaborationRecencyStep = 'recent' | 'today' | 'older' | 'unknown'
const HOUR = 3_600_000
/** One coarse clock per visible map. Steps are an hour apart, so a minute tick
 * keeps nodes and endpoints on the same step without per-frame time reads. */
export function useCollaborationRecencyClock(visible: boolean) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!visible) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [visible])
  return now
}
/** Observed activity first; a retired member has only its retirement record. */
const validTime = (value: number | null | undefined): value is number =>
  value != null && Number.isSafeInteger(value) && value > 0 && value <= 8.64e15
/** Recency weighs ink inside the stable slot; it never feeds layout geometry. The map clock
 * ticks once a minute while facts carry their own fresh time, so a fact newer than the clock
 * is the newest there is, not an unknown one. */
export function collaborationRecencyStep(agent: CollaborationAgent | undefined, now: number): CollaborationRecencyStep {
  const at = validTime(agent?.lastActivityAt) ? agent.lastActivityAt : agent?.retiredAt
  if (!validTime(at)) return 'unknown'
  const age = now - at
  return agent?.tier === 'active' || age < HOUR ? 'recent' : age < 24 * HOUR ? 'today' : 'older'
}
/** Face diameter per step, in world px at full identity. Runnable faces sit on a disc;
 * closed faces have none and fit the closed slot, so their whole scale is one step smaller. */
const FACE = { runnable: { recent: 22, today: 18, older: 14 }, closed: { recent: 18, today: 15, older: 12 } } as const
const DISC = 6
/** The largest glyph a confirmed-closed slot draws; the geometry owner reads this one value. */
export const COLLABORATION_CLOSED_FACE_MAX = FACE.closed.recent

/** One visual glyph contract, shared by its body, endpoints, legend and settings preview. */
export function collaborationAgentGlyph(agent: CollaborationAgent | undefined, step: CollaborationRecencyStep) {
  // Keep the neutral footprint for undated members without assigning them an age.
  const weight = step === 'unknown' ? agent?.tier === 'active' ? 'recent' : 'older' : step
  const closed = agent?.tier === 'closed', icon = FACE[closed ? 'closed' : 'runnable'][weight]
  const radius = closed ? icon / 2 : icon / 2 + DISC / 2
  return { icon, closed, distant: weight === 'older' && agent?.tier !== 'active', overviewRadius: radius, pointRadius: radius }
}

/** Retirement time is a lifecycle record, not observed activity; say which one is shown. */
export function collaborationRecencyLabel(agent: CollaborationAgent | undefined) {
  if (validTime(agent?.lastActivityAt)) return `Last activity ${new Date(agent.lastActivityAt).toLocaleString()}`
  return validTime(agent?.retiredAt) ? `Retired ${new Date(agent.retiredAt).toLocaleString()}` : 'Activity time unknown'
}

export const collaborationAgentName = (agent: CollaborationAgent | undefined) => agent?.name ?? agent?.context?.name ?? agent?.sessionId ?? ''
