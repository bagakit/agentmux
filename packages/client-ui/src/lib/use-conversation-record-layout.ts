import type { ConversationOutlineRow } from '@agentmux/core/conversation'
import { selectedConversationReadingNode } from './conversation-reading-anchor.js'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useClientUiOwnerDocument } from '../overlay-host.js'
import { ConversationBodyWork, conversationReadingNode, conversationScrollParent, type ConversationReadingGeometry } from './conversation-body-work.js'
import { conversationRecordId, conversationRevision } from '@agentmux/core/conversation'
import type { ConversationRecord } from './conversation-records.js'
import { conversationPresentationKey, projectConversationRecordSequence, type ConversationSequence, type ConversationSequenceInsertion } from './conversation-record-sequence.js'
import { conversationRangeIntersects, useConversationReadingSelection } from './use-conversation-reading-selection.js'

export type ConversationPresentationFrame = { outline?: readonly ConversationOutlineRow[] | undefined; records: readonly ConversationRecord[]; originalRecords: readonly ConversationRecord[] }
/** Exact detail state remounts with its original versions; rendering and focus protection share this identity. */
export function conversationDeferredMountKey(record: ConversationRecord): string | undefined {
  return record.deferred ? JSON.stringify([record.executionHostId, record.sourceHostId,
    record.deferred.records.map(source => [source.id, source.revision])]) : undefined
}
type Placement = { version: string; parent: string | undefined; mount?: string | undefined }
type LayoutProjection = { sequence: ConversationSequence; placements: Map<string, Placement> }
type PreparedProjection = { source: string; baseline: ConversationSequence;
  boundary: string | undefined; positions: string; projection: LayoutProjection; preserveAnchor: boolean }
