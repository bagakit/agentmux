import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AgentTimelineItem } from '@agentmux/core'
import { useConversationView } from '@agentmux/client-ui/use-conversation-view'
import { describeConversationWindow, projectConversationWindow, type ConversationRecord } from '@agentmux/client-ui/conversation-records'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { SessionHistoryReference } from '../../../shared/contracts'
import type { ConversationReadApi } from '../../../shared/conversation-read'
import type { AgentFocusHistoryIdentity } from './agent-focus'
import { desktopConversationDiagnostics } from './conversation-diagnostic-options'
import { createFocusReadingBudget, EMPTY_READING_WINDOW, focusRecordDeleted, type FocusReadingWindow } from './focus-reading-budget'
import { focusTimelineTrackKey } from './focus-history-timeline'
import { EMPTY_FOCUS_WORK_ITEMS, mergeFocusWorkItems } from './focus-work-history'
import { EMPTY_FOCUS_MESSAGES, type FocusTimelinePartition } from './focus-timeline-records'

const EMPTY_PARTITION: FocusTimelinePartition = {
  scope: '', reference: undefined, page: null, timeline: undefined, messages: EMPTY_FOCUS_MESSAGES, work: null,
  loading: false, error: null, observationError: null, held: false, frozen: false
}

type ReaderTarget = {
  scope: string; active: boolean; historical: boolean; runtimeId: string | null | undefined
  port: ConversationReadApi | undefined; reference: SessionHistoryReference | undefined
  presentationReference: SessionHistoryReference | undefined
}

/** Each admitted Context keeps one original public view. Inactive leaves park it without reads. */
const FocusInputSource = memo(function FocusInputSource({ reference, port, runtimeId, presentationReference, scope, active, historical, pinned, onChange }: {
  reference: SessionHistoryReference; port: ConversationReadApi; runtimeId: ReaderTarget['runtimeId']
  presentationReference: SessionHistoryReference | undefined; scope: string; active: boolean; historical: boolean
  pinned: ConversationRecord | undefined; onChange(part: FocusTimelinePartition): void
}) {
  const previous = useRef<readonly ConversationRecord[]>([])
  const view = useConversationView(port, reference, active, { identity: scope,
    diagnostics: desktopConversationDiagnostics('focus-preview'), beforeCommit: frame => {
    if (!pinned || !previous.current.some(record => record.id === pinned.id)) return true
    return projectConversationWindow(frame).records.some(record => record.id === pinned.id && record.event?.revision === pinned.event?.revision)
  } })
  const projection = useMemo(() => view.reading ? describeConversationWindow(view.reading) : null, [view.reading])
  const messages = useMemo(() => projection?.records.filter(record => record.role !== 'process') ?? EMPTY_FOCUS_MESSAGES, [projection])
  previous.current = messages
  useEffect(() => { view.acceptHeld() }, [pinned, view.acceptHeld])
  // A parked reader still owns its page turn. Only a new original window
  // gets another automatic request, even if it opens on the same connection.
  const requestedEarlier = useRef<{ port: ConversationReadApi; windowId: string } | null>(null)
  const windowId = view.snapshot?.window.id, readEarlier = view.earlier
  const earlier = useCallback(() => {
    // A click always turns its own page. Entering history in the same action
    // must not also schedule the automatic turn.
    if (windowId) requestedEarlier.current = { port, windowId }
    return readEarlier()
  }, [port, windowId, readEarlier])
  useEffect(() => {
    if (!historical || !active || !windowId || !view.hasMore || view.loading || view.held) return
    if (requestedEarlier.current?.port === port && requestedEarlier.current.windowId === windowId) return
    // During reconnection the displayed frame may still belong to the old
    // connection. Only the reader that accepted this view can turn its page.
    let current = true
    void view.settle().then(result => {
      if (!current || result?.snapshot !== view.snapshot) return
      requestedEarlier.current = { port, windowId }
      void readEarlier()
    })
    return () => { current = false }
  }, [port, active, historical, windowId, view.snapshot, view.loading, view.held, view.hasMore, view.settle, readEarlier])
  useLayoutEffect(() => {
    onChange({ ...EMPTY_PARTITION, reference, port, runtimeId, presentationReference, scope, frame: view.snapshot ?? undefined,
      page: projection?.historyPage ?? null, timeline: projection?.captured, messages,
      loading: view.loading, error: view.error ? presentError(view.error) : null,
      observationError: view.observationError ? presentError(view.observationError) : null,
      held: !!view.held, frozen: view.historical, earlier, refresh: view.refresh })
  }, [reference, port, runtimeId, presentationReference, scope, projection, messages, view.snapshot, view.loading, view.error,
    view.observationError, view.historical, view.held, view.refresh, earlier, onChange])
  return null
})

