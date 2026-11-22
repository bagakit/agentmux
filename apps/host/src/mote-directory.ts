import { PMO_TEAMS_TOPIC_ID, type MoteArchiveState, type ScratchTopicSnapshot } from './mote-topic-model.js'

export type MoteDirectoryView = 'all' | 'new-targets'

export function isMoteDirectoryEntry(topic: ScratchTopicSnapshot): boolean {
  return topic.id === PMO_TEAMS_TOPIC_ID || topic.kind === 'mote' ||
    (topic.kind === undefined && (topic.soul !== undefined || topic.moteArchive !== undefined))
}

/** A view of the original directory. Unknown archive reads preserve existing eligibility. */
export function isMoteNewTarget(topic: ScratchTopicSnapshot, confirmedMote = false): boolean {
  return (confirmedMote || isMoteDirectoryEntry(topic)) && topic.moteArchive?.state !== 'archived'
}

export function moteDirectoryTopics(topics: readonly ScratchTopicSnapshot[], view: MoteDirectoryView): ScratchTopicSnapshot[] {
  return topics.filter(topic => view === 'all' ? isMoteDirectoryEntry(topic) : isMoteNewTarget(topic))
}

export function moteArchiveIssue(topic: ScratchTopicSnapshot | undefined): string | undefined {
  return topic?.moteArchive?.state === 'unknown' ? topic.moteArchive.issue : topic?.moteArchiveIssue
}

/** Preserve the most recent observation separately from any prior confirmed archive receipt. */
export function observeMoteArchive(current: MoteArchiveState | undefined, previous: ScratchTopicSnapshot | undefined, readError?: string) {
  if (current && current.state !== 'unknown') return { moteArchive: current }
  const issue = current?.issue ?? readError
  const last = previous?.moteArchive
  if (issue && last && last.state !== 'unknown') return { moteArchive: last, moteArchiveIssue: issue }
  return current ? { moteArchive: current }
    : issue && previous && isMoteDirectoryEntry(previous) ? { moteArchive: { state: 'unknown' as const, issue } } : {}
}