const version = (record: ConversationRecord): string => JSON.stringify([
  conversationRecordId({ agentSessionId: record.agentSessionId, ...(record.sourceHostId ? { hostId: record.sourceHostId } : {}), source: record.source }),
  record.role, record.event?.revision ?? conversationRevision(record.original.item), record.records?.map(original => [original.id, original.revision])
])
function placements(records: ConversationPresentationFrame['records'], sequence: ConversationSequence): Map<string, Placement> {
  const result = new Map<string, Placement>(records.map(record => {
    const key = conversationPresentationKey(record)
    return [key, { version: version(record), parent: sequence.groups.get(key), mount: conversationDeferredMountKey(record) }] as const
  }))
  const anchor = (key: string, parent?: string, version = key) => result.set(JSON.stringify(['anchor', key]), { version, parent })
  for (const row of sequence.rows) {
    if (row.kind === 'process') {
      result.set(row.id, { version: JSON.stringify(row.entries.map(entry => entry.kind === 'record'
        ? [conversationPresentationKey(entry.record), version(entry.record)] : ['anchor', entry.kind === 'boundary' ? 'history-boundary' : entry.insertion.key])), parent: undefined })
      for (const entry of row.entries) {
        if (entry.kind === 'anchor') anchor(entry.insertion.key, row.id)
        else if (entry.kind === 'boundary') anchor('history-boundary', row.id)
      }
    } else if (row.kind === 'anchor') {
      anchor(row.insertion.key, undefined, row.insertion.group?.revision)
      for (const peer of row.insertion.peers ?? []) {
        result.get(conversationPresentationKey(peer.record))!.parent = row.insertion.key
        for (const key of peer.before) anchor(key, row.insertion.key)
        if (peer.boundary) anchor('history-boundary', row.insertion.key)
      }
    }
    else if (row.kind === 'boundary') anchor('history-boundary')
  }
  return result
}
function projectLayout(frame: ConversationPresentationFrame, source: string, baseline: ConversationSequence | undefined,
  boundary: string | undefined, anchors: readonly ConversationSequenceInsertion[]): LayoutProjection {
  const { records } = frame
  const groups: ConversationSequenceInsertion[] = []
  const embedded = new Set<string>()
  const peerSlots = new Set<string>()
  if (frame.outline) {
    for (const row of frame.outline) if (row.kind === 'group') for (const peer of row.group.peers ?? []) embedded.add(peer.eventId)
    const byEvent = new Map(records.map(record => [record.event?.id, record]))
    const originalKeys = new Map(records.map(record => [record.event?.id, conversationPresentationKey(record)]))
    let beforeRecordId: string | undefined
    for (const row of frame.outline) {
      if (row.kind === 'unit') {
        if (!embedded.has(row.unit.event.id)) beforeRecordId = originalKeys.get(row.unit.event.id) ?? beforeRecordId
      } else {
        const peers = row.group.peers?.flatMap(peer => {
          const record = byEvent.get(peer.eventId)
          if (!record) return []
          const key = conversationPresentationKey(record)
          const before = anchors.filter(anchor => anchor.beforeRecordId === key).map(anchor => anchor.key)
          for (const slot of before) peerSlots.add(slot)
          return [{ after: peer.after, record, before, boundary: boundary === key }]
        })
        groups.push({ key: row.group.id, group: row.group, ...(peers?.length ? { peers } : {}), ...(beforeRecordId ? { beforeRecordId } : {}) })
      }
    }
    groups.reverse()
  }
  const slots = anchors.filter(anchor => !peerSlots.has(anchor.key)).map(({ key, beforeRecordId, role }) => ({ key, ...(beforeRecordId === undefined ? {} : { beforeRecordId }), ...(role === undefined ? {} : { role }) }))
  const standalone = new Set(baseline?.rows.flatMap(row => row.kind === 'record' ? [conversationPresentationKey(row.record)] : []))
  const outer = embedded.size ? records.filter(record => !record.event || !embedded.has(record.event.id)) : records
  const sequence = projectConversationRecordSequence(outer, source, baseline?.groups, boundary, [...groups, ...slots], standalone)
  return { sequence, placements: placements(records, sequence) }
}
export type ConversationPresentationController = {
  canPresent: (frame: ConversationPresentationFrame, options?: { beforeRecordId?: string; preserveAnchor?: boolean }) => boolean
}
export type ConversationPresentationPort = {
  controller: { current: ConversationPresentationController | null }
  pending: boolean
  watchSelection?: boolean
  onRelease: () => void
  /** Explicit navigation invalidates anchor retention, never a selected version. */
  intent?: unknown
}
type Protection = 'selection' | 'focus' | 'anchor' | null
function readingNode(node: HTMLElement): HTMLElement | null {
  return conversationReadingNode(node)
}
function protection(root: HTMLElement | null, previous: ReadonlyMap<string, Placement>, incoming: ReadonlyMap<string, Placement>, preserveAnchor: boolean): Protection {
  const document = root?.ownerDocument, selection = document?.defaultView?.getSelection()
  const candidate = selection && !selection.isCollapsed && selection.rangeCount ? selection.getRangeAt(0) : null
  const range = root && candidate && conversationRangeIntersects(root, candidate) ? candidate : null
  const focused = document?.activeElement
  if (range || focused && focused !== document?.body && root?.contains(focused)) {
    for (const node of root?.querySelectorAll<HTMLElement>('[data-conversation-layout-key]') ?? []) {
      const key = node.dataset.conversationLayoutKey!, prior = previous.get(key), next = incoming.get(key)
      // An outline child owns its disclosed headers and exact bodies. Only its
      // shell belongs to this transaction, so unchanged child nodes stay readable.
      if (!prior && !next && node.closest('[data-conversation-process-group]')) continue
      if (prior && next && prior.version === next.version && prior.parent === next.parent && prior.mount === next.mount) continue
      const protectedNode = node.hasAttribute('data-conversation-process-group') && !next ? node : readingNode(node) ?? node
      try { if (range?.intersectsNode(protectedNode)) return 'selection' } catch { return 'selection' }
      // Ordinary same-node updates retain focus. Exact deferred detail state has a
      // versioned mount key: replacing it removes its controls even in the same parent.
      if (focused && focused !== document?.body && protectedNode.contains(focused) &&
        (!next || prior?.parent !== next.parent || prior?.mount !== next.mount)) return 'focus'
    }
  }
  if (preserveAnchor) {
    const displaced = (key: string) => {
      const prior = previous.get(key), next = incoming.get(key)
      return !next || prior?.parent !== next.parent || prior?.mount !== next.mount
    }
    // A frame retaining every mounted placement cannot retire the reading
    // anchor. Keep ordinary streamed appends out of the geometry path.
    for (const key of previous.keys()) {
      if (!displaced(key)) continue
      const anchor = currentAnchorKey(root, previous)
      if (anchor && displaced(anchor)) return 'anchor'
      break
    }
  }
  return null
}
const scrollParent = conversationScrollParent
const readingKeySelector = '[data-conversation-layout-key]'
function currentAnchorKey(root: HTMLElement | null, placements: ReadonlyMap<string, Placement>): string | null {
  const viewport = scrollParent(root)
  if (!viewport || !root) return null
  const bounds = viewport.getBoundingClientRect()
  if (bounds.height <= 0) return null
  const anchorFor = (node: HTMLElement): string | null => {
    const rect = readingNode(node)?.getBoundingClientRect()
    if (!rect || rect.height <= 0 || rect.bottom <= bounds.top || rect.top >= bounds.bottom) return null
    // Expanded deferred detail can supply visible nested rows, while its
    // owning shell determines whether that exact detail remains mounted.
    for (let shell: HTMLElement | null = node; shell && shell !== root && root.contains(shell); shell = shell.parentElement?.closest<HTMLElement>(readingKeySelector) ?? null) {
      const key = shell.dataset.conversationLayoutKey!
      if (placements.has(key)) return key
    }
    return null
  }
  const selected = selectedConversationReadingNode(root, readingKeySelector, node => anchorFor(node) !== null,
    () => root.querySelectorAll<HTMLElement>(readingKeySelector))
  if (selected) return anchorFor(selected)
  for (const node of root.querySelectorAll<HTMLElement>(readingKeySelector)) {
    const anchor = anchorFor(node)
    if (anchor) return anchor
  }
  return null
}

