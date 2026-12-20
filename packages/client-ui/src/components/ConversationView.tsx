export type { ConversationGroupTargets } from '../lib/read-conversation-group.js'
export type { AcceptedConversationGroup, RegisterConversationGroup } from '../lib/read-conversation-group.js'
import type { ConversationGroupTargets, OpenConversationGroup, RegisterConversationGroup } from '../lib/read-conversation-group.js'
import type { ConversationOutlineRow, ConversationWindowSnapshot } from '@agentmux/core/conversation'
import { ConversationRetainedDetails } from './ConversationRetainedDetails.js'
import { NativeProcessObservation, NativeProcessStep } from './NativeProcessObservation.js'
import { DeferredConversationProcess } from './DeferredConversationProcess.js'
import type { ConversationProcessDetailReader } from '../lib/use-conversation-view.js'
import { projectConversationWindow } from '../lib/conversation-records.js'
import { conversationPresentationKey, type ConversationSequence } from '../lib/conversation-record-sequence.js'
import { ConversationBodyWorkContext } from './ConversationProgressiveBody.js'
import { ConversationReadingCommit } from './ConversationReadingCommit.js'
import { ConversationDetailRecord, protectedConversationDetailRecords } from './ConversationDetailRecord.js'
import { conversationRecordVisibleAtLevel, resolveConversationDetailLevel } from '../lib/conversation-detail-level.js'
import { useClientUiPlatform } from '../platform.js'
import type { ConversationReadingGeometry } from '../lib/conversation-body-work.js'
import { ConversationCoverage, type ConversationCoverageNotice } from './ConversationCoverage.js'
import { CapturedProcessRecord } from './CapturedProcessRecord.js'
import { ConversationOriginalRecords, ConversationOriginalRecordContent } from './ConversationOriginalRecords.js'
import { conversationDeferredMountKey, useConversationRecordLayout, type ConversationPresentationPort } from '../lib/use-conversation-record-layout.js'
import { conversationSelectedRange, useConversationReadingSelection } from '../lib/use-conversation-reading-selection.js'
import type { AgentCapabilities, AgentMuxRunRef, AgentSessionHistorySource, AgentSessionHistoryItem, AgentSessionHistoryPage, AgentTimelineSnapshot } from '@agentmux/core'
import { capturedBodyOwnsReceipt, conversationMessageEvidence, conversationRecordTurnOutcome, type ConversationRecord } from '../lib/conversation-records.js'
import { ConversationTurnFailure } from './ConversationTurnFailure.js'
import { memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ConversationReplySource } from '@agentmux/core/prompt-reaction'
import { buildNativeContinuationPrompt } from '../lib/native-continuation.js'
import { ConversationSpeakerScope, type DescribeSpeaker } from '../lib/conversation-speaker.js'
import { CapturedConversationMessage, type CapturedMessagePresentation } from './CapturedConversationMessage.js'
import { ConversationToolPayload } from './ConversationToolPayload.js'
import { ConversationMessage, conversationMessageHasContent, type ConversationMessageProps } from './ConversationMessage.js'
import { ConversationRecordSequence, type ConversationProcessProps, type ConversationProcessRenderer, type ConversationRecordRenderer, type ConversationRecordBoundary, type ConversationRecordInsertion } from './ConversationRecordSequence.js'
import { conversationMessageSourceKey, type ConversationLocateRequest } from '../lib/conversation-message-location.js'
import { AgentAsyncQuestionCard, type QuestionNoticeRenderer } from './AgentAsyncQuestionCard.js'
import type { ConversationQuestionInput, ConversationQuestionTarget, QuestionReplyState } from '../lib/conversation-question-reply.js'
import { projectConversationQuestions } from '@agentmux/core/conversation'
import type { ConversationSourceRead } from '../lib/use-conversation-view.js'
import { conversationReadSourceKey, unreadSubmissionReadSource, unreadSubmissionReadSources } from '../lib/conversation-sources.js'
import { completedNativeReply } from '../lib/conversation-files.js'
import { conversationA2ANotificationId, conversationItemRef, conversationRecordId, type ConversationItemRef, type ConversationSourceRecord } from '@agentmux/core/conversation'

type ReadingProps = Pick<ConversationMessageProps,
  'sourceLabelsInDetails' | 'detailsOnlyMetadata' | 'active' | 'showInputSource' | 'executionHostId' | 'workspaceRoot' | 'homeDir' | 'openWorkspaceFile' | 'readPastedImage' | 'readHistoryResource' | 'openHttpLink' | 'selectionAction' | 'onSelectAnnotation' | 'expandedTraces' | 'onToggleTrace' | 'traceDisclosure'>

/** Existing Reader facts only. Unknown/newly selected source scopes stay static. */
export type ConversationReadActivity = {
  loading: boolean
  sourceRead: ConversationSourceRead | null
}