/** Park whole accepted frames without reopening inactive readers or issuing private history reads. */
export function useFocusTimelineWindow(target: ReaderTarget, deleted: ReadonlySet<string>,
  pinned: ConversationRecord | undefined, pinnedScope: string | undefined) {
  const { reference, port, runtimeId, presentationReference, scope, active: enabled, historical } = target
  const [window, setWindow] = useState<FocusReadingWindow<FocusTimelinePartition>>(EMPTY_READING_WINDOW)
  const windowRef = useRef(window); windowRef.current = window
  const pin = useRef(pinnedScope); pin.current = pinnedScope
  const selected = useRef(scope); selected.current = scope
  const [admitPartition] = useState(createFocusReadingBudget)
  const revoked = useRef(deleted); revoked.current = deleted
  useLayoutEffect(() => {
    if (!deleted.size) return
    const before = windowRef.current
    const remaining = admitPartition(before, { deleted }, selected.current, pin.current)
    if (remaining !== before) { windowRef.current = remaining; setWindow(remaining) }
  }, [deleted, admitPartition])
  const admit = useCallback((next: FocusTimelinePartition) => {
    if (focusRecordDeleted(revoked.current, next.reference, next.runtimeId)) return
    const result = admitPartition(windowRef.current, next, selected.current, pin.current)
    windowRef.current = result; setWindow(result)
  }, [admitPartition])
  useEffect(() => {
    if (!enabled || !reference || !port || windowRef.current.partitions.has(scope)) return
    admit({ ...EMPTY_PARTITION, reference, port, runtimeId, presentationReference, scope })
  }, [reference, port, runtimeId, presentationReference, scope, enabled, admit])
  const observeWork = useCallback((reference: SessionHistoryReference, items: readonly AgentTimelineItem[], identity: AgentFocusHistoryIdentity | undefined) => {
    // Visible tracks supply already observed work even when there is no
    // selected conversation. This partition has no port and starts no reader.
    if (!items.length) return
    const workScope = JSON.stringify(['work', reference.hostId, reference.agentSessionId])
    const before = windowRef.current.partitions.get(workScope) ?? { ...EMPTY_PARTITION, scope: workScope, reference }
    const merged = mergeFocusWorkItems(before.work?.items ?? EMPTY_FOCUS_WORK_ITEMS, items)
    if (before.work && merged === before.work.items) return
    const identities = new Map(before.work?.identities)
    const tracks = new Map<string, AgentFocusHistoryIdentity | undefined>()
    for (const item of merged) {
      if (!identities.has(item.id)) identities.set(item.id, identity)
      const original = identities.get(item.id)
      tracks.set(focusTimelineTrackKey(reference.agentSessionId, original, reference.hostId), original)
    }
    // mergeFocusWorkItems publishes an ordered, immutable partition.
    admit({ ...before, work: { items: merged, identities, tracks, firstAt: merged[0]!.createdAt, trimmed: before.work?.trimmed ?? false, error: before.work?.error ?? null } })
  }, [admit])
  const current = window.partitions.get(scope) ?? EMPTY_PARTITION
  const readers = [...window.partitions].flatMap(([key, part]) => {
    if (!part.reference || !part.port) return []
    const active = enabled && key === scope
    // Inactive views keep custody of their accepted frame. The selected
    // reader resumes observation through the current connection.
    return [<FocusInputSource key={key} scope={key} active={active} historical={key === scope && historical}
      reference={part.reference} port={active && port ? port : part.port} runtimeId={part.runtimeId}
      presentationReference={part.presentationReference} pinned={key === pinnedScope ? pinned : undefined} onChange={admit} />]
  })
  return { current, window, readers, observeWork }
}
