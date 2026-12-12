import { ConversationOutlineGroup } from './ConversationOutlineGroup.js'
import type { ConversationGroupTargets, OpenConversationGroup, RegisterConversationGroup } from '../lib/read-conversation-group.js'
import type { ConversationLocateRequest, ConversationRecordLocation } from '../lib/conversation-message-location.js'
import type { ConversationProcessGroup } from '@agentmux/core/conversation'
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { conversationPresentationKey, conversationProcessPeer, indexConversationProcessGroups, type ConversationProcessIndex, type ConversationSequence, type ConversationSequenceInsertion } from '../lib/conversation-record-sequence.js'
import type { ConversationRecord } from '../lib/conversation-records.js'
import { projectConversationMetrics, type ConversationMetricsObservation } from '../lib/conversation-metrics.js'
import { ConversationMetrics } from './ConversationMetrics.js'
import { processMembers, recordedProcessFailure } from '../lib/conversation-process-members.js'
import { SemanticIcon } from '../theme/icons.js'
import { ConversationReplyObservationRows } from './ConversationReplyObservationRows.js'
export { conversationPresentationKey, conversationProcessPeer }
export type { ConversationProcessMember } from '../lib/conversation-process-members.js'

export type ConversationRecordRenderer = (record: ConversationRecord, wrapBody?: (body: ReactNode) => ReactNode,
  disclosure?: NonNullable<ConversationProcessProps['disclosure']>) => ReactNode
export type ConversationProcessProps = {
  id: string
  group?: ConversationProcessGroup
  indexMember?: boolean | undefined
  hideGroupSummary?: boolean
  controls?: ReactNode
  /** Explicit host disclosure; record position never implies a live execution state. */
  initiallyExpanded?: boolean
  records: readonly ConversationRecord[]
  /** Presentation only: original records, parents, keys and metrics remain intact. */
  isRecordVisible?: (record: ConversationRecord) => boolean
  location?: ConversationRecordLocation | undefined
  renderRecord: ConversationRecordRenderer
  entries: readonly ({ kind: 'record'; record: ConversationRecord; hasMetrics?: boolean } | { kind: 'anchor'; key: string; content: ReactNode } | { kind: 'boundary'; content: ReactNode })[]
  metrics?: ConversationMetricsObservation
  disclosure?: {
    expanded?: boolean
    onExpandedChange: (expanded: boolean) => void
    steps: ReadonlyMap<string, boolean>
    onStepExpandedChange: (recordId: string, expanded: boolean) => void
    onStepsPresented?: (recordIds: readonly string[]) => void
    /** Presentation of adjacent originals belonging to one confirmed invocation. */
    stepGroup?: { headerHidden: boolean; bodyId: string; controls: string; expanded: boolean }
  }
}
export type ConversationProcessRenderer = (props: ConversationProcessProps) => ReactNode
export type ConversationRecordBoundary = { beforeRecordId: string; content: ReactNode }
export type ConversationRecordInsertion = ConversationSequenceInsertion & { content: ReactNode }

function nativeItem(record: ConversationRecord) {
  return record.original.kind === 'native' ? record.original.item
    : record.original.kind === 'deferred' && record.original.item.kind === 'native' ? record.original.item.item : undefined
}