type Props = ReadingProps & {
  groupTargets?: ConversationGroupTargets
  registerGroup?: RegisterConversationGroup
  onReadingSequence?: (sequence: ConversationReadingSequence | null) => void
  groupPinned?: ((groupId: string) => boolean) | undefined
  openProcessGroup?: OpenConversationGroup | undefined
  outline?: readonly ConversationOutlineRow[] | undefined
  presentation?: ConversationPresentationPort
  readingGeometry?: ConversationReadingGeometry
  readActivity?: ConversationReadActivity
  readProcessDetail?: ConversationProcessDetailReader
  questionReplyRoute?: AgentCapabilities['asyncQuestionReply']
  questionReplyTarget?: { source: AgentSessionHistorySource; run: AgentMuxRunRef } | undefined
  /** Changes reset only transient card actions; drafts remain in the host's original owner. */
  questionDraftNotice?: string | undefined
  questionReplyContext?: string
  onOpenQuestionTerminal?: () => void
  questionReplyState?: (target: ConversationQuestionTarget) => QuestionReplyState | undefined
  questionReplyDraft?: (target: ConversationQuestionTarget) => ConversationQuestionInput['answers'] | undefined
  onQuestionDraftChange?: (target: ConversationQuestionTarget, answers: ConversationQuestionInput['answers']) => void
  onQuestionReply?: (input: ConversationQuestionInput) => Promise<void>
  renderQuestionNotice?: QuestionNoticeRenderer
  page?: AgentSessionHistoryPage | null
  timeline?: AgentTimelineSnapshot | undefined
  records: readonly ConversationRecord[]
  originalRecords?: readonly ConversationRecord[]
  language?: 'en' | 'zh'
  coverageSummary?: string
  coverageNotice?: ConversationCoverageNotice | undefined
  coverage?: import('@agentmux/core/conversation').ConversationTimeline['coverage']
  onLocateRecord?: import('react').ComponentProps<typeof ConversationCoverage>['onLocate']
  renderCapturedRecord?: (record: ConversationRecord, disclosure?: ConversationProcessProps['disclosure'], presentation?: CapturedMessagePresentation) => ReactNode
  /** Original reader failure retains the full submitted input; does not change input qualification. */
  /** Already accepted same-source facts; does not change this page or acquire read demand. */
  questionAnswerContext?: AgentSessionHistoryPage | null
  sessionId: string
  describeSpeaker?: DescribeSpeaker
  onContinue?: (prompt: string) => void
  locatedMessageKey?: string | null
  locateRequest?: ConversationLocateRequest | null
  recordBoundary?: ConversationRecordBoundary
  renderProcess?: ConversationProcessRenderer
  renderRecordActions?: (reference: ConversationItemRef, active: boolean, routeHostId: string | undefined, record: ConversationRecord) => ReactNode
  renderMessageActions?: (source: ConversationReplySource) => ReactNode
  /** Hosts may retain an existing annotation/disclosure identity without replacing presentation. */
  messageIdForRecord?: (item: AgentSessionHistoryItem) => string
  showSource?: boolean
  insertions?: readonly ConversationRecordInsertion[]
}

export type ConversationReadingSequence = { sequence: ConversationSequence; records: readonly ConversationRecord[] }

