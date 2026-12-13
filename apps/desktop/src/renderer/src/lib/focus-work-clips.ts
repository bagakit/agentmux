import { storedTimelineFrame, type Keyframe } from './timeline-keyframes'
import { splitPastedImageReferences } from '@agentmux/core/pasted-images'
import type { TimelineFrame } from './timeline-film'
import { parseAgentMuxMessagePrefix } from '@agentmux/core/agent-message-render'
import type { AgentConversationRecord } from '@agentmux/core/conversation'
import { capturedTimelineExcerpt } from '@agentmux/core/timeline'
import { capturedClipHints } from './captured-timeline-presentation'
import type { FocusWorkInterval } from './focus-work-history'

export type FocusClipCue = {
  at: number
  runId: string | undefined
  source: 'Query' | 'Reply' | 'Keyframe'
  text: string
  image: boolean
  frames?: readonly TimelineFrame[]
}

export const EMPTY_CLIP_CUES: readonly FocusClipCue[] = []

export type FocusFrameSource = (record: AgentConversationRecord) => readonly TimelineFrame[]

/** The time proves coincidence, not causation. Only eligible records can
 * contribute a lazy resource reference. This projection never reads bytes. */
export function focusClipCues(records: readonly AgentConversationRecord[], sessionId: string, framesFor?: FocusFrameSource): readonly FocusClipCue[] {
  const cues: FocusClipCue[] = []
  for (const record of records) {
    const { original, author, contentParts, input, recordedAt: at } = record
    if (record.agentSessionId !== sessionId || at === undefined || !Number.isFinite(at) ||
        record.role !== 'message' || original.kind === 'deferred' || input?.declaredTrigger) continue
    const query = record.kind === 'user-message' && author?.kind === 'human'
    const reply = record.kind === 'assistant-message' && !input && author?.kind === 'agent' && author.agentSessionId === sessionId
    if (!query && !reply) continue
    const captured = original.kind === 'captured' ? original.item : undefined
    const native = original.kind === 'native' ? original.item : undefined
    const hints = captured && capturedClipHints(captured)
    if (captured?.contentEligibility === 'private' || captured?.contentEligibility === 'unconfirmed' ||
        hints?.displaySkipClip || captured?.a2aNotificationId || native?.conversation?.adoptedInput?.trigger ||
        (reply && (captured && captured.status !== 'complete' || native?.messagePhase === 'progress'))) continue
    const hidden = (part: typeof contentParts[number]) => part.contentRole !== undefined ||
      part.contentEligibility === 'private' || part.contentEligibility === 'unconfirmed'
    if (contentParts.some(hidden) || input?.contentParts.some(hidden) || native?.contentParts.some(hidden)) continue
    const key = captured?.inputRef ?? native?.conversation?.adoptedInput?.key ?? input?.inputRef
    if (key && key.agentSessionId !== sessionId) continue
    const frames = framesFor?.(record)
    const image = !!(frames?.length || input?.inputImages?.length || hints?.displayHasImage ||
      contentParts.some(part => part.kind === 'resource' && part.resourceType === 'image'))
    // Parse the complete reading envelope before clipping. Its declaration
    // is presentation only and never supplies missing author or Run evidence.
    const body = parseAgentMuxMessagePrefix(record.content)?.body ?? record.content
    const excerpt = body.includes('/.agentmux/pasted/')
      ? splitPastedImageReferences(body.slice(0, 16384)).flatMap(part => part.kind === 'text' ? [part.text] : []).join(' ')
      : body
    const text = capturedTimelineExcerpt(excerpt)?.replace(/\s+/gu, ' ').trim() || (image ? 'Image attachment' : '')
    if (text) cues.push({ at, runId: key?.expectedRun.runId ?? hints?.displayRunId, source: query ? 'Query' : 'Reply', text, image, ...(frames?.length ? { frames } : {}) })
  }
  return cues.length ? cues.sort((a, b) => a.at - b.at) : EMPTY_CLIP_CUES
}

export function addFocusKeyframes(cues: readonly FocusClipCue[], frames: readonly Keyframe[]): readonly FocusClipCue[] {
  if (!frames.length) return cues
  const combined = cues.slice()
  for (const frame of frames) combined.push({ at: frame.at, runId: frame.source, source: 'Keyframe',
    text: 'Terminal snapshot', image: true, frames: [storedTimelineFrame(frame)] })
  return combined.sort((a, b) => a.at - b.at)
}

type ClipSpan = Pick<FocusWorkInterval, 'startAt' | 'endAt' | 'end'> & { run: { runId: string } | undefined }

/** Sweep original, half-open work intervals once. An ambiguous overlap has
 * no owner unless the original input identifies a unique Run. */
export function matchFocusClipCues<T extends ClipSpan>(spans: T[], cues: readonly FocusClipCue[], now: number) {
  const result = new Map<T, FocusClipCue>()
  if (!cues.length || !spans.length) return result
  const ordered = spans.filter(span => span.end === 'current' || span.end === 'state-change' || span.end === 'run-ended')
    .sort((a, b) => a.startAt - b.startAt)
  const open = new Set<T>()
  let index = 0
  for (const cue of cues) {
    if (cue.at > now) break
    while (index < ordered.length && ordered[index]!.startAt <= cue.at) open.add(ordered[index++]!)
    let owner: T | undefined
    for (const span of open) {
      if (span.end !== 'current' && (span.endAt === null || span.endAt <= cue.at)) { open.delete(span); continue }
      if (cue.runId !== undefined && span.run?.runId !== cue.runId) continue
      if (owner) { owner = undefined; break }
      owner = span
    }
    if (!owner) continue
    const prior = result.get(owner)
    const caption = prior && (prior.source === 'Query' || cue.source === 'Keyframe') ? prior : cue
    if (!prior?.frames && !cue.frames) { result.set(owner, caption); continue }
    // Keep the first query as caption, but preserve other same-interval
    // attachments in time order. The strip and viewer share a six-frame cap.
    const frames = [...prior?.frames ?? []]
    for (const frame of cue.frames ?? []) {
      if (frames.length === 6) break
      if (!frames.some(other => other.key === frame.key)) frames.push(frame)
    }
    result.set(owner, { ...caption, image: true, frames })
  }
  return result
}