/** Only accepted rows enter this renderer. Disclosure uses one presentation identity. */
export function ConversationRecordSequence({ records, sequence, sourceKey, renderRecord, renderProcess, recordBoundary,
  insertions = [], nativeSourceKey, locatedRecordId, locateRequest, isRecordVisible, openProcessGroup, groupTargets, registerGroup, groupVisible, groupPinned, active = true
}: {
  records: readonly ConversationRecord[]
  sequence: ConversationSequence
  sourceKey: string
  renderRecord: ConversationRecordRenderer
  renderProcess?: ConversationProcessRenderer
  recordBoundary?: ConversationRecordBoundary
  insertions?: readonly ConversationRecordInsertion[]
  groupTargets?: ConversationGroupTargets | undefined
  registerGroup?: RegisterConversationGroup | undefined
  openProcessGroup?: OpenConversationGroup | undefined
  groupVisible?: (id: string) => boolean
  groupPinned?: ((id: string) => boolean) | undefined
  active?: boolean
  nativeSourceKey?: string
  locatedRecordId?: string | undefined
  locateRequest?: ConversationLocateRequest | null | undefined
  isRecordVisible?: (record: ConversationRecord) => boolean
}) {
  const [disclosure, setDisclosure] = useState<{ source: string; groups: ReadonlyMap<string, boolean>; steps: ReadonlyMap<string, boolean> }>({ source: sourceKey, groups: new Map(), steps: new Map() })
  const [indexDisclosure, setIndexDisclosure] = useState<{ source: string; open: ReadonlySet<string> }>({ source: sourceKey, open: new Set() })
  const [focusedProcess, setFocusedProcess] = useState<string | null>(null)
  const previousIndices = useRef<{ source: string; indices: ReadonlyMap<string, ConversationProcessIndex> } | null>(null)
  const metrics = useMemo(() => projectConversationMetrics(records.flatMap(record => {
    const item = nativeItem(record)
    return item ? [item] : []
  })), [records])
  function recordVisible(record: ConversationRecord) {
    const item = nativeItem(record)
    return isRecordVisible?.(record) !== false || !!item && (metrics.has(item.id) || !!item.metricsDiagnostic || !!item.turnOutcomeDiagnostic)
  }
  const hasVisiblePeer = (insertion: ConversationSequenceInsertion) => insertion.peers?.some(peer =>
    peer.boundary || peer.before.length > 0 || isRecordVisible?.(peer.record) !== false)
  const indices = indexConversationProcessGroups(sequence.rows,
    previousIndices.current?.source === sourceKey ? previousIndices.current.indices : new Map(), row => {
      if (!renderProcess) return
      if (row.kind === 'record') return recordVisible(row.record) ? undefined : 'hidden'
      if (row.kind === 'anchor' && row.insertion.group) {
        const { group } = row.insertion
        if (hasVisiblePeer(row.insertion) || groupPinned?.(group.id) || group.failureCount || group.status && group.status !== 'complete') return
        return groupVisible?.(group.id) === false ? 'hidden' : { id: group.id, count: group.count, recordCount: group.recordCount }
      }
      if (row.kind !== 'process') return
      if (row.entries.some(entry => entry.kind !== 'record') || groupPinned?.(row.id)) return
      const visible = row.records.filter(recordVisible)
      if (!visible.length) return 'hidden'
      if (visible.some(record => conversationProcessPeer(record) || recordNeedsAttention(record))) return
      return { id: row.id, count: visible.length, recordCount: visible.length, loaded: true }
    })
  useLayoutEffect(() => { previousIndices.current = { source: sourceKey, indices } }, [sourceKey, indices])
  const openIndices = new Set<string>()
  if (indexDisclosure.source === sourceKey) for (const [id, index] of indices) {
    if (id === index.first && index.groups.some(member => indexDisclosure.open.has(member))) openIndices.add(index.head)
  }
  const setIndexOpen = useCallback((groups: readonly string[], open: boolean) => {
    setIndexDisclosure(previous => {
      const next = new Set(previous.source === sourceKey ? previous.open : [])
      if (groups.every(id => next.has(id) === open)) return previous
      for (const id of groups) {
        if (open) next.add(id)
        else next.delete(id)
      }
      return { source: sourceKey, open: next }
    })
  }, [sourceKey])
  const revealIndex = useCallback((id: string) => setIndexOpen([id], true), [setIndexOpen])
  useEffect(() => {
    setIndexDisclosure(previous => {
      if (previous.source !== sourceKey) return { source: sourceKey, open: new Set() }
      if (!previous.open.size) return previous
      const open = new Set(sequence.rows.flatMap(row => {
        const id = row.kind === 'process' ? row.id : row.kind === 'anchor' ? row.insertion.group?.id : undefined
        return id && previous.open.has(id) ? [id] : []
      }))
      return open.size === previous.open.size ? previous : { source: sourceKey, open }
    })
  }, [sourceKey, sequence.rows])
  const choices = disclosure.source === sourceKey ? disclosure : { groups: new Map<string, boolean>(), steps: new Map<string, boolean>() }
  function disclose(ids: readonly string[], expanded: boolean, type: 'groups' | 'steps', onlyUnseen = false): void {
    setDisclosure(previous => {
      const current = previous.source === sourceKey ? previous : { source: sourceKey, groups: new Map<string, boolean>(), steps: new Map<string, boolean>() }
      if (ids.every(id => onlyUnseen ? current[type].has(id) : current[type].get(id) === expanded)) return previous
      const next = new Map(current[type])
      for (const id of ids) if (!onlyUnseen || !next.has(id)) next.set(id, expanded)
      return { ...current, [type]: next }
    })
  }
  const disclosureFor = (members: readonly ConversationRecord[]): NonNullable<ConversationProcessProps['disclosure']> => {
    const ids = members.map(conversationPresentationKey)
    const expanded = ids.map(id => choices.groups.get(id)).find(value => value !== undefined)
    return { ...(expanded === undefined ? {} : { expanded }), steps: choices.steps,
      onExpandedChange: open => disclose(ids, open, 'groups'),
      onStepExpandedChange: (id, open) => disclose([id], open, 'steps'),
      onStepsPresented: ids => disclose(ids, false, 'steps', true) }
  }
  const located = useRef<{ key: string; request: typeof locateRequest } | null>(null)
  useEffect(() => {
    if (!locatedRecordId) { located.current = null; return }
    const key = JSON.stringify([sourceKey, locatedRecordId])
    if (key === located.current?.key && locateRequest === located.current.request) return
    const row = sequence.rows.find(row => row.kind === 'process' && row.records.some(record => conversationPresentationKey(record) === locatedRecordId))
    if (!row || row.kind !== 'process') return
    located.current = { key, request: locateRequest }
    revealIndex(row.id)
    disclose(row.records.map(conversationPresentationKey), true, 'groups')
    disclose([locatedRecordId], true, 'steps')
  }, [locatedRecordId, locateRequest, sourceKey, sequence])
  useLayoutEffect(() => {
    const ids = new Set(records.map(conversationPresentationKey))
    setDisclosure(previous => {
      if (previous.source !== sourceKey) return { source: sourceKey, groups: new Map(), steps: new Map() }
      const groups = new Map([...previous.groups].filter(([id]) => ids.has(id)))
      const steps = new Map([...previous.steps].filter(([id]) => ids.has(id)))
      return groups.size === previous.groups.size && steps.size === previous.steps.size ? previous : { source: sourceKey, groups, steps }
    })
  }, [records, sourceKey])
  const renderOne = (record: ConversationRecord, wrapBody?: (body: ReactNode) => ReactNode,
    disclosure?: NonNullable<ConversationProcessProps['disclosure']>, showDiagnostic = true, showMetrics = true) => {
    const item = record.original.kind === 'native' ? record.original.item : record.original.kind === 'deferred' && record.original.item.kind === 'native' ? record.original.item.item : undefined
    return <Fragment key={conversationPresentationKey(record)}>{renderRecord(record, wrapBody, disclosure)}
      {showMetrics && item && metrics.has(item.id) ? <ConversationMetrics observation={metrics.get(item.id)!} /> : null}
      {showDiagnostic && item?.metricsDiagnostic ? <p className="conversation-metrics__notice" role="status">{item.metricsDiagnostic.message}</p> : null}
      {showDiagnostic && item?.turnOutcomeDiagnostic ? <p className="conversation-metrics__notice" role="status">{item.turnOutcomeDiagnostic.message}</p> : null}
    </Fragment>
  }
  const anchors = new Map(insertions.map(entry => [entry.key, entry]))
  const renderAnchor = (key: string) => <div key={JSON.stringify(['anchor', key])} data-conversation-layout-key={JSON.stringify(['anchor', key])}>{anchors.get(key)?.content}</div>
  const renderBoundary = () => <div key={JSON.stringify([sourceKey, 'boundary'])} data-conversation-layout-key={JSON.stringify(['anchor', 'history-boundary'])}>{recordBoundary?.content}</div>
  const renderIndexed = (id: string, original: ReactNode) => {
    const index = indices.get(id)
    if (!index || index.first !== id) return original
    const expanded = openIndices.has(index.head)
    const indexKey = JSON.stringify(['process-index', index.head])
    return [<div key={indexKey} className="wf-card wf-card--observation" data-conversation-layout-key={indexKey} data-conversation-process-index="">
      <div className="wf-observation__header">
        <button type="button" className="log-fold wf-head" data-conversation-reading-action="" data-compact="true" aria-expanded={expanded}
          onClick={() => setIndexOpen(index.groups, !expanded)}>
          <span className="log-fold__node" aria-hidden="true"><SemanticIcon name="navigation.down" size={8} className="wf-chev log-fold__chevron" /></span>
          <span className="log-fold__label"><span className="wf-observation__label">执行过程</span>
            <span className="log-fold__steps">{index.groups.length} 段 · {index.steps} {index.loaded ? '条记录' : '步'}</span></span>
        </button>
      </div>
    </div>, original]
  }
  const location = locatedRecordId ? { recordId: locatedRecordId, request: locateRequest } : undefined
  return <ConversationReplyObservationRows entries={sequence.rows}
    recordFor={row => row.kind === 'record' ? row.record : undefined}
    isRecordVisible={isRecordVisible} location={location} renderEntry={row => {
    if (row.kind === 'record') return renderOne(row.record)
    if (row.kind === 'anchor') {
      const { group, key } = row.insertion
      if (!group || !renderProcess) return renderAnchor(key)
      const index = indices.get(group.id)
      const expanded = index ? openIndices.has(index.head) : false
      const original = <ConversationOutlineGroup key={key} group={group} openReader={openProcessGroup} active={active} targets={groupTargets} registerGroup={registerGroup} peers={row.insertion.peers} renderAnchor={renderAnchor} renderBoundary={renderBoundary}
        visible={groupVisible?.(group.id) !== false} indexExpanded={index && expanded} revealIndex={index ? revealIndex : undefined}
        renderProcess={renderProcess} renderRecord={renderRecord} isRecordVisible={isRecordVisible} location={location} />
      return renderIndexed(group.id, original)
    }
    if (row.kind === 'boundary') return renderBoundary()
    const disclosure = disclosureFor(row.records)
    const index = renderProcess && indices.get(row.id)
    const hidden = (!row.entries.some(entry => entry.kind !== 'record') && !row.records.some(recordVisible))
      || Boolean(index && !openIndices.has(index.head) && !disclosure.expanded && focusedProcess !== row.id)
    return renderIndexed(row.id, <div key={row.id} className="conversation-record-process" data-conversation-layout-key={row.id} data-conversation-process-key={row.id}
      hidden={hidden} inert={hidden}
      data-conversation-process-index-member={index ? '' : undefined}
      onFocusCapture={() => setFocusedProcess(row.id)}
      onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocusedProcess(null) }}
      data-native-source={nativeSourceKey} data-conversation-process-members={JSON.stringify(processMembers(row.records))}>
      {(() => {
        if (!renderProcess) return row.entries.map(entry => entry.kind === 'record' ? renderOne(entry.record, undefined, disclosure)
          : entry.kind === 'boundary' ? renderBoundary() : renderAnchor(entry.insertion.key))
        const observed = row.records.flatMap(record => !conversationProcessPeer(record) && record.source.kind === 'native' && metrics.has(record.rawId) ? [metrics.get(record.rawId)!] : [])
        const summary = observed.length === 1 && row.records.every(record => record.source.kind === 'native') ? observed[0] : undefined
        return renderProcess({ id: row.id, records: row.records, indexMember: Boolean(index), location,
          ...(isRecordVisible ? { isRecordVisible } : {}),
          renderRecord: (record, wrapBody, stepDisclosure) => renderOne(record, wrapBody, stepDisclosure ?? disclosure, conversationProcessPeer(record), !summary || conversationProcessPeer(record)),
          entries: row.entries.map(entry => {
            if (entry.kind === 'boundary') return { kind: 'boundary', content: renderBoundary() }
            if (entry.kind === 'anchor') return { kind: 'anchor', key: entry.insertion.key, content: renderAnchor(entry.insertion.key) }
            const item = entry.record.original.kind === 'native' ? entry.record.original.item : entry.record.original.kind === 'deferred' && entry.record.original.item.kind === 'native' ? entry.record.original.item.item : undefined
            return { ...entry, ...((!summary || conversationProcessPeer(entry.record)) && item && metrics.has(item.id) ? { hasMetrics: true } : {}) }
          }),
          disclosure, ...(summary ? { metrics: summary } : {}) })
      })()}
    </div>)
  }} />
}

function recordNeedsAttention(record: ConversationRecord): boolean {
  return (record.deferred?.records ?? record.records ?? [record]).some(source => {
    const original = source.original.kind === 'deferred' ? source.original.item : source.original
    if (recordedProcessFailure(source) || original.item.turnOutcome?.status === 'interrupted') return true
    if (original.kind === 'captured') return original.item.status === 'streaming' || original.item.kind === 'permission'
    const collaboration = 'parts' in original ? original.collaboration : original.item.collaboration
    return Boolean(original.item.metricsDiagnostic || original.item.turnOutcomeDiagnostic
      || collaboration?.kind === 'operation' && collaboration.status && collaboration.status !== 'completed')
  })
}