/** Continuous source-order reading over the committed page; no reader or independent body cache. */
export const ConversationView = memo(function ConversationView({
  presentation, readingGeometry, outline, openProcessGroup, groupTargets, registerGroup, onReadingSequence, groupPinned, readProcessDetail, page: acceptedPage, timeline, records: acceptedRecords, originalRecords: acceptedOriginals, coverage, coverageSummary, language, coverageNotice, onLocateRecord, renderCapturedRecord, readActivity, questionAnswerContext, sessionId, describeSpeaker: describeCurrentSpeaker, onContinue, locatedMessageKey: highlightedSource, locateRequest, renderProcess, recordBoundary: acceptedBoundary, renderMessageActions, renderRecordActions, messageIdForRecord, showSource = false, insertions: acceptedInsertions, questionReplyRoute, questionReplyTarget, questionReplyContext, questionDraftNotice, onOpenQuestionTerminal, questionReplyState, questionReplyDraft, onQuestionDraftChange, onQuestionReply, renderQuestionNotice, ...reading
}: Props) {
  const locatedMessageKey = locateRequest?.sourceKey ?? highlightedSource
  const scopedSpeaker = useContext(ConversationSpeakerScope)
  const describeSpeaker = describeCurrentSpeaker ?? (scopedSpeaker?.sessionId === sessionId ? scopedSpeaker.describeSpeaker : undefined)
  const platform = useClientUiPlatform()
  const preferredDetailLevel = resolveConversationDetailLevel(platform.conversationDetailLevel)
  const frame = useMemo(() => ({ outline, records: acceptedRecords, originalRecords: acceptedOriginals ?? acceptedRecords,
    coverage: coverage ?? acceptedRecords[0]?.coverage ?? [], page: acceptedPage, recordBoundary: acceptedBoundary, insertions: acceptedInsertions }),
    [outline, acceptedRecords, acceptedOriginals, coverage, acceptedPage, acceptedBoundary, acceptedInsertions])
  const sourceKey = JSON.stringify([reading.executionHostId, sessionId, timeline?.stream?.epoch])
  // Parking also freezes visibility if a detail preference changes in another workface.
  const retainedDetail = useRef<{ source: string; level: typeof preferredDetailLevel; keys: ReadonlySet<string> } | null>(null)
  const parkedDetail = reading.active === false && retainedDetail.current?.source === sourceKey ? retainedDetail.current : null
  const detailLevel = parkedDetail?.level ?? preferredDetailLevel
  const detailScope = JSON.stringify([sourceKey, detailLevel])
  const [extraDetails, setExtraDetails] = useState({ scope: detailScope, expanded: false })
  if (extraDetails.scope !== detailScope) setExtraDetails({ scope: detailScope, expanded: false })
  const boundaryRecordId = acceptedBoundary?.beforeRecordId
  const boundaryRecord = useMemo(() => boundaryRecordId === undefined ? undefined
    : acceptedRecords.find(record => record.source.kind === 'native' && record.rawId === boundaryRecordId), [acceptedRecords, boundaryRecordId])
  const layout = useConversationRecordLayout(frame, sourceKey, { ...(boundaryRecord ? { beforeRecordId: boundaryRecord.presentationKey ?? boundaryRecord.id } : {}),
    ...(acceptedInsertions ? { anchors: acceptedInsertions } : {}), active: reading.active !== false, ...(readingGeometry ? { geometry: readingGeometry } : {}), ...(presentation ? { presentation, intent: presentation.intent } : {}) })
  const bodyScope = useMemo(() => ({ work: layout.bodyWork, active: reading.active !== false }), [layout.bodyWork, reading.active])
  const { records: describedRecords, page, recordBoundary, insertions } = layout
  useLayoutEffect(() => {
    if (!onReadingSequence || reading.active === false) return
    onReadingSequence({ sequence: layout.sequence, records: describedRecords })
    return () => onReadingSequence(null)
  }, [onReadingSequence, reading.active, layout.sequence, describedRecords])
  const additionalKeys = useMemo(() => new Set(describedRecords
    .filter(record => !conversationRecordVisibleAtLevel(record, detailLevel)).map(conversationPresentationKey)
    .concat(detailLevel === 'system' ? [] : (layout.outline ?? []).flatMap(row => row.kind === 'group' && row.group.systemOnly ? [JSON.stringify(['anchor', row.group.id])] : []))), [describedRecords, layout.outline, detailLevel])
  const recordCount = describedRecords.length + (layout.outline?.reduce((count, row) => count + (row.kind === 'group' ? row.group.recordCount : 0), 0) ?? 0)
  const projection = layout
  // Preserve explicit original-source reading choices, never a second message history.
  const [originalChoices, setOriginalChoices] = useState<{ scope: string; values: ReadonlyMap<string, boolean> }>({ scope: sourceKey, values: new Map() })
  const choices = originalChoices.scope === sourceKey ? originalChoices.values : new Map<string, boolean>()
  useEffect(() => {
    const retained = new Set(projection.originalRecords.flatMap(record => record.records?.map(source => source.id) ?? [record.id]))
    setOriginalChoices(previous => {
      if (previous.scope !== sourceKey) return { scope: sourceKey, values: new Map() }
      if ([...previous.values.keys()].every(id => retained.has(id))) return previous
      return { scope: sourceKey, values: new Map([...previous.values].filter(([id]) => retained.has(id))) }
    })
  }, [sourceKey, projection.originalRecords])
  const expandedOriginals = useMemo(() => new Set([...choices].filter(([, open]) => open).map(([id]) => id)), [choices])
  function setOriginalChoice(id: string, open: boolean): void {
    setOriginalChoices(previous => {
      if (previous.scope === sourceKey && previous.values.get(id) === open) return previous
      return { scope: sourceKey, values: new Map(previous.scope === sourceKey ? previous.values : []).set(id, open) }
    })
  }
  const showReading = (!page || page.agentSessionId === sessionId) &&
    (describedRecords.length > 0 || Boolean(layout.outline?.length || insertions?.length) || projection.coverage.length > 0)
  // Subscribe once the section mounts. Even a held candidate needs its own
  // check, but updating a label at a fixed slot cannot displace an original.
  const selection = useConversationReadingSelection(layout.root, layout.candidatePlacements, showReading && reading.active !== false, released => {
    if (released && !layout.held && readingGeometry?.following()) layout.bodyWork.restore(undefined, false)
    if (layout.held || (presentation?.watchSelection && !conversationSelectedRange(layout.root.current?.ownerDocument.defaultView?.getSelection()))) {
      presentation?.onRelease()
    }
  })
  const hasCapturedRecords = useMemo(() => showReading && describedRecords.some(record => record.original.kind === 'captured'),
    [showReading, describedRecords])
  const originals = useMemo(() => new Map(showReading
    ? layout.originalRecords.map(record => [record.records![0]!.id, record]) : []), [showReading, layout.originalRecords])
  const continuedProgress = useMemo(() => {
    const continued = new Set<string>()
    if (!showReading) return continued
    let previous: { author: string; turn?: string } | undefined
    for (const record of describedRecords) {
      const item = record.original.kind === 'native' ? record.original.item : undefined
      if (record.role === 'process' || record.role === 'observation') {
        if (previous?.turn && item?.turnId && previous.turn !== item.turnId) previous = undefined
        continue
      }
      const author = record.author?.kind === 'agent' ? record.author.agentSessionId : undefined
      if (item?.messagePhase !== 'progress' || !author) { previous = undefined; continue }
      const turn = item.turnId ?? (previous?.author === author ? previous.turn : undefined)
      if (previous?.author === author && !(previous.turn && turn && previous.turn !== turn)) continued.add(record.id)
      previous = { author, ...(turn ? { turn } : {}) }
    }
    return continued
  }, [showReading, describedRecords])
  const questions = useMemo(() => new Map(showReading && page ? projectConversationQuestions({ agentSessionId: sessionId,
    executionHostId: reading.executionHostId, historyPage: page, answerContext: questionAnswerContext })
    .map(question => [question.recordId, question]) : []), [showReading, page, sessionId, reading.executionHostId, questionAnswerContext])
  const showAdditional = extraDetails.scope === detailScope && extraDetails.expanded
  // A parked workface keeps its last protected records without observing the new foreground selection.
  const protectedRecords = useMemo(() => {
    if (parkedDetail) return parkedDetail.keys
    return showAdditional ? new Set<string>() : protectedConversationDetailRecords(layout.root.current, additionalKeys, selection)
  }, [parkedDetail, showAdditional, layout.root, selection, additionalKeys])
  useLayoutEffect(() => {
    if (reading.active !== false) retainedDetail.current = { source: sourceKey, level: detailLevel, keys: protectedRecords }
  }, [reading.active, sourceKey, detailLevel, protectedRecords])
  const submissionReadSources = useMemo(() => unreadSubmissionReadSources(projection.coverage, describedRecords, layout.originalRecords),
    [projection.coverage, describedRecords, layout.originalRecords])
  if (!showReading) return null
  const locatedRecord = locatedMessageKey ? describedRecords.find(record => conversationMessageSourceKey(sessionId, record.source) === locatedMessageKey
    || record.deferred?.records.some(source => conversationMessageSourceKey(sessionId, source.reference!.source) === locatedMessageKey)
    || record.records?.some(source => originals.has(source.id) && conversationMessageSourceKey(sessionId, originals.get(source.id)!.source) === locatedMessageKey)) : undefined
  const locatedKey = locatedRecord ? conversationPresentationKey(locatedRecord) : undefined
  const isProtected = (key: string) => protectedRecords.has(key) || locatedKey === key
  let additionalCount = additionalKeys.size
  for (const key of protectedRecords) if (additionalKeys.has(key)) additionalCount--
  if (locatedKey && additionalKeys.has(locatedKey) && !protectedRecords.has(locatedKey)) additionalCount--
  const isRecordVisible = (record: ConversationRecord) => {
    const key = conversationPresentationKey(record)
    return showAdditional || !additionalKeys.has(key) || isProtected(key)
  }
  const pendingReadSource = reading.active !== false && readActivity?.loading && readActivity.sourceRead ? conversationReadSourceKey(readActivity.sourceRead) : undefined
  // A source read only changes the reading layout if a retained submission displays it.
  const layoutReadSource = pendingReadSource !== undefined && submissionReadSources.has(pendingReadSource) ? pendingReadSource : undefined
  function renderCaptured(record: ConversationRecord, canonicalDisclosure?: ConversationProcessProps['disclosure'], feed = false, nativeResourceRecord?: ConversationMessageProps['nativeResourceRecord'], receiptOriginals?: ConversationMessageProps['receiptOriginals']): ReactNode {
    // Process disclosures keep the original record's source-qualified key.
    const key = record.presentationKey ?? record.id
    const value = canonicalDisclosure?.steps.get(key)
    const disclosure = canonicalDisclosure ? { ...canonicalDisclosure, steps: new Map(value === undefined ? [] : [[record.rawId, value]]),
      onStepExpandedChange: (_id: string, open: boolean) => canonicalDisclosure.onStepExpandedChange(key, open),
      onStepsPresented: () => canonicalDisclosure.onStepsPresented?.([key]) } : undefined
    // A native-looking canonical ID may still render its captured contribution.
    // Only a known exact target and an in-flight read of its original scope move.
    const readingSubmission = pendingReadSource !== undefined && unreadSubmissionReadSource(record, projection.coverage) === pendingReadSource
    const sourceId = record.records?.find(source => source.original.item === record.original.item)?.id ?? record.id
    const bodyExpanded = choices.get(sourceId)
    const presentation: CapturedMessagePresentation = {
      language,
      ...(nativeResourceRecord ? { nativeResourceRecord, ...(reading.readHistoryResource ? { readHistoryResource: reading.readHistoryResource } : {}) } : {}),
      ...(reading.detailsOnlyMetadata === undefined ? {} : { detailsOnlyMetadata: reading.detailsOnlyMetadata }),
      ...(reading.sourceLabelsInDetails === undefined ? {} : { sourceLabelsInDetails: reading.sourceLabelsInDetails }),
      ...(reading.showInputSource === undefined ? {} : { showInputSource: reading.showInputSource }),
      expandedContent: !feed, inputReadPending: readingSubmission, renderSubmissionOriginal, receiptOriginals,
      ...(bodyExpanded === undefined ? {} : { bodyExpanded }), onBodyExpandedChange: open => setOriginalChoice(sourceId, open),
      expandedOriginals, onOriginalExpandedChange: setOriginalChoice }
    return renderCapturedRecord ? renderCapturedRecord(record, disclosure, presentation) : record.role === 'process' || record.role === 'interaction'
      ? <CapturedProcessRecord record={record} {...(reading.workspaceRoot ? { workspaceRoot: reading.workspaceRoot } : {})} {...(disclosure ? { disclosure } : {})} located={locatedMessageKey === conversationMessageSourceKey(sessionId, record.source)} /> : <CapturedConversationMessage
        item={record.original.kind === 'captured' ? record.original.item : neverCaptured()} record={record}
        {...presentation}
        {...(record.input ? { inputSource: record.input.source, publicContent: record.input.publicContent } : {})}
        {...(record.speaker ? { speaker: record.speaker } : {})}
        {...(describeSpeaker ? { describeSpeaker } : {})} conversationSessionId={sessionId}
        located={locatedMessageKey === conversationMessageSourceKey(sessionId, record.source)}
        locatedSourceKey={locatedMessageKey}
        {...reading}
        messageDetails={<CapturedToolDetails record={record} />} />
  }
  function originalContributors(record: ConversationRecord, primaryId = record.records?.find(source => source.original.item === record.original.item)?.id): ConversationRecord[] {
    if (conversationA2ANotificationId(record)) return [] // Notification evidence reads raw contributors inside its one disclosure.
    return record.records?.filter(source => source.id !== primaryId).flatMap(source => {
      const original = originals.get(source.id)
      if (!original) return []
      const submission = record.sources?.submissions?.some(item => item.id === source.id)
      // SubmissionMetadata owns these exact originals, including location and
      // explicit open choices; never create a competing original reader here.
      return submission ? [] : [original]
    }) ?? []
  }
  function renderOriginals(contributors: readonly ConversationRecord[]): ReactNode {
    return contributors.length ? <ConversationOriginalRecords records={contributors} expandedRecords={expandedOriginals} onOpenChange={setOriginalChoice} renderRecord={renderOriginal} sessionId={sessionId} {...(locatedMessageKey === undefined ? {} : { locatedMessageKey })} /> : null
  }
  function receiptOriginals(records: readonly ConversationRecord[]): ConversationMessageProps['receiptOriginals'] {
    if (!records.length) return undefined
    const located = locatedMessageKey && records.some(record => conversationMessageSourceKey(sessionId, record.source) === locatedMessageKey)
    const contentDiffers = records.some(record => record.original.kind === 'native' && record.original.item.conversation?.inputContentDifference)
    return { ...(contentDiffers ? { contentDiffers: true } : {}), ...(located ? { locatedKey: locatedMessageKey! } : {}), content: <ConversationOriginalRecords records={records}
      expandedRecords={expandedOriginals} onOpenChange={setOriginalChoice}
      renderRecord={record => record.original.kind === 'native' && record.original.item.conversation?.inputContentDifference ? renderOriginal(record) : null}
      sessionId={sessionId}
      {...(located ? { locatedMessageKey } : {})} /> }
  }
  function renderSubmissionOriginal(source: ConversationSourceRecord): ReactNode {
    const original = originals.get(source.id)
    return original ? <ConversationOriginalRecordContent record={original} renderRecord={renderOriginal} /> : null
  }
  function renderOriginal(record: ConversationRecord): ReactNode {
    return record.original.kind === 'native' ? renderNativeRecord(record.original.item, undefined, record) : renderCaptured(record)
  }
  const renderRecord: ConversationRecordRenderer = (record, wrapBody, disclosure) => {
    const outcome = conversationRecordTurnOutcome(record)
    const visible = isRecordVisible(record)
    return <ConversationDetailRecord visible={visible}>{outcome?.status === 'failed' ? <ConversationTurnFailure record={record} failure={outcome.failure}>
      {() => renderRecordBody(record, undefined, disclosure)}
    </ConversationTurnFailure> : renderRecordBody(record, wrapBody, disclosure)}</ConversationDetailRecord>
  }
  function renderProcessDetail(snapshot: ConversationWindowSnapshot): ReactNode {
    const detail = projectConversationWindow(snapshot)
    return detail.records.map(original => original.original.kind === 'native'
      ? renderNativeRecord(original.original.item, body => <NativeProcessStep item={original.original.kind === 'native' ? original.original.item : neverCaptured()} source={detail.historyPage?.source} bodyOnly>{body}</NativeProcessStep>, original, undefined, detail.historyPage)
      : <CapturedProcessRecord key={original.id} record={original} bodyOnly {...(reading.workspaceRoot ? { workspaceRoot: reading.workspaceRoot } : {})} />)
  }
  const renderRecordBody: ConversationRecordRenderer = (record, wrapBody, disclosure) => record.original.kind === 'deferred'
    ? <DeferredConversationProcess key={conversationDeferredMountKey(record)}
        record={record} {...(readProcessDetail ? { readDetail: readProcessDetail } : {})} active={reading.active !== false}
        located={locatedMessageKey === conversationMessageSourceKey(sessionId, record.source) || record.deferred!.records.some(source => conversationMessageSourceKey(sessionId, source.reference!.source) === locatedMessageKey)} {...(disclosure ? { disclosure } : {})}
        renderDetail={renderProcessDetail} />
    : record.original.kind === 'native'
    ? renderNativeMessage(record.original.item, record, wrapBody, disclosure)
    : renderCapturedEvent(record, disclosure)
  function renderCapturedEvent(record: ConversationRecord, disclosure?: ConversationProcessProps['disclosure'], primaryId?: string): ReactNode {
    const contributors = originalContributors(record, primaryId)
    const hasReceipt = record.original.kind === 'captured' && record.role === 'message' &&
      capturedBodyOwnsReceipt(record.original.item, record.speaker)
    const received = hasReceipt ? contributors.filter(source => source.original.kind === 'native') : []
    return <div data-conversation-layout-key={record.presentationKey ?? record.id}>{renderCaptured(record, disclosure, true, undefined, receiptOriginals(received))}
      {renderOriginals(contributors.filter(source => !received.includes(source)))}</div>
  }
  function renderNativeMessage(item: AgentSessionHistoryItem, record: ConversationRecord, wrapBody?: (body: ReactNode) => ReactNode, disclosure?: ConversationProcessProps['disclosure']): ReactNode {
    // Keep the saved notification face mounted when the same event acquires its native contributor.
    // The canonical anchor and content stay native; the captured item still supplies the saved notification metadata.
    const savedNotice = record.role === 'notice' ? record.records?.find(source => source.id === record.presentationKey && source.original.kind === 'captured') : undefined
    if (savedNotice?.original.kind === 'captured' && page) {
      const readable = { ...record, original: savedNotice.original, rawId: savedNotice.original.item.id }
      return <div data-conversation-layout-key={record.presentationKey} className="conversation-native-thread__record"
        data-native-source={JSON.stringify([page.source.providerId, page.source.nativeSessionId])} data-native-record-id={item.id}>
        {renderCaptured(readable, disclosure, true, { source: page.source, recordId: item.id, ...(item.turnId ? { turnId: item.turnId } : {}) })}{renderOriginals(originalContributors(record))}
      </div>
    }
    // Choose only among this accepted event's confirmed originals. This changes
    // its reading face, never Core membership, adoption or the original body target.
    const contribution = item.kind === 'user-message' && !conversationMessageHasContent(record.contentParts, item.questionAnswers)
      ? record.sources?.submissions?.map(source => ({ source, original: originals.get(source.id) }))
        .find(candidate => candidate.original?.original.kind === 'captured' && conversationMessageHasContent(candidate.original.contentParts)) : undefined
    if (!contribution?.original) return renderNativeRecord(item, wrapBody, undefined, record)
    const { submissions: _submissions, ...sources } = record.sources!
    const remaining = record.sources!.submissions!.filter(source => source.id !== contribution.source.id)
    const readable: ConversationRecord = { ...contribution.original, ...(record.event ? { event: record.event } : {}),
      ...(record.author ? { author: record.author } : {}), ...(record.speaker ? { speaker: record.speaker } : {}),
      ...(record.records ? { records: record.records } : {}), sources: { ...sources, ...(remaining.length ? { submissions: remaining } : {}) } }
    return renderCapturedEvent(readable, disclosure, contribution.source.id)
  }
  function renderNativeRecord(item: AgentSessionHistoryItem, wrapBody?: (body: ReactNode) => ReactNode, original?: ConversationRecord, canonical?: ConversationRecord, detailPage = page): ReactNode {
      const page = detailPage
      if (!page) return null
      const record = original ?? canonical!
      const recordId = record.id
      const question = questions.get(item.id)
      const questionAttempt = question && questionReplyState && question.turnId ? questionReplyState({ source: question.source, turnId: question.turnId, recordId: question.recordId }) : undefined
      const replyTargetCurrent = Boolean(question && questionReplyTarget && question.source.providerId === questionReplyTarget.source.providerId
        && question.source.nativeSessionId === questionReplyTarget.source.nativeSessionId
        && (!questionAttempt?.original || questionAttempt.original.input.expectedRun.runId === questionReplyTarget.run.runId))
      const user = record.input
      const itemRef = conversationItemRef(record)
      const collaboration = item.collaboration?.kind === 'message' ? item.collaboration : undefined
      // A native actor is scoped to its Provider conversation, never an AgentMux SID.
      const speaker = record.role === 'process' || collaboration ? undefined : record.speaker
      const a2aNotificationId = conversationA2ANotificationId(record)
      const described = speaker && item.kind !== 'system-message' && !a2aNotificationId ? describeSpeaker?.(speaker) : undefined
      const sourceId = record.records?.find(source => source.original.item === item)?.id ?? record.id
      const bodyExpanded = choices.get(sourceId)
      const contributors = original ? [] : originalContributors(record)
      const hasReceipt = item.kind === 'user-message' && (speaker?.role === 'human' || speaker?.role === 'external') &&
        record.sources?.submissions?.some(source => source.original.kind === 'captured' && source.original.item.inputRef)
      // Core has already accepted these native contributions into this event.
      const receiptRecords = hasReceipt ? contributors.filter(source => source.original.kind === 'native') : []
      const observations = !hasReceipt && item.kind === 'user-message' ? contributors.filter(source => source.original.kind === 'native' &&
        source.original.item.kind === 'activity' && source.original.item.conversation?.adoptedInput) : []
      const revealObservation = locatedMessageKey && observations.some(source => conversationMessageSourceKey(sessionId, source.source) === locatedMessageKey)
      const body = <ConversationMessage {...conversationMessageEvidence(record)} language={language}
          receiptOriginals={receiptOriginals(receiptRecords)}
          {...(observations.length ? { messageDetails: renderOriginals(observations),
            ...(revealObservation ? { revealDetailsSourceKey: locatedMessageKey! } : {}) } : {})}
          readNativeSubmissionText={record.sources?.submissions?.length ? () => fullNativeSubmissionText(record, item, itemRef) : undefined} sources={record.sources} {...(record.event ? { conversationEvent: record.event } : {})} messageId={messageIdForRecord?.(item) ?? user?.id ?? recordId} conversationSessionId={sessionId}
          expandedContent={Boolean(original)} bodyOnly={Boolean(original && item.conversation?.inputContentDifference)}
          {...(bodyExpanded === undefined ? {} : { bodyExpanded })} onBodyExpandedChange={open => setOriginalChoice(sourceId, open)}
          expandedOriginals={expandedOriginals} onOriginalExpandedChange={setOriginalChoice} {...(locatedMessageKey ? { locatedSourceKey: locatedMessageKey } : {})}
          {...(collaboration ? { compact: true, recordedIdentity: true, nativeCollaboration: collaboration,
            messageDetails: <dl className="conversation-input-details__facts">
              <dt>原生来源</dt><dd>{collaboration.source.providerId} · <code>{collaboration.source.nativeSessionId}</code></dd>
              <dt>原生发送者</dt><dd>{collaboration.sender ?? '未记录'}</dd>
              <dt>原生接收者</dt><dd>{collaboration.recipient ?? '未记录'}</dd>
              <dt>身份范围</dt><dd>原生会话中的参与者，不代表 AgentMux Session 身份或当前投递状态。</dd>
            </dl> } : {})}
          processContent={record.role === 'process' && Boolean(wrapBody) && !collaboration && item.kind !== 'system-message'}
          continuation={!original && continuedProgress.has(record.id) && locatedMessageKey !== conversationMessageSourceKey(sessionId, record.source)}
          renderSubmissionOriginal={renderSubmissionOriginal}
          {...(a2aNotificationId ? { a2aNotificationId, notificationRecords: record.records, locatedSourceKey: locatedMessageKey } : {})}
          {...(completedNativeReply(item) ? { status: 'complete' } : {})}
          {...(itemRef ? { itemRef } : {})}
          located={locatedMessageKey === conversationMessageSourceKey(sessionId, record.source)}
          {...(collaboration ? { recordTitle: `协作回报 → ${collaboration.recipient ?? '接收者未记录'}` }
            : item.kind === 'system-message' ? { recordTitle: `${page.source.providerId} · ${item.title ?? 'System record'}` }
            : user && item.title ? { recordTitle: item.title } : {})}
          adoptedImageRecords={original ? undefined : record.records} nativeResourceRecord={{ source: page.source, recordId: item.id, ...(item.turnId === undefined ? {} : { turnId: item.turnId }) }}
          content={record.contentParts} {...(item.questionAnswers ? { questionAnswers: item.questionAnswers } : {})} {...(item.messagePhase ? { messagePhase: item.messagePhase } : {})} {...(user ? { inputSource: user.source, publicContent: user.publicContent, declaredTrigger: user.declaredTrigger, inputContext: user.inputContext, inputContextSource: user.inputContextSource } : {})}
          {...(speaker ? { speaker } : {})}
          name={collaboration ? collaboration.sender ?? '原生发送者未记录' : a2aNotificationId ? 'AgentMux' : item.kind === 'system-message' ? page.source.providerId : described?.name ?? (user ? 'Input' : speaker ? 'Assistant' : recordTitle(item))}
          providerId={described?.providerId ?? page.source.providerId}
          {...(describeSpeaker ? { describeSpeaker } : {})}
          {...(item.startedAt === undefined ? {} : { createdAt: item.startedAt })}
          {...(user && onContinue ? { onContinue: () => onContinue(buildNativeContinuationPrompt(page, item)) } : {})}
          messageActions={<>{itemRef && renderRecordActions?.(itemRef, reading.active !== false, record.executionHostId, record)}{item.kind === 'assistant-message' && renderMessageActions?.({ kind: 'native', agentSessionId: sessionId,
              providerId: page.source.providerId, nativeSessionId: page.source.nativeSessionId, recordId: item.id })}</>}
          {...reading} />
      return <div key={recordId} data-conversation-layout-key={record.presentationKey ?? record.id} className="conversation-native-thread__record" data-native-source={JSON.stringify([page.source.providerId, page.source.nativeSessionId])} data-native-record-id={item.id}>
        {wrapBody ? wrapBody(body) : body}
        {question ? <AgentAsyncQuestionCard language={language} key={JSON.stringify([sessionId, recordId, reading.executionHostId, questionReplyContext])} request={question.request} recordedAnswers={question.recordedAnswers} replyTargetCurrent={replyTargetCurrent}
          {...(questionDraftNotice ? { draftNotice: questionDraftNotice } : {})}
          {...(questionReplyRoute ? { replyRoute: questionReplyRoute } : {})}
          {...(onOpenQuestionTerminal ? { onOpenTerminal: onOpenQuestionTerminal } : {})}
          {...(questionAttempt ? { attempt: questionAttempt } : {})}
          {...(questionReplyDraft && question.turnId ? { draftAnswers: questionReplyDraft({ source: question.source, turnId: question.turnId, recordId: question.recordId }) } : {})}
          {...(onQuestionDraftChange && question.turnId ? { onDraftChange: selected => onQuestionDraftChange({ source: question.source, turnId: question.turnId!, recordId: question.recordId }, selected) } : {})}
          {...(onQuestionReply && question.turnId ? { onSend: answers => onQuestionReply({ source: question.source, turnId: question.turnId!, recordId: question.recordId, answers }) } : {})}
          {...(renderQuestionNotice ? { renderNotice: renderQuestionNotice } : {})} /> : null}
        {renderOriginals(contributors.filter(source => !receiptRecords.includes(source) && !observations.includes(source)))}
        {item.questionDiagnostic ? renderQuestionNotice ? renderQuestionNotice(item.questionDiagnostic)
          : <p className="agent-interaction__error" role="status">{item.questionDiagnostic.message}</p> : null}
      </div>

  }
  const heldNotice = !layout.held ? null : layout.reason === 'anchor' ? '保留当前阅读位置，移开后更新消息。'
    : layout.reason === 'focus' ? '保留当前焦点，移开后更新消息。' : '保留选区，取消选择后更新已确认的消息关系。'
  const readingLayout = [layout.sequence, layout.originalRecords, projection.coverage, coverageSummary,
    coverageNotice?.message, coverageNotice?.action.label, heldNotice, showSource, detailLevel, showAdditional,
    platform.conversationShowSendReceipts, platform.conversationConfirmedSendReceipt, choices, locatedMessageKey, groupPinned,
    questions.size ? questions : null, questions.size ? questionDraftNotice : null,
    layoutReadSource, recordBoundary?.content, ...protectedRecords, ...(insertions?.map(insertion => insertion.content) ?? [])]
  return <ConversationBodyWorkContext.Provider value={bodyScope}><ConversationReadingCommit work={layout.bodyWork} preserve={layout.preserve} layout={readingLayout}><section ref={layout.root} className="conversation-native-thread" aria-label="Conversation"
    onClickCapture={event => {
      const view = event.currentTarget.ownerDocument.defaultView
      if (!view || !(event.target instanceof view.Element)) return
      const control = event.target.closest<HTMLElement>('[data-conversation-reading-action]')
      if (control?.closest('.conversation-native-thread') === event.currentTarget) layout.bodyWork.beginReadingAt(control)
    }}
    data-native-provider={page?.source.providerId} data-native-source={hasCapturedRecords || insertions?.length || !page ? undefined : JSON.stringify([page.source.providerId, page.source.nativeSessionId])}>
    <ConversationCoverage coverage={projection.coverage} summary={coverageSummary} notice={coverageNotice} {...(onLocateRecord ? { onLocate: onLocateRecord } : {})}
      original={readProcessDetail && reading.active !== false ? { read: readProcessDetail, render: renderProcessDetail } : undefined} />
    {(showAdditional ? additionalKeys.size : additionalCount) > 0 ? <div className="conversation-detail-summary">
      <button type="button" aria-expanded={showAdditional} title={language === 'en' ? 'Applies to loaded messages only. Your saved detail setting stays the same.' : '仅当前已加载窗口，不改变保存的详情档位'}
        onClick={() => setExtraDetails({ scope: detailScope, expanded: !showAdditional })}>
        {language === 'en' ? showAdditional ? 'Collapse additional details' : `Show additional details (${additionalCount} loaded)`
          : showAdditional ? '收起附加内容' : `显示 ${additionalCount} 条已加载附加内容`}
      </button>
    </div> : null}
    {heldNotice ? <p className="conversation-metrics__notice" role="status">{heldNotice}</p> : null}
    {showSource && page ? <div className="conversation-native-thread__source" title={`Native session ${page.source.nativeSessionId}`}>
      <span>{page.source.providerId} · Native conversation</span>
      <span>{recordCount} {recordCount === 1 ? 'record' : 'records'} · Current window</span>
    </div> : null}
    <ConversationRecordSequence records={describedRecords} sequence={layout.sequence} sourceKey={sourceKey} openProcessGroup={openProcessGroup} groupTargets={groupTargets} registerGroup={registerGroup} groupPinned={groupPinned} active={reading.active !== false}
      groupVisible={id => { const key = JSON.stringify(['anchor', id]); return showAdditional || !additionalKeys.has(key) || isProtected(key) }} isRecordVisible={isRecordVisible}
      locatedRecordId={locatedRecord ? locatedRecord.presentationKey ?? locatedRecord.id : undefined} locateRequest={locateRequest}
      {...(page ? { nativeSourceKey: JSON.stringify([page.source.providerId, page.source.nativeSessionId]) } : {})}
      {...(insertions ? { insertions } : {})}
      renderRecord={renderRecord} renderProcess={renderProcess ?? (props => <NativeProcessObservation {...props} compact />)} {...(recordBoundary ? { recordBoundary } : {})} />
  </section></ConversationReadingCommit></ConversationBodyWorkContext.Provider>
})

