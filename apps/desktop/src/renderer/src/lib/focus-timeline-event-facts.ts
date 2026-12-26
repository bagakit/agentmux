import type { FocusMessageLine } from './focus-message-context'
import { focusExcerptLabel, isSpokenCue, type FocusClipCue, type FocusClip, type FocusClipMail } from './focus-work-clips'
import { formatDuration } from '@agentmux/client-ui/conversation-time'
import type { AgentFocusHistoryIdentity } from './agent-focus'
import type { FocusVisit } from './focus-time-window'
import type { FocusWorkInterval } from './focus-work-history'
import type { FocusTimeFormatters } from './focus-timeline-ruler'

/** A disposable description of facts already in this track, never a history read. */
export type FocusTimelineEventFacts = {
  kind: 'work' | 'focus' | 'live' | 'gap' | 'messages'
  name: string
  event: string
  time: string
  duration?: string
  lines?: { source: 'Query' | 'Reply'; text: string; at: string; count: number }[]
  dialogue?: ({ source: 'Query' | 'Reply'; text: string; at: string } |
    { source: 'Sent' | 'Received'; peer: string; text: string; at: string })[]
  nearby?: readonly FocusMessageLine[]
  recap?: string
  omitted?: number
  frames?: FocusClipCue['frames']
  project: string
  note: string
}

const known = (value: number | null | undefined): value is number => value != null && Number.isFinite(value)
const stamp = (value: number | null | undefined, time: FocusTimeFormatters) => known(value) ? time.detailed(value) : 'Time not recorded'

export function focusVisitFacts(segment: FocusVisit, time: FocusTimeFormatters): FocusTimelineEventFacts {
  const bounded = known(segment.focusedAt) && known(segment.end) && segment.end >= segment.focusedAt
  return {
    kind: 'focus', name: segment.identity?.name ?? 'Retained Context', event: 'Focus visit',
    time: `${stamp(segment.focusedAt, time)} → ${known(segment.end) ? stamp(segment.end, time) : 'Next focus not recorded'}`,
    ...(bounded ? { duration: formatDuration(segment.end! - segment.focusedAt) } : {}),
    project: segment.identity?.project ? `Observed project · ${segment.identity.project.name}` : 'Project not recorded',
    note: 'Focus record · Until the next recorded focus, not Run duration'
  }
}

/** Co-occurrence in this interval is the only relationship asserted. */
export function focusClipDetails(clip: FocusClip, time: FocusTimeFormatters) {
  const lines: NonNullable<FocusTimelineEventFacts['lines']> = []
  // Two different speakers need no expansion. Preserve recorded order even
  // when the interval opens with a reply, or both times are identical.
  const leads = clip.query && clip.reply && clip.dialogue.length === 2 ? clip.dialogue : [clip.query, clip.reply]
  for (const cue of leads) {
    if (!cue || !isSpokenCue(cue)) continue
    lines.push({ source: cue.source, text: cue.text, at: time.clock(cue.at), count: clip.counts[cue.source] })
  }
  return {
    ...(lines.length && { lines }),
    ...(clip.dialogue.length > lines.length && {
      recap: clip.text,
      dialogue: clip.dialogue.flatMap(cue => !isSpokenCue(cue) ? [] : [{ source: cue.source, text: cue.text, at: time.clock(cue.at) }]),
      omitted: clip.counts.Query + clip.counts.Reply - clip.dialogue.length
    }),
    ...(clip.shots.length && { frames: clip.shots.map(({ frame, source, at, text }) =>
      source === 'Keyframe' ? frame : { ...frame, label: `${source} · ${time.clock(at)} · ${clip.counts[source] > 1 ? focusExcerptLabel(text) : frame.label}` }) })
  }
}

export function focusWorkingFacts(segment: Pick<FocusWorkInterval, 'startAt' | 'startKnown' | 'endAt' | 'end'>, time: FocusTimeFormatters, identity: AgentFocusHistoryIdentity | undefined,
  current: { name: string; project?: string | undefined } | undefined, now: number, cue?: FocusClip, mail?: FocusClipMail): FocusTimelineEventFacts {
  const active = segment.end === 'current' && current !== undefined
  const through = active ? now : segment.endAt
  const complete = segment.end === 'state-change' || segment.end === 'run-ended' || active
  const bounded = complete && known(segment.startAt) && known(through) && through >= segment.startAt
  const endings = { 'state-change': 'State changed', 'run-ended': 'Run ended', 'observation-gap': 'Observation gap', unknown: 'End not recorded', current: 'Currently working' }
  return {
    kind: 'work', name: active ? current.name : identity?.name ?? (current ? `${current.name} · Current Context` : 'Recorded Context'),
    event: cue?.source === 'Observation' ? `Reply snapshot · Author unknown · ${time.clock(cue.at)}` : 'Working observation',
    ...(cue?.source === 'Observation' && { recap: cue.text }),
    ...(cue ? focusClipDetails(cue, time) : mail && {
      dialogue: mail.entries.map(item => ({
        source: item.direction === 'sent' ? 'Sent' as const : 'Received' as const,
        peer: item.peer, text: item.excerpt, at: time.clock(item.at)
      })),
      omitted: mail.count - mail.entries.length
    }),
    time: `${segment.startKnown ? 'Started' : 'Observed'} ${stamp(segment.startAt, time)} → ${active ? 'Now' : known(segment.endAt) ? stamp(segment.endAt, time) : 'End not recorded'}`,
    ...(bounded ? { duration: `${segment.startKnown ? '' : 'Observed for at least '}${formatDuration(through! - segment.startAt)}` } : {}),
    project: active && current.project ? `Current project · ${current.project}` : identity?.project ? `Observed Context project · ${identity.project.name}` : 'Project not recorded',
    note: `${endings[segment.end]}${segment.startKnown ? '' : ' · Start not recorded'} · State observation, not Run duration`
  }
}

export function focusLiveFacts(name: string, state: string | undefined, project: string | undefined, now: number, time: FocusTimeFormatters): FocusTimelineEventFacts {
  return { kind: 'live', name, event: 'Run online now', time: stamp(now, time),
    project: project ? `Current project · ${project}` : 'Current project not recorded',
    note: `${state ?? 'Activity not recorded'} · Run start not recorded` }
}

export function focusGapFacts(name: string, at: number | undefined, time: FocusTimeFormatters): FocusTimelineEventFacts {
  return { kind: 'gap', name, event: 'Observation gap', time: stamp(at, time), project: 'Project not recorded',
    note: 'Working start and end not recorded · This does not prove inactivity' }
}
