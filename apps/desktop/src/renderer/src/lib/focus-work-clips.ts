import { storedTimelineFrame, type Keyframe } from './timeline-keyframes'
import { splitPastedImageReferences } from '@agentmux/core/pasted-images'
import type { TimelineFrame } from './timeline-film'
import { parseAgentMuxMessagePrefix } from '@agentmux/core/agent-message-render'
import type { AgentConversationRecord } from '@agentmux/core/conversation'
import { capturedTimelineExcerpt } from '@agentmux/core/timeline'
import { looksLikeMarkdown, markdownCaption } from '@agentmux/client-ui/agent-markdown'
import { capturedClipHints } from './captured-timeline-presentation'
import type { FocusTimelineMail } from './focus-timeline-mail'
import type { FocusWorkInterval } from './focus-work-history'

export type FocusClipCue = {
  recordId?: string
  at: number
  runId: string | undefined
  source: 'Query' | 'Reply' | 'Keyframe' | 'Observation'
  text: string
  /** Whitespace-normalized grouping key when the excerpt retains block boundaries. */
  groupText?: string
  image: boolean
  attachmentOnly?: boolean
  frames?: readonly TimelineFrame[]
}

export const EMPTY_CLIP_CUES: readonly FocusClipCue[] = []

/** Compact plain-text surfaces, e.g. a frame's accessible name. */
export function focusExcerptLabel(text: string) {
  return looksLikeMarkdown(text) ? markdownCaption(text).replace(/\s+/gu, ' ').trim() || text : text
}

export type FocusFrameSource = (record: AgentConversationRecord) => readonly TimelineFrame[]

/** Use the same bounded text for a clip and for a name derived from its prompt. */
export function focusClipText(body: string) {
  if (!body.includes('/.agentmux/pasted/')) return body
  return splitPastedImageReferences(body.slice(0, 16384)).flatMap(part => part.kind === 'text' ? [part.text] : []).join(' ').trim()
}

export function hasHiddenParts({ contentParts, input, original, records }: AgentConversationRecord) {
  const hidden = (part: typeof contentParts[number]) => part.contentRole !== undefined ||
    part.contentEligibility === 'private' || part.contentEligibility === 'unconfirmed'
  return (original.kind === 'captured' && (original.item.contentEligibility === 'private' || original.item.contentEligibility === 'unconfirmed')) ||
    contentParts.some(hidden) || input?.contentParts.some(hidden) ||
    (original.kind === 'native' && original.item.contentParts.some(hidden)) ||
    records?.some(({ original: source }) => source.kind === 'native'
      ? source.item.contentParts.some(hidden)
      : source.item.contentEligibility === 'private' || source.item.contentEligibility === 'unconfirmed')
}

/** The caller must establish reading eligibility before extracting text. */
export function focusBodyExcerpt(content: string) {
  const body = parseAgentMuxMessagePrefix(content)?.body ?? content
  return capturedTimelineExcerpt(focusClipText(body))?.trim()
}

// A peer can speak in the conversation. This excerpt alone never establishes
// authorship of work or an outbound message on another track.
export function focusPeerExcerpt(record: AgentConversationRecord) {
  const { original, input, author } = record
  if (record.role !== 'message' || author?.kind !== 'agent' || author.agentSessionId === record.agentSessionId ||
    original.kind === 'deferred' || input?.declaredTrigger || hasHiddenParts(record)) return
  if (original.kind === 'captured') {
    const item = original.item
    if (item.a2aNotificationId || capturedClipHints(item)?.displaySkipClip) return
  }
  if ((original.kind === 'native' && original.item.conversation?.adoptedInput?.trigger) ||
      record.records?.some(({ original: source }) => source.kind === 'captured' &&
        (source.item.a2aNotificationId || capturedClipHints(source.item)?.displaySkipClip))) return
  return focusBodyExcerpt(record.content)
}

export function focusClipInput({ original, input }: AgentConversationRecord) {
  const captured = original.kind === 'captured' ? original.item : undefined
  const native = original.kind === 'native' ? original.item : undefined
  const key = captured?.inputRef ?? native?.conversation?.adoptedInput?.key ?? input?.inputRef
  const hints = captured && capturedClipHints(captured)
  return { key, hints, runId: key?.expectedRun.runId ?? hints?.displayRunId }
}