// Inspect the two exact, already-loaded bodies only when the receipt opens. A native slot
// names its original part across transport; contentEligibility describes sharing, not reading.
function fullNativeSubmissionText(record: ConversationRecord, item: AgentSessionHistoryItem, reference: ConversationItemRef | null): string | undefined {
  if (!reference || record.sources?.main.unread || item.kind !== 'user-message' || item.questionAnswers?.length ||
    item.questionRequest || item.collaboration || item.conversationDiagnostic || item.contentParts.length !== 1 || record.contentParts.length !== 1) return
  const original = item.contentParts[0], body = record.contentParts[0]
  if (original?.kind !== 'text' || body?.kind !== 'text' || original.readingRange || body.readingRange || original.contentRole || body.contentRole ||
    original.contentEligibility === 'private' || body.contentEligibility === 'private' || body.text !== original.text) return
  const sourceId = conversationRecordId(reference)
  const source = record.records?.find(member => member.id === sourceId)
  return source && record.event?.content.some(slot => slot.placement === 'body' && slot.recordId === sourceId && slot.recordRevision === source.revision &&
    slot.selector.kind === 'native-part' && slot.selector.partIndex === 0) ? body.text : undefined
}

function recordTitle(item: AgentSessionHistoryItem): string {
  return item.title ?? 'Recorded activity'
}

function CapturedToolDetails({ record }: { record: ConversationRecord }) {
  const sourceKey = conversationMessageSourceKey(record.agentSessionId, record.source)
  const sourceIdentity = useMemo(() => ({}), [record.sourceHostId, sourceKey])
  if (record.original.kind !== 'captured') return null
  return <>{[record.original.item.toolInput, record.original.item.toolOutput].map((text, index) => text === undefined || text.length === 0 ? null : <ConversationRetainedDetails key={index} summary={index ? 'Original tool output' : 'Original tool input'}>{() => <ConversationToolPayload text={text} identity={sourceIdentity} sourceIdentity={sourceIdentity} copyLabel={index ? 'Copy tool output' : 'Copy tool input'} />}</ConversationRetainedDetails>)}</>
}

function neverCaptured(): never { throw new Error('Captured source renderer received a native record.') }