/** One complete presentation transaction; pending data is always the current props.
 * It retains accepted frame references, never another reader or copied message body. */
export function useConversationRecordLayout<T extends ConversationPresentationFrame>(frame: T, sourceKey: string, {
  beforeRecordId, anchors = [], active = true, intent, presentation, geometry
}: { beforeRecordId?: string; anchors?: readonly ConversationSequenceInsertion[]; active?: boolean; intent?: unknown; presentation?: ConversationPresentationPort; geometry?: ConversationReadingGeometry } = {}) {
  const root = useRef<HTMLElement>(null)
  const [bodyWork] = useState(() => new ConversationBodyWork())
  const ownerDocument = useClientUiOwnerDocument()
  const committed = useRef<{ source: string; frame: T; sequence: ConversationSequence; placements: Map<string, Placement>; intent: unknown } | null>(null)
  // Borrow the Reader's records without keeping a cancelled candidate alive.
  const [prepared] = useState(() => new WeakMap<ConversationPresentationFrame['records'], PreparedProjection>())
  const [, changed] = useState(0)
  const pendingReason = useRef<Protection>(null)
  const prior = committed.current?.source === sourceKey ? committed.current : null
  const anchorPositions = JSON.stringify(anchors.map(({ key, beforeRecordId, role }) => [key, beforeRecordId, role]))
  function preparedLayout(records: ConversationPresentationFrame['records'], baseline: ConversationSequence | undefined, boundary: string | undefined) {
    const candidate = prepared.get(records)
    if (candidate?.source === sourceKey && candidate.baseline === baseline &&
      candidate.boundary === boundary && candidate.positions === anchorPositions) return candidate.projection
  }
  // Committing this projection changes the retained groups, not its structural input.
  // Reuse it for local disclosure/selection updates; only new records or slots reproject.
  const { sequence, placements: incoming } = useMemo(
    () => preparedLayout(frame.records, prior?.sequence, beforeRecordId) ?? projectLayout(frame, sourceKey, prior?.sequence, beforeRecordId, anchors),
    [frame.records, frame.outline, sourceKey, beforeRecordId, anchorPositions])
  const changedFrame = prior !== null && prior.placements !== incoming
  const document = root.current?.ownerDocument
  const preserve = Boolean(active && prior && Object.is(prior.intent, intent) && !geometry?.following())
  // A directional page may retire the leading visible row. Carry its admission
  // through to the DOM, while still checking the live selection and focus.
  const admission = prepared.get(frame.records)
  const protectAnchor = preserve && !(admission?.source === sourceKey && admission.baseline === prior?.sequence && !admission.preserveAnchor)
  const reason = prior && active && changedFrame ? protection(root.current, prior.placements, incoming, protectAnchor) : null
  const held = reason !== null
  const accepted = held && prior ? prior : { source: sourceKey, frame, sequence, placements: incoming, intent }
  useLayoutEffect(() => { bodyWork.connect(root.current, active, geometry) })
  useLayoutEffect(() => { bodyWork.updateShells() }, [bodyWork, accepted.sequence, active, ownerDocument])
  useLayoutEffect(() => () => bodyWork.disconnect(), [bodyWork])
  useLayoutEffect(() => {
    committed.current = accepted
    if (prepared.get(accepted.frame.records)?.projection.placements === accepted.placements) prepared.delete(accepted.frame.records)
    if (presentation) presentation.controller.current = {
      canPresent: (candidate, options) => {
        if (!active) return true
        const boundary = candidate.records.find(record => conversationPresentationKey(record) === options?.beforeRecordId
          || record.source.kind === 'native' && record.rawId === options?.beforeRecordId)
        const key = boundary ? conversationPresentationKey(boundary) : undefined
        const projection = preparedLayout(candidate.records, accepted.sequence, key) ?? projectLayout(candidate, sourceKey, accepted.sequence, key, anchors)
        const preserveAnchor = options?.preserveAnchor !== false
        prepared.set(candidate.records, { source: sourceKey, baseline: accepted.sequence, boundary: key, positions: anchorPositions, projection, preserveAnchor })
        pendingReason.current = protection(root.current, accepted.placements, projection.placements, preserveAnchor && !geometry?.following())
        return pendingReason.current === null
      }
    }
  })
  useConversationReadingSelection(root, incoming, active, () => {
    if ((held || presentation?.pending || presentation?.watchSelection)
      && (held || presentation?.pending || root.current?.ownerDocument.defaultView?.getSelection()?.isCollapsed !== false)) presentation?.onRelease()
  })
  useEffect(() => {
    if (!active) return
    const viewport = reason === 'anchor' || presentation?.pending && pendingReason.current === 'anchor' ? scrollParent(root.current) : null
    if (!viewport) return
    const update = () => {
      if (held) changed(value => value + 1)
      presentation?.onRelease()
    }
    viewport.addEventListener('scroll', update)
    return () => viewport.removeEventListener('scroll', update)
  }, [held, reason, document, active, presentation?.pending, presentation?.watchSelection, presentation?.onRelease])
  useLayoutEffect(() => () => { if (presentation) presentation.controller.current = null }, [presentation?.controller])
  return { ...accepted.frame, sequence: accepted.sequence, root, bodyWork, preserve, held: held || Boolean(presentation?.pending), reason: reason ?? (presentation?.pending ? pendingReason.current : null) }
}