/** The time proves coincidence, not causation. Only eligible records can
 * contribute a lazy resource reference. This projection never reads bytes. */
export function focusClipCues(records: readonly AgentConversationRecord[], sessionId: string, framesFor?: FocusFrameSource): readonly FocusClipCue[] {
  const cues: FocusClipCue[] = []
  for (const record of records) {
    const { original, author, contentParts, input, recordedAt: at } = record
    if (record.agentSessionId !== sessionId || at === undefined || !Number.isFinite(at) ||
        original.kind === 'deferred' || input?.declaredTrigger) continue
    const captured = original.kind === 'captured' ? original.item : undefined
    if (captured && captured.agentSessionId !== sessionId) continue
    const query = record.role === 'message' && record.kind === 'user-message' && author?.kind === 'human'
    const assistant = record.kind === 'assistant-message' && !input
    const reply = assistant && record.role === 'message' && author?.kind === 'agent' && author.agentSessionId === sessionId
    // A collected snapshot can describe the interval, never a speaker or a message endpoint.
    const observation = assistant && record.role === 'observation' && author?.kind === 'unknown' &&
      captured?.kind === 'assistant_message' && (!captured.turnOutcome || captured.turnOutcome.status === 'completed')
    if (!query && !reply && !observation) continue
    const native = original.kind === 'native' ? original.item : undefined
    const { key, hints, runId } = focusClipInput(record)
    if (hints?.displaySkipClip || captured?.a2aNotificationId || native?.conversation?.adoptedInput?.trigger ||
        (assistant && (captured && captured.status !== 'complete' || native?.messagePhase === 'progress'))) continue
    if (hasHiddenParts(record)) continue
    if (key && key.agentSessionId !== sessionId) continue
    const frames = observation ? undefined : framesFor?.(record)
    const image = !observation && !!(frames?.length || input?.inputImages?.length || hints?.displayHasImage ||
      contentParts.some(part => part.kind === 'resource' && part.resourceType === 'image'))
    // Parse the complete reading envelope before clipping. Its declaration
    // is presentation only and never supplies missing author or Run evidence.
    // Preserve block boundaries in the bounded source until Markdown has
    // been read. Only mounted captions need the actual parser.
    const excerpt = focusBodyExcerpt(record.content)
    const normalized = excerpt?.replace(/\s+/gu, ' ')
    const text = excerpt?.includes('\n') && looksLikeMarkdown(excerpt) ? excerpt : normalized
    if (text || image) cues.push({ recordId: record.id, at, runId, source: query ? 'Query' : reply ? 'Reply' : 'Observation',
      text: text || 'Image attachment', ...(normalized && normalized !== text && { groupText: normalized }),
      ...(!text && { attachmentOnly: true }), image, ...(frames?.length ? { frames } : {}) })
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

type CueSource = Exclude<FocusClipCue['source'], 'Observation'>
export function isSpokenCue(cue: FocusClipCue): cue is FocusClipCue & { source: 'Query' | 'Reply' } {
  return cue.source === 'Query' || cue.source === 'Reply'
}
type Shot = { frame: TimelineFrame; source: CueSource; at: number; text: string; order: number }
export type FocusClip = FocusClipCue & {
  dialogue: readonly FocusClipCue[]
  query?: FocusClipCue
  reply?: FocusClipCue
  counts: Record<CueSource, number>
  cover?: { source: CueSource; slots: number[] }
  shots: readonly Shot[]
}

// Keep each message addressable even outside a working interval. The caller
// indexes only the original reader partition, never a different Host's cache.
export function focusMessageCues(cues: readonly FocusClipCue[]) {
  const messages = new Map<string, FocusClipCue>()
  for (const cue of cues) if (cue.recordId && isSpokenCue(cue)) messages.set(cue.recordId, cue)
  return messages
}

const filmPriority: CueSource[] = ['Query', 'Reply', 'Keyframe']
const frameLimit = 6

/** One policy for work spans, individual image markers and dense groups.
 * The cover prioritizes authored media. The reel stays in recording order.
 * Retain only small excerpts and lazy frame coordinates, never the history. */
export function focusClipStory(cues: readonly FocusClipCue[]): FocusClip | undefined {
  if (!cues.length) return undefined
  let order = 0
  const counts = { Query: 0, Reply: 0, Keyframe: 0 }
  const bySource: Record<CueSource, Shot[]> = { Query: [], Reply: [], Keyframe: [] }
  let query: FocusClipCue | undefined, reply: FocusClipCue | undefined, observation: FocusClipCue | undefined
  for (const cue of cues) {
    if (cue.source === 'Observation') { observation = cue; continue }
    counts[cue.source]++
    if (cue.source === 'Query') query ??= cue
    if (cue.source === 'Reply') reply = cue
    const group = bySource[cue.source]
    for (const frame of cue.frames ?? []) {
      if (group.length >= frameLimit) break
      if (!group.some(shot => shot.frame.key === frame.key)) group.push({ frame, source: cue.source, at: cue.at, text: cue.text, order: order++ })
    }
  }
  // Reading order and the cover are independent. A screenshot-only reply
  // should not erase the question that explains this interval.
  const caption = reply && !reply.attachmentOnly ? reply : query ?? reply ?? observation ?? cues[0]!
  const source = filmPriority.find(kind => bySource[kind].length)
  // Retain the opening question and a bounded tail of already qualified excerpts.
  const spoken = cues.filter(isSpokenCue)
  const dialogue = spoken.length <= 12 ? spoken : [spoken[0]!, ...spoken.slice(-11)]
  const story = { ...caption, dialogue, ...(query && { query }), ...(reply && { reply }), counts }
  if (!source) return { ...story, shots: [] }
  // Reserve room for a reply even after a large upload. Auto captures
  // never displace an original image. Keep equal timestamps stable.
  const shots = bySource.Query.slice(0, frameLimit - (bySource.Reply.length ? 1 : 0))
  for (const group of [bySource.Reply, bySource.Keyframe]) for (const shot of group) {
    if (shots.length === frameLimit) break
    if (!shots.some(item => item.frame.key === shot.frame.key)) shots.push(shot)
  }
  shots.sort((a, b) => a.at - b.at || a.order - b.order)
  const slots = shots.flatMap((shot, i) => shot.source === source ? [i] : []).slice(0, 3)
  return { ...story, image: true, frames: shots.map(shot => shot.frame), shots, cover: { source, slots } }
}

type ClipSpan = Pick<FocusWorkInterval, 'startAt' | 'endAt' | 'end'> & { run: { runId: string } | undefined }

/** Sweep original, half-open work intervals once. An ambiguous overlap has
 * no owner unless the original input identifies a unique Run. */
export function groupClipEvents<T extends ClipSpan, C extends Pick<FocusClipCue, 'at' | 'runId'>>(
  spans: readonly T[], cues: readonly C[], now: number
) {
  const groups = new Map<T, C[]>()
  if (!cues.length || !spans.length) return groups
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
    const group = groups.get(owner)
    if (group) group.push(cue)
    else groups.set(owner, [cue])
  }
  return groups
}

export function matchFocusClipCues<T extends ClipSpan>(spans: readonly T[], cues: readonly FocusClipCue[], now: number) {
  const result = new Map<T, FocusClip>()
  for (const [span, group] of groupClipEvents(spans, cues, now)) result.set(span, focusClipStory(group)!)
  return result
}

export type FocusClipMail = {
  latest: FocusTimelineMail
  count: number
  entries: readonly FocusTimelineMail[]
}

// Mail is a separate reading aid, never a Query, Reply or new work event.
// The original input dates a receipt, even when it followed a delayed send.
export function matchFocusClipMail(spans: readonly FocusWorkInterval[], mail: readonly FocusTimelineMail[], now: number) {
  const result = new Map<FocusWorkInterval, FocusClipMail>()
  if (!mail.length || !spans.length) return result
  const ordered = mail.filter(item => item.runId && Number.isFinite(item.at)).sort((a, b) => a.at - b.at)
  for (const [span, group] of groupClipEvents(spans, ordered, now)) {
    if (!span.startKnown || span.end === 'current') continue
    const sent = group.filter(item => item.direction === 'sent')
    const messages = sent.length ? sent : group
    // Keep the same preview budget as dialogue, including the latest line
    // named on the clip. Incoming text stays behind its own direction label.
    const entries = messages.length <= 12 ? messages : [messages[0]!, ...messages.slice(-11)]
    result.set(span, { latest: messages.at(-1)!, count: messages.length, entries })
  }
  return result
}
