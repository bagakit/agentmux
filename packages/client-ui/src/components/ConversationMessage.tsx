import { ConversationProgressiveBody } from './ConversationProgressiveBody.js'
import type { AgentProviderId, AgentSessionHistoryContentPart, AgentSessionHistoryCollaboration, AgentSessionHistoryMessagePhase, AgentSessionHistoryQuestionAnswer, AgentSessionUserMessage, AgentSessionUserMessageSource, AgentTimelineItemStatus } from '@agentmux/core'
import { AMUX_PROTOCOL_DEFINITIONS } from '@agentmux/core/amux-protocol'
import { parseConversationQuote } from '@agentmux/core/conversation-quote'
import { ConversationQuoteExcerpt, ConversationQuoteSource } from './ConversationQuote.js'
import { parseAgentMuxMessagePrefix, type AgentMuxMessagePrefix } from '@agentmux/core/agent-message-render'
import { capturedNoticeContribution, conversationAutomaticTrigger, conversationTriggerAppearance } from '../lib/conversation-records.js'
import { savedConversationNotificationOrigin, type ConversationItemRef, type ConversationSourceRecord } from '@agentmux/core/conversation'
import { sessionHistoryTextForReading } from '@agentmux/core/session-user-messages'
import { readSessionHistoryTextResource } from '@agentmux/core/session-history-content'
import { SemanticIcon } from '../theme/icons.js'
import { useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { conversationTimeFormatters, formatClock, formatOffset, type ConversationTimeFormatter } from '../lib/conversation-time.js'
import { useContentCopyAction, ContentCopyIntentContext } from '../lib/use-content-copy-action.js'
import { useClientUiPlatform, useConversationSelfLabel, useMarkdownCopyText, useMessageLayout } from '../platform.js'
import { conversationHumanName, externalSpeakerLabel, conversationAgentReference, speakerForDisplay, type ConversationSpeaker, type DescribeSpeaker } from '../lib/conversation-speaker.js'
import { describeConversationInputSource } from '../lib/conversation-input-source.js'
import { ConversationInputDetails } from './ConversationInputDetails.js'
import type { LinkClickModifiers, OpenWorkspaceFile } from './AgentMarkdown.js'
import type { ReadPastedImage } from './ConversationImage.js'
import { conversationAdoptedImages, sameAdoptedImageParts } from '../lib/conversation-adopted-images.js'
import { ConversationResourceImage, readConversationResourceImage, type ConversationHistoryResourceReader, type ConversationNativeResourceRecord } from './ConversationResourceImage.js'
import { ConversationResourceText } from './ConversationResourceText.js'
import { ConversationA2AReferences } from './ConversationA2AReferences.js'
import { ConversationA2AProtocolDetails, ConversationProtocolOriginal } from './ConversationAmuxProtocol.js'
import type { ConversationReceiptMark } from './ConversationReceiptMark.js'
import { ConversationNotificationDetails } from './ConversationNotificationDetails.js'
import { ConversationMoteNotice } from './ConversationMoteNotice.js'
import { parseMoteInputNotice } from '@agentmux/core/mote-input-notice'
import { ConversationActionMenu } from './ConversationActionMenu.js'
export { ConversationMenuCommand, ConversationMenuContribution } from './ConversationActionMenu.js'
import { ConversationInputText } from './ConversationInputText.js'
import { ConversationDeclarations, ConversationProtocolButton, messageDeclarations } from './ConversationDeclarations.js'
import { ConversationResourceFile } from './ConversationResourceFile.js'
import { ConversationToolTrace } from './ConversationToolTrace.js'
import { ConversationReasoningTrace } from './ConversationReasoningTrace.js'
import type { ConversationAnnotationSelection } from '../lib/conversation-annotation.js'
import { conversationMessageSourceKey } from '../lib/conversation-message-location.js'
import { conversationFiles } from '../lib/conversation-files.js'
import { ConversationFiles } from './ConversationFiles.js'
import { ConversationQuestionReply } from './ConversationQuestionReply.js'
import { conversationReplyPreview } from '../lib/conversation-reply-preview.js'
import { ConversationToolPayload } from './ConversationToolPayload.js'
import { ConversationMessageSurface, ConversationMessageBody, ConversationMessageText, ConversationSpeechCard, ConversationEventCard, ConversationRecordContent, SubagentReportCard } from './ConversationMessageCard.js'
import { ConversationMessageDisclosure } from './ConversationMessageDisclosure.js'
import { MarkdownExcerpt } from './MarkdownExcerpt.js'
import { ChannelProfileAvatar } from './ChannelProfileAvatar.js'
import type { ConversationTraceDisclosure } from '../lib/conversation-trace-disclosure.js'

import { ConversationDirectReceipt, ConversationDirectReceiptInspector, ConversationDirectSource, type DirectReceiptReading } from './ConversationDirectReceipt.js'
import { SubmissionPopoverReading } from './ConversationLinkedReceipt.js'
import { ConversationPersonIdentity } from './ConversationPersonIdentity.js'
import { ConversationPrimaryReceipt, ConversationSubmissionMetadata, ConversationSubmissionSummary, type ConversationReceiptOriginals } from './ConversationSubmissionMetadata.js'
import { ConversationSourceLabels } from './ConversationSourceLabels.js'
import type { ConversationSources } from '../lib/conversation-sources.js'

export type ConversationContentBoundary = 'wire' | 'body'

export type ConversationMessageProps = {
  active?: boolean
  /** A captured input receipt keeps this exact message reader with quieter chrome. */
  sendReceipt?: boolean
  primarySubmission?: { record: ConversationSourceRecord; nativeAccepted: boolean }
  capturedAgentSubmission?: ConversationSourceRecord
  showInputSource?: boolean
  /** Original record title: system disclosure heading or compact Provider speech context. */
  recordTitle?: string
  /** A compact speech record can start with its original body before the controls. */
  compact?: boolean | 'body-first'
  /** An exact process step already supplies the record heading; retain this body and its original actions. */
  processContent?: boolean
  /** Presentation continuity for an exact same-author progress group; not a record association. */
  continuation?: boolean
  /** An already-open original disclosure owns the full body, including long human input. */
  expandedContent?: boolean
  /** The original record disclosure supplies the heading and actions. */
  bodyOnly?: boolean
  /** The owning reading position retains explicit expansion by original source. */
  bodyExpanded?: boolean
  onBodyExpandedChange?(open: boolean): void
  expandedOriginals?: ReadonlySet<string>
  onOriginalExpandedChange?(recordId: string, open: boolean): void
  /** Keep secondary identity/context facts in the existing Info disclosure. */
  /** Compact clients keep full provenance in the existing details disclosure. Unread sources stay visible. */
  sourceLabelsInDetails?: boolean
  detailsOnlyMetadata?: boolean
  /** A Provider-recorded public message phase; never inferred from the text. */
  messagePhase?: AgentSessionHistoryMessagePhase
  /** Native actors remain source-scoped; the parent avatar is presentation only. */
  nativeCollaboration?: Extract<AgentSessionHistoryCollaboration, { kind: 'message' }>
  recordedIdentity?: boolean
  revealDetailsSourceKey?: string
  messageDetails?: ReactNode
  /** Original message status stays visible when secondary context moves into Info. */
  messageStatus?: ReactNode
  /** Original record timing supplied by the owning reader; replaces the bare clock. */
  messageTiming?: ReactNode
  messageHeaderTime?: ReactNode
  directMessage?: { messageId: string; senderSessionId: string; recipientRunId?: string } | undefined
  messageBadge?: ReactNode
  /** Move secondary project/source context into Info while retaining the sender ID. */
  contextInDetails?: boolean
  /** The owning conversation supplies the same original reader for an exact submission contribution. */
  renderSubmissionOriginal?(record: ConversationSourceRecord): ReactNode
  receiptOriginals?: ConversationReceiptOriginals | undefined
  readNativeSubmissionText?: (() => string | undefined) | undefined
  /** Independent host actions; the shared reader remains the only message body. */
  messageActions?: ReactNode
  located?: boolean
  /** Original text for records with structured parts; never reconstructed by the host. */
  copyText?: string
  /** A client retains its feedback owner and returns the actual clipboard result. */
  onCopy?: (text: string) => Promise<boolean>
  /** The containing original-record reader supplies its complete Copy action and feedback. */
  copyInParent?: boolean
  messageId?: string
  speaker?: ConversationSpeaker
  /** Read-only identity/role from the one Core timeline; never grants control. */
  conversationEvent?: import('@agentmux/core/conversation').ConversationEvent
  originalRole?: import('@agentmux/core/conversation').ConversationEvent['role']
  /** Recorded source labels from the accepted Core inventory and relations. */
  sources?: ConversationSources | undefined
  /** Current conversation identity, supplied by its host; never inferred from a name. */
  conversationSessionId?: string
  /** Location metadata for any original speech, independent of user input semantics. */
  itemRef?: ConversationItemRef
  inputSource?: AgentSessionUserMessageSource
  publicContent?: AgentSessionUserMessage['publicContent']
  declaredTrigger?: AgentSessionUserMessage['declaredTrigger']
  /** Original Core observation and producer, independent of the recorded message author. */
  inputContext?: AgentSessionUserMessage['inputContext']
  inputContextSource?: AgentSessionUserMessage['inputContextSource']
  /** Current receiving session Host, independent of this message's sender. */
  executionHostId?: string
  describeSpeaker?: DescribeSpeaker
  name?: string
  providerId?: AgentProviderId
  content: string | readonly AgentSessionHistoryContentPart[]
  /** Original input wire may carry an envelope; an already decoded journal body must not be unwrapped again. */
  contentBoundary?: ConversationContentBoundary
  /** Original Core notice identity, supplied only by the qualified platform record. */
  referenceEvidence?: Extract<AgentMuxMessagePrefix, { kind: 'references' }> | undefined
  a2aNotificationId?: string | undefined
  notificationRecords?: readonly ConversationSourceRecord[] | undefined
  locatedSourceKey?: string | null | undefined
  /** Recorded Provider reply semantics; clients never parse message text for these facts. */
  questionAnswers?: readonly AgentSessionHistoryQuestionAnswer[]
  /** Non-blocking notice from the Provider's recorded reading projection. */
  questionDiagnostic?: { code: string; message: string }
  status?: AgentTimelineItemStatus | 'unverified'
  createdAt?: number
  /** Host-selected clock display; the recorded instant remains unchanged. */
  timeFormatter?: ConversationTimeFormatter
  origin?: number
  workspaceRoot?: string
  homeDir?: string
  openWorkspaceFile?: OpenWorkspaceFile
  adoptedImageRecords?: readonly ConversationSourceRecord[] | undefined
  readPastedImage?: ReadPastedImage
  readHistoryResource?: ConversationHistoryResourceReader
  nativeResourceRecord?: ConversationNativeResourceRecord
  openHttpLink?: (url: string, event: LinkClickModifiers) => void
  onContinue?: () => void
  selectionAction?: 'annotate' | 'quote'
  onSelectAnnotation?: (selection: ConversationAnnotationSelection) => void
  expandedTraces?: ReadonlySet<string>
  onToggleTrace?: (traceId: string, open: boolean) => void
  /** One host-owned transient disclosure scope for this exact loaded source. */
  traceDisclosure?: ConversationTraceDisclosure
}

export type ConversationReadingProps = Pick<ConversationMessageProps,
  'workspaceRoot' | 'homeDir' | 'openWorkspaceFile' | 'readPastedImage' | 'openHttpLink' | 'describeSpeaker'>

export type ConversationAnnotation = {
  messageId: string
  quote: string
  note: string
}

export function traceDisclosureKey(messageId: string, partKey: string): string {
  return JSON.stringify([messageId, partKey])
}

export function parseTraceDisclosureKey(key: string): [messageId: string, partKey: string] | null {
  try {
    const parsed = JSON.parse(key)
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'string' &&
      typeof parsed[1] === 'string'
    ) {
      return [parsed[0], parsed[1]]
    }
  } catch {
    // Unknown disclosure keys do not identify a record.
  }
  return null
}

function partText(part: AgentSessionHistoryContentPart): string {
  if (part.kind === 'text') return part.text
  if (part.kind === 'reasoning') return part.redacted ? '' : part.text
  if (part.kind === 'tool-call') return `${part.name}\n${part.input}`
  if (part.kind === 'tool-result') return `${part.name ?? 'Tool result'}\n${part.output}`
  return part.label === undefined ? part.reference : `${part.label}\n${part.reference}`
}

function partHasRenderableContent(part: AgentSessionHistoryContentPart): boolean {
  if (part.kind === 'reasoning' || part.kind === 'tool-call' || part.kind === 'tool-result' || part.kind === 'resource') {
    return true
  }
  return part.text.length > 0
}

/** The shared card's reading criterion, including resources and structured answers. */
export function conversationMessageHasContent(parts: readonly AgentSessionHistoryContentPart[], answers?: readonly AgentSessionHistoryQuestionAnswer[]): boolean {
  return Boolean(answers?.length) || parts.some(partHasRenderableContent)
}

function ConversationCollaborationOriginal({ parts, identity, hasResources }: {
  parts: readonly AgentSessionHistoryContentPart[]
  identity: object
  hasResources: boolean
}) {
  return <details className="log-turn__collaboration-original">
    <summary>{hasResources ? '原始记录与资源引用' : '原始记录'}</summary>
    {hasResources ? <p>此处保留已加载记录与资源引用。使用消息的复制按钮可按需读取并复制完整原文。</p> : null}
    <ConversationToolPayload text={parts.map(partText).join('\n\n')} identity={identity} sourceIdentity={identity} copyLabel={hasResources ? "Copy recorded parts and references" : "Copy original record"} />
  </details>
}

/** A readable message, shared by Activity, native history and Gallery. The host owns identity
 * resolution, timeline ordering, file destinations and continuation; this component owns display. */
export function ConversationMessage({
  active = true, sendReceipt = false, primarySubmission, capturedAgentSubmission, compact: compactLayout = false, processContent = false, continuation = false, expandedContent = false, bodyOnly = false, bodyExpanded, onBodyExpandedChange, expandedOriginals, onOriginalExpandedChange, detailsOnlyMetadata = false, sourceLabelsInDetails = false, recordTitle, messagePhase, recordedIdentity = false, nativeCollaboration: explicitNativeCollaboration, revealDetailsSourceKey, messageDetails, messageStatus, renderSubmissionOriginal, receiptOriginals, readNativeSubmissionText, messageActions, located = false, copyText, onCopy, copyInParent = false,
  speaker: recordedSpeaker, conversationEvent, originalRole, sources, conversationSessionId, itemRef, inputSource, publicContent, declaredTrigger, inputContext, inputContextSource, showInputSource = true, executionHostId, describeSpeaker, name, providerId, content, contentBoundary = 'wire', referenceEvidence, a2aNotificationId, notificationRecords, locatedSourceKey, messageTiming, messageHeaderTime, messageBadge, directMessage, contextInDetails, questionAnswers, questionDiagnostic, status, createdAt, timeFormatter, origin, workspaceRoot = '', homeDir = '', messageId = '',
  openWorkspaceFile, readPastedImage, adoptedImageRecords, readHistoryResource, nativeResourceRecord, openHttpLink, onContinue, selectionAction = 'annotate', onSelectAnnotation, expandedTraces: controlledTraces, onToggleTrace: controlledToggle, traceDisclosure
}: ConversationMessageProps) {
  const readingSubmission = useContext(SubmissionPopoverReading) && sendReceipt
  const compact = Boolean(compactLayout)
  const nativeCollaboration = explicitNativeCollaboration ?? recordedSpeaker?.nativeCollaboration
  const platform = useClientUiPlatform()
  const selfLabel = useConversationSelfLabel()
  const messageLayout = useMessageLayout()
  const renderClock = conversationTimeFormatters(timeFormatter).clock
  const isStringContent = typeof content === 'string'
  const parts: readonly AgentSessionHistoryContentPart[] = isStringContent
    ? [{ kind: 'text', text: content }]
    : content
  const recordSourceKey = conversationMessageSourceKey(itemRef?.agentSessionId ?? conversationSessionId, itemRef?.source ?? inputSource)
    ?? JSON.stringify([conversationSessionId, nativeResourceRecord?.source.providerId, nativeResourceRecord?.source.nativeSessionId, nativeResourceRecord?.recordId, nativeResourceRecord?.turnId])
  const readingIdentity = useMemo(() => ({}), [messageId, recordSourceKey])
  const collaborationPreview = useMemo(() => nativeCollaboration ? conversationReplyPreview(parts.flatMap(part => part.kind === 'text'
    ? [sessionHistoryTextForReading(part)] : []).join('\n\n')).slice(0, 180) : '', [content, Boolean(nativeCollaboration)])
  const collaborationHasResources = nativeCollaboration ? parts.some(part => part.kind === 'resource') : false
  const collaborationOriginal = nativeCollaboration ? <ConversationCollaborationOriginal parts={parts} identity={readingIdentity} hasResources={collaborationHasResources} /> : null
  const hasQuestionAnswers = Boolean(questionAnswers?.length)
  const firstTextIndex = parts.findIndex(part => part.kind === 'text')
  const contextPartIndex = parts.findIndex(part => part.kind === 'text' || part.kind === 'resource' && part.resourceType === 'text')
  const hasContent = conversationMessageHasContent(parts, questionAnswers)
  const hasCopyContent = copyText === undefined ? parts.some((part) => partText(part).length > 0) : copyText.length > 0
  const isTraceOnly = !hasQuestionAnswers && parts.length > 0 && parts.every((part) =>
    part.kind === 'text' ? part.text.trim().length === 0 : !(part.kind === 'resource' && part.resourceType === 'text' && part.content?.kind === 'text'))
  const automaticTrigger = conversationAutomaticTrigger(declaredTrigger, recordedSpeaker)
  const automaticOrigin = automaticTrigger !== undefined
  const speaker = recordedSpeaker ? recordedIdentity || automaticOrigin || referenceEvidence ? recordedSpeaker : speakerForDisplay(recordedSpeaker) : undefined
  const isPeerAgent = speaker?.role === 'agent' && speaker.id.length > 0 &&
    conversationSessionId !== undefined && conversationSessionId.length > 0 && speaker.id !== conversationSessionId
  const inputOrigin = inputSource ? describeConversationInputSource(inputSource) : undefined
  const isSystemContext = speaker?.role === 'system'
  const recordRole = conversationEvent?.role ?? originalRole
  const replySnapshot = recordRole === 'observation'
  const embeddedContent = processContent || replySnapshot
  const triggerCard = !embeddedContent && !nativeCollaboration && !hasQuestionAnswers ? automaticTrigger : undefined
  const bodyFirst = !triggerCard && compactLayout === 'body-first' && !isSystemContext && !embeddedContent && !nativeCollaboration
  const isIncoming = speaker?.role === 'human' || speaker?.role === 'external' || isPeerAgent
  const inputMarkdown = isIncoming || recordedIdentity && speaker?.role === 'unknown'
  const files = useMemo(() => (speaker?.role === 'agent' || replySnapshot) && !isPeerAgent && !compact && messagePhase !== 'progress' && status === 'complete' && openWorkspaceFile
    ? conversationFiles(parts, workspaceRoot, homeDir) : [],
  [speaker?.role, replySnapshot, isPeerAgent, compact, messagePhase, status, openWorkspaceFile, content, workspaceRoot, homeDir])
  const firstText = parts[0]?.kind === 'text' ? sessionHistoryTextForReading(parts[0]) : undefined
  const quoteEligible = parts.length === 1 &&
    !hasQuestionAnswers && !a2aNotificationId && !referenceEvidence && !declaredTrigger && !nativeCollaboration &&
    (recordedSpeaker?.role === 'human' || recordedSpeaker?.role === 'unknown' && inputSource?.kind === 'native')
  const wholeQuoteText = quoteEligible && parts[0]?.kind === 'text' && !parts[0].readingRange ? firstText : undefined
  const quote = useMemo(() => wholeQuoteText === undefined ? null : parseConversationQuote(wholeQuoteText), [wholeQuoteText])
  const isContinuation = triggerCard === 'continuation' && parts.length === 1
  const prefix = useMemo(() => {
    if (quote || contentBoundary !== 'wire' && !isContinuation || hasQuestionAnswers || firstText === undefined) return null
    const parsed = referenceEvidence ?? parseAgentMuxMessagePrefix(firstText)
    if (isContinuation && contentBoundary !== 'wire' && parsed?.protocol?.id !== 'continue') return null
    return a2aNotificationId && parsed?.kind !== 'references' ? null : parsed
  }, [quote, contentBoundary, isContinuation, hasQuestionAnswers, a2aNotificationId, firstText, referenceEvidence])
  const declaredChannel = prefix?.declaredChannel
  const declaredChannelSender = recordedSpeaker?.role === 'unknown' ? declaredChannel : undefined
  const channelApplication = speaker?.external?.actor.application ?? declaredChannelSender?.actor.application
  const cardRole = declaredChannelSender ? 'external' : speaker?.role
  const moteNotice = useMemo(() => isSystemContext && a2aNotificationId && contentBoundary === 'wire' && firstText !== undefined
    ? parseMoteInputNotice(firstText) : null, [isSystemContext, a2aNotificationId, contentBoundary, firstText])
  const a2aReferenceScope = a2aNotificationId ? itemRef : undefined
  const primaryNotice = isSystemContext && a2aNotificationId && prefix?.kind === 'references' ? prefix : null
  const savedNotificationOrigin = primaryNotice ? savedConversationNotificationOrigin(conversationEvent, itemRef, a2aNotificationId) : undefined
  const originalNoticeMessages = (visible: boolean, withDetails = false) => primaryNotice ? <ConversationA2AReferences references={primaryNotice.references} scope={a2aReferenceScope} active={visible} notificationId={a2aNotificationId}
          {...(withDetails ? { renderNoticeDetails: noticeDetails } : {})}
          {...(describeSpeaker ? { describeSpeaker } : {})} workspaceRoot={workspaceRoot} homeDir={homeDir}
          {...(openWorkspaceFile ? { openWorkspaceFile } : {})} {...(readPastedImage ? { readPastedImage } : {})}
          {...(openHttpLink ? { openHttpLink } : {})} {...(timeFormatter ? { timeFormatter } : {})} /> : null
  const mayReadAdoptedImages = !prefix || prefix.kind === 'content' && prefix.declaredHumanMessageId !== undefined
  const providerIdForImages = nativeResourceRecord?.source.providerId
  const nativeSessionIdForImages = nativeResourceRecord?.source.nativeSessionId
  const recordIdForImages = nativeResourceRecord?.recordId
  const turnIdForImages = nativeResourceRecord?.turnId
  const observedImages = useMemo(() => {
    if (!mayReadAdoptedImages || !adoptedImageRecords?.length || !recordIdForImages || typeof content === 'string') return
    return conversationAdoptedImages(adoptedImageRecords, recordIdForImages, content)
  }, [mayReadAdoptedImages, adoptedImageRecords, recordIdForImages, content])
  // Original pages can supply fresh record and part objects for the same attachment.
  const [adoptedImages, setAdoptedImages] = useState(observedImages)
  if (!sameAdoptedImageParts(adoptedImages, observedImages)) setAdoptedImages(observedImages)
  const inlineAdoptedImages = useMemo(() => {
    if (!adoptedImages || !readHistoryResource || !providerIdForImages || !nativeSessionIdForImages || !recordIdForImages) return
    const record = { source: { providerId: providerIdForImages, nativeSessionId: nativeSessionIdForImages },
      recordId: recordIdForImages, ...(turnIdForImages === undefined ? {} : { turnId: turnIdForImages }) }
    const read: ReadPastedImage = async path => {
      const hit = adoptedImages.parts.get(path)
      return hit ? readConversationResourceImage(readHistoryResource, record, hit.index, hit.part.reference)
        : readPastedImage?.(path) ?? null
    }
    return { read, body: adoptedImages.body, indices: new Set(Array.from(adoptedImages.parts.values(), image => image.index)) }
  }, [adoptedImages, readHistoryResource, providerIdForImages, nativeSessionIdForImages, recordIdForImages, turnIdForImages, readPastedImage])
  const readingPrefix = inlineAdoptedImages && prefix?.kind === 'content' ? { ...prefix, body: inlineAdoptedImages.body } : prefix
  const directEnvelope = directMessage && recordedSpeaker?.role === 'agent' && recordedSpeaker.id === directMessage.senderSessionId &&
    prefix?.kind === 'content' && prefix.declaredMessageId === directMessage.messageId && prefix.declaredAgentSessionId === directMessage.senderSessionId ? prefix : null
  const envelopeDetails = !directEnvelope && firstText !== undefined && prefix?.kind === 'content' && prefix.declaredMessageId !== undefined
    ? prefix : null
  const unverifiedEnvelope = Boolean(envelopeDetails && recordedSpeaker?.role === 'unknown')
  const declarations = messageDeclarations(prefix, declaredTrigger)
  const headerDeclarations = declarations && (prefix?.body.trim() || parts.length > 1 || inputContext || declarations.some(context => context.inputContext)) ? declarations : undefined
  // Eligibility is an original author fact; display's unknown -> You mapping is insufficient.
  const humanText = quote ? quote.note : recordedSpeaker?.role === 'human' ? parts.flatMap((part, index) => {
    if (part.kind !== 'text') return []
    if (index === 0 && inlineAdoptedImages) return [inlineAdoptedImages.body]
    return [index === 0 && prefix?.kind === 'content' && (declarations || prefix.declaredHumanMessageId !== undefined)
      ? prefix.body : sessionHistoryTextForReading(part)]
  }).join('\n\n') : ''
  const discloseHuman = !expandedContent && (humanText.length > 1200 || humanText.split('\n').length > 12)
  const discloseBody = (body: ReactNode) => discloseHuman
    ? <ConversationMessageDisclosure key={JSON.stringify([messageId, recordSourceKey, humanText])}
      preview={<MarkdownExcerpt content={humanText.slice(0, 160).trimEnd()} multiline />} reveal={located}
      {...(bodyExpanded === undefined ? {} : { open: bodyExpanded })} {...(onBodyExpandedChange ? { onOpenChange: onBodyExpandedChange } : {})}>{body}</ConversationMessageDisclosure>
    : body
  const eventFace = triggerCard ? conversationTriggerAppearance[triggerCard] : isSystemContext && !primaryNotice && !moteNotice
    ? { title: '系统通知', icon: 'object.notifications' as const } : undefined
  const continuationMarker = isContinuation && prefix?.protocol?.id === 'continue'
  const eventProtocol = triggerCard && (continuationMarker || prefix?.declaredTrigger === triggerCard) ? prefix : undefined
  const eventText = eventFace ? (prefix?.body ?? firstText)?.trim() : undefined
  const foldEvent = Boolean(eventFace && hasContent && !continuationMarker && (parts.length !== 1 || !eventText || eventText.length > 160 ||
    eventText.includes('\n') || !triggerCard && prefix))
  const eventPreview = foldEvent ? prefix?.kind === 'references' ? '引用了 ' + prefix.references.length + ' 封原信'
    : prefix?.protocol ? prefix.protocol.id ? AMUX_PROTOCOL_DEFINITIONS[prefix.protocol.id].title : prefix.protocol.tag
    : prefix?.declaredMessageId ? AMUX_PROTOCOL_DEFINITIONS.a2a.title
    : prefix?.declarationHeadline ?? (conversationReplyPreview(eventText ?? '').slice(0, 160) || recordTitle)
    : !hasContent ? recordTitle : undefined
  const isDeclaredSender = prefix !== null && prefix.sourceLabel.length > 0 && recordedSpeaker?.role === 'unknown' && !declaredChannelSender
  const agentReference = conversationAgentReference(recordedSpeaker, prefix)
  const recordedUnknown = recordedIdentity && recordedSpeaker?.role === 'unknown'
  const declaredDirect = unverifiedEnvelope && envelopeDetails?.declaredAgentSessionId != null
  const missingAuthor = recordedUnknown && !isDeclaredSender && !declaredChannelSender
  const speechAgent = recordedSpeaker?.role === 'agent' && agentReference && !agentReference.declared &&
    !compact && !embeddedContent && !nativeCollaboration && !isTraceOnly && !continuation &&
    (messagePhase !== 'progress' || !isPeerAgent && !recordedIdentity)
  const replyByline = speechAgent && recordedSpeaker.id === conversationSessionId && !recordedIdentity &&
    recordRole === 'message' && messagePhase !== 'progress' && status === 'complete'
  const avatarSize = replyByline ? 18 : undefined
  const described = speaker?.role === 'external' ? describeSpeaker?.(speaker)
    : agentReference && !recordedUnknown && !unverifiedEnvelope ? describeSpeaker?.(agentReference.speaker, avatarSize, agentReference.declared ? 'declared' : undefined) : undefined
  const channelRoomLabel = described?.channelConversationLabel
  const referenceName = described?.name && described.name !== agentReference?.speaker.id ? described.name : undefined
  const senderName = referenceName ?? (agentReference?.declared ? prefix?.packet?.name : name) ?? 'Agent'
  const avatarSpeaker = recordedUnknown || unverifiedEnvelope ? recordedSpeaker : agentReference?.speaker ?? (isDeclaredSender ? recordedSpeaker : speaker)
  const displayProvider = recordedUnknown || unverifiedEnvelope ? undefined : agentReference
    ? described?.providerId ?? (!agentReference.declared && agentReference.speaker.id === conversationSessionId ? providerId : undefined)
    : providerId
  const displayName = unverifiedEnvelope ? '来源待核对' : automaticOrigin ? '自动触发'
    : declaredChannelSender ? declaredChannelSender.profile?.name ?? declaredChannelSender.actor.userId : recordedSpeaker?.role === 'unknown'
    ? recordedIdentity ? conversationEvent?.role === 'observation' ? '作者未记录' : 'Author unknown' : selfLabel
    : speaker?.role === 'external' ? described?.name ?? externalSpeakerLabel(speaker)
    : speaker?.role === 'human' ? conversationHumanName(speaker, selfLabel)
    : described?.name ?? name ?? (isPeerAgent ? speaker.id : isSystemContext ? 'AgentMux' : speaker ? 'Assistant' : 'Activity')
  const person = speechAgent
    ? { name: senderName, identified: true, sessionId: recordedSpeaker.id, key: JSON.stringify([recordSourceKey, messageId, recordedSpeaker.id]) }
    : !bodyFirst && !agentReference && !isDeclaredSender && (cardRole === 'human' || cardRole === 'external')
      ? { name: displayName, identified: recordedSpeaker?.role === 'human' || recordedSpeaker?.role === 'external',
        key: JSON.stringify([recordSourceKey, messageId, recordedSpeaker?.role, speaker?.id, displayName]) } : undefined
  const canAnnotate = onSelectAnnotation !== undefined && messageId.length > 0
  const bodyRef = useRef<HTMLDivElement>(null)
  const platformCopy = useMarkdownCopyText()
  const messageWriter = useMemo(() => onCopy ? (text: string) => onCopy(text) : platformCopy, [onCopy, platformCopy])
  const copyIdentity = useMemo(() => ({}), [readingIdentity, content, copyText, readHistoryResource, nativeResourceRecord?.recordId,
    nativeResourceRecord?.source.providerId, nativeResourceRecord?.source.nativeSessionId, nativeResourceRecord?.turnId])
  const messageCopy = useContentCopyAction(copyIdentity, messageWriter, active, 1600)
  const idCopyIdentity = useMemo(() => ({}), [readingIdentity, agentReference?.speaker.id])
  const idCopy = useContentCopyAction(idCopyIdentity, platformCopy, active, 1600)
  const copyState = messageCopy.state, idCopyState = idCopy.state
  const copyReadError = messageCopy.error instanceof Error ? messageCopy.error.message : undefined

  function selectedText(): ConversationAnnotationSelection | undefined {
    if (!canAnnotate) return
    const current = bodyRef.current?.ownerDocument.getSelection()
    if (!current || current.isCollapsed || !bodyRef.current || !current.rangeCount) return
    const range = current.getRangeAt(0)
    const start = (range.startContainer.nodeType === Node.ELEMENT_NODE ? range.startContainer as Element : range.startContainer.parentElement)?.closest<HTMLElement>('.log-turn__text')
    const end = (range.endContainer.nodeType === Node.ELEMENT_NODE ? range.endContainer as Element : range.endContainer.parentElement)?.closest<HTMLElement>('.log-turn__text')
    // A real rendered text part, never a trace/control or a cross-record range.
    if (!start || start !== end || !bodyRef.current.contains(start)) return
    const quote = range.toString()
    if (!quote.trim()) return
    return { messageId, quote, range: range.cloneRange(), contextElement: start,
      ...(itemRef ? { reference: itemRef } : {}),
      ...(recordedSpeaker?.role === 'agent' && !isPeerAgent && !nativeCollaboration && !processContent ? { answer: true as const } : {}) }
  }
  function captureSelection(): void {
    const selection = selectedText()
    if (selection) onSelectAnnotation?.(selection)
  }

  async function copyMessage(): Promise<void> {
    await messageCopy.copy(async signal => {
      // Explicit whole-message Copy retains every original part, including deferred bodies.
      const complete: AgentSessionHistoryContentPart[] = []
      for (const [index, part] of parts.entries()) {
        signal.throwIfAborted()
        if (part.kind !== 'resource' || part.resourceType !== 'text') complete.push(part)
        else {
          if (!readHistoryResource || !nativeResourceRecord) throw new Error('Complete recorded content is not available. Retry from the original history.')
          complete.push(await readSessionHistoryTextResource(part, index, nativeResourceRecord, readHistoryResource, signal))
        }
      }
      signal.throwIfAborted()
      return complete.some((part, index) => part !== parts[index])
        ? complete.map(partText).filter(t => t.length > 0).join('\n')
        : copyText ?? complete.map(partText).filter(t => t.length > 0).join('\n')
    })
  }

  const partKeys = useMemo(() => {
    const occurrences = new Map<string, number>()
    return parts.map(part => {
      if (isStringContent) return 'text'
      const callId = part.kind === 'tool-call' || part.kind === 'tool-result' ? part.callId ?? null : null
      const occurrenceKey = JSON.stringify([part.kind, callId])
      const occurrence = occurrences.get(occurrenceKey) ?? 0
      occurrences.set(occurrenceKey, occurrence + 1)
      return JSON.stringify([part.kind, callId, occurrence])
    })
  }, [content])
  const traceIds = useMemo(() => parts.flatMap((part, index) => part.kind === 'reasoning' || part.kind === 'tool-call' || part.kind === 'tool-result'
    ? [traceDisclosureKey(messageId, partKeys[index]!)] : []), [content, messageId, partKeys])
  const traceIdsKey = JSON.stringify(traceIds)
  useLayoutEffect(() => { traceDisclosure?.register(readingIdentity, traceIds) }, [traceDisclosure?.register, readingIdentity, traceIdsKey])
  useLayoutEffect(() => () => traceDisclosure?.register(readingIdentity, null), [traceDisclosure?.register, readingIdentity])
  const expandedTraces = controlledTraces ?? traceDisclosure?.expandedTraces
  const onToggleTrace = controlledToggle ?? traceDisclosure?.onToggleTrace
  // The step row is this content's disclosure. A step whose whole body is one tool part shows
  // that payload directly, as captured steps do, rather than nesting a second disclosure under
  // the same title. Steps with several parts keep one disclosure per part.
  const directToolPart = processContent && parts.length === 1 && (parts[0]!.kind === 'tool-call' || parts[0]!.kind === 'tool-result')

  const showOrigin = Boolean(inputOrigin && !channelApplication && !isSystemContext && !(sources?.submissions?.length && inputSource?.kind === 'native') && (showInputSource || inputSource?.kind === 'captured' && inputSource.device))
  const location = located ? <span className="log-turn__location" role="status">已定位此消息</span> : null
  const hasMetadata = Boolean(described?.project || isDeclaredSender || showOrigin || located ||
    !directEnvelope && (prefix && prefix.sourceLabel.length > 0 && !isDeclaredSender && !declaredChannel || prefix?.packet && (!isDeclaredSender || !agentReference)))

  const senderIdentity = agentReference ? <span className="log-turn__sender-id" data-copy-state={idCopyState}>
              <code>{agentReference.speaker.id}</code>
              <button type="button" className="log-turn__id-copy" title={idCopyState === 'copied' ? 'Agent ID copied' : idCopyState === 'failed' ? 'Copy Agent ID failed; retry' : 'Copy Agent ID'}
                aria-label={idCopyState === 'copied' ? 'Agent ID copied' : 'Copy Agent ID'}
                onClick={() => { messageCopy.cancelPreparation(); void idCopy.copy(agentReference.speaker.id) }}>
                {idCopyState === 'copied' ? <SemanticIcon name="action.confirm" size={12} aria-hidden="true" /> : <SemanticIcon name="action.copy" size={12} aria-hidden="true" />}
              </button>
              {idCopyState === 'failed' ? <span className="log-turn__id-copy-error" role="alert">Copy failed · retry</span> : null}
            </span> : null
  const metadataInDetails = unverifiedEnvelope || Boolean(eventFace) || detailsOnlyMetadata || contextInDetails || continuation || Boolean(nativeCollaboration && !sources?.submissions?.length && !located)
  const directOwner = directEnvelope && directMessage?.recipientRunId && itemRef
    ? JSON.stringify([itemRef.hostId, itemRef.agentSessionId, directMessage.senderSessionId, directMessage.recipientRunId, directMessage.messageId]) : undefined
  const [directReading, setDirectReading] = useState<DirectReceiptReading>()
  const journal = directOwner && directReading?.owner === directOwner ? directReading.message : undefined
  const inspector = directOwner && directMessage && itemRef ? { owner: directOwner, direct: directMessage, scope: itemRef,
    message: journal, onRead: setDirectReading, timeFormatter } : undefined
  const submissionMetadata = sources?.submissions?.length ? <ConversationSubmissionMetadata records={sources.submissions} renderClock={renderClock}
          originals={receiptOriginals}
          readNativeText={!prefix && !inputContext && !declaredTrigger && !hasQuestionAnswers ? readNativeSubmissionText : undefined} nativeReadable={inputSource?.kind === 'native' && hasContent}
          {...(expandedOriginals ? { expandedRecords: expandedOriginals } : {})} {...(onOriginalExpandedChange ? { onOpenChange: onOriginalExpandedChange } : {})}
          {...(locatedSourceKey ? { locatedSourceKey } : {})} {...(renderSubmissionOriginal ? { renderOriginal: renderSubmissionOriginal } : {})} /> : null
  // Only the original submission or the already-associated native body owns the visible receipt.
  const primaryReceipt = primarySubmission
    ? <ConversationPrimaryReceipt {...primarySubmission} active={active} renderClock={renderClock} originals={receiptOriginals} /> : null
  const nativeBubble = inputSource?.kind === 'native' && hasContent && !compact && !embeddedContent && !isTraceOnly &&
    (eventFace || speaker?.role === 'human' || speaker?.role === 'external') ? submissionMetadata : null
  const bubbleSubmissions = primaryReceipt ?? (journal ? <ConversationDirectReceipt message={journal} timeFormatter={timeFormatter} /> : nativeBubble)
  const inlineSubmissions = directEnvelope || nativeBubble ? null : submissionMetadata
  const contextAgentBadge = isPeerAgent && !directEnvelope && contextInDetails && !detailsOnlyMetadata
  const metadata = hasMetadata || contextAgentBadge || (!metadataInDetails && (messageStatus || inlineSubmissions)) || sources && !detailsOnlyMetadata ? <div className="log-turn__meta">
        {contextAgentBadge ? <span className="log-turn__sender-kind">Agent</span> : null}
        {!metadataInDetails ? messageStatus : null}
        {!metadataInDetails ? inlineSubmissions : null}
        {!detailsOnlyMetadata && (!sourceLabelsInDetails || sources?.main?.unread) ? <ConversationSourceLabels sources={sources?.main} observation={sources?.collectedReply} /> : null}
        {described?.project ? <span className="log-turn__context" title={`${described.project.name}${described.project.branch ? ` · ${described.project.branch}` : ''} · Current project`}>{described.project.name}{described.project.branch ? <span> · {described.project.branch}</span> : null}</span> : null}
        {isDeclaredSender && !unverifiedEnvelope ? <span className="log-turn__sender-kind" title="Source written in the message header; recorded authorship is unchanged">Declared source</span> : null}
        {showOrigin && inputOrigin ? <span className="log-turn__input-source" title={inputOrigin.title}>
          <SemanticIcon name="action.reply" size={11} aria-hidden="true" /><span>{inputOrigin.caption}</span></span> : null}
        {!metadataInDetails || primaryNotice || moteNotice ? location : null}
        {!directEnvelope && prefix && prefix.sourceLabel.length > 0 && !isDeclaredSender && !declaredChannel ? <span className="log-turn__declared-source">Message header: {prefix.sourceLabel}</span> : null}
        {!directEnvelope && prefix?.packet && (!isDeclaredSender || !agentReference) ? <span className="log-turn__packet-declaration" title={`Declared profile: ${prefix.packet.profile} · Declared time: ${prefix.packet.time}; recorded authorship and time are unchanged`}>From {prefix.packet.name}</span> : null}
      </div> : null

  const clock = createdAt === undefined ? '' : renderClock(createdAt)
  const recordedTime = createdAt === undefined ? null : <span className="log-turn__time" title={origin === undefined
    ? clock : `${clock} · ${formatOffset(createdAt, origin)} from start`}>
    {renderClock === formatClock ? <>{clock.slice(0, 5)}<span className="log-turn__clock-seconds">{clock.slice(5)}</span></> : clock}
  </span>
  const detailSourceLabels = sourceLabelsInDetails && sources ? <ConversationSourceLabels sources={sources.main} observation={replySnapshot ? undefined : sources.collectedReply} /> : null
  const hasMessageMenu = hasCopyContent && !copyInParent && !compact && !embeddedContent && !isSystemContext && !nativeCollaboration && !isTraceOnly && !automaticOrigin
  const copyAction = hasCopyContent && !copyInParent ? <button type="button" className="log-turn__action conversation-copy-action" onClick={() => { void copyMessage() }} title="Copy message" aria-label={copyState === 'copied' ? 'Message copied' : 'Copy message'}>
    <SemanticIcon name={copyState === 'copied' ? 'action.confirm' : 'action.copy'} size={13} />
  </button> : null
  const eventActions = Boolean(triggerCard && (messageActions || copyAction))
  const avatar = embeddedContent || nativeCollaboration ? null : declaredDirect || missingAuthor
    ? <span className="conversation-attribution-mark" data-declared={declaredDirect || undefined}>
      <SemanticIcon name={declaredDirect ? 'conversation.incoming' : 'object.user'} size={15} aria-hidden="true" />
    </span>
    : channelApplication ? <ChannelProfileAvatar key={described?.channelProfile?.checkedAt} url={described?.channelProfile?.profile?.avatarUrl}>
      <span className="conversation-channel-avatar">{Array.from(displayName)[0]?.toUpperCase()}</span>
    </ChannelProfileAvatar>
      : avatarSpeaker ? described?.avatar ?? platform.renderMessageAvatar({
        speaker: avatarSpeaker, ...(avatarSize ? { size: avatarSize } : {}),
        name: recordedUnknown || unverifiedEnvelope ? displayName : agentReference ? senderName : isDeclaredSender ? prefix.sourceLabel : displayName,
        project: described?.project, providerId: displayProvider,
      }) : platform.renderIcon('neutral', 12)
  const card = {
    avatar,
    badges: <>
      {messageBadge}
      {declaredDirect ? <span className="conversation-attribution-label">直发声明</span> : null}
      {bodyFirst && missingAuthor && !unverifiedEnvelope ? <span className="conversation-attribution-label">
        <SemanticIcon name="object.user" size={13} aria-hidden="true" />作者未记录
      </span> : null}
      {channelApplication && !embeddedContent ? <span className="conversation-channel-origin">
        {platform.renderChannelMark?.(channelApplication) ?? <span className="conversation-channel-mark" role="img" aria-label={channelApplication.domain} title={channelApplication.domain}>
          <SemanticIcon name="object.connection" size={13} aria-hidden="true" />
        </span>}
        {declaredChannelSender ? <span>来源未核对</span> : channelRoomLabel ? <span>{channelRoomLabel}</span> : null}
      </span> : null}
      {inspector ? <ConversationDirectSource key={inspector.owner} {...inspector} /> : directEnvelope ? <span className="conversation-a2a-kind" data-direct-message><SemanticIcon name="conversation.incoming" size={14} aria-hidden="true" />直发</span> : null}
      {isPeerAgent && !directEnvelope && !detailsOnlyMetadata && !contextInDetails ? <span className="log-turn__sender-kind">Agent</span> : null}
      {recordTitle && !eventFace && !isSystemContext && !nativeCollaboration ? <span className="log-turn__sender-kind">{recordTitle}</span> : null}
      {hasQuestionAnswers ? <span className="log-turn__sender-kind">问题答复</span> : null}
      {status === 'streaming' ? <span className="log-row__chip" role="status"><SemanticIcon name="status.streaming" size={12} />{eventFace ? '记录中' : 'Streaming'}</span> : null}
      {status === 'failed' && !primaryReceipt ? <span className="log-row__chip log-row__chip--failed" role="status">{platform.renderIcon('failed', 12)}{eventFace ? '失败' : 'Failed'}</span> : null}
      {status === 'unverified' ? <span className="log-row__chip log-row__chip--unverified" role="status">{platform.renderIcon('neutral', 12)}{eventFace ? '待确认' : 'Unverified'}</span> : null}
    </>,
    time: embeddedContent ? null : messageHeaderTime ?? (messageTiming ? null : recordedTime),
    actions: !eventActions && (copyAction || messageActions) || headerDeclarations || directEnvelope || eventProtocol || quote ? <span className="log-turn__actions" data-copy-state={copyState}>
      {eventActions ? null : hasMessageMenu ? <ConversationActionMenu key={JSON.stringify([recordSourceKey, messageId])} active={active} copied={copyState === 'copied'} onCopy={() => { void copyMessage() }}
        annotation={canAnnotate && onSelectAnnotation ? { action: selectionAction, messageId, body: bodyRef, selected: selectedText, edit: onSelectAnnotation } : undefined}>{messageActions}{copyAction}</ConversationActionMenu> : compactLayout ? <>{copyAction}{messageActions}</> : <>{messageActions}{copyAction}</>}
      {quote && firstText !== undefined ? <ConversationQuoteSource quote={quote} raw={firstText} /> : null}
      {directEnvelope && firstText !== undefined ? <ConversationProtocolButton identity={directEnvelope}>
        <section className="conversation-input-details__body">
          <dl><dt>发送会话</dt><dd><code>{directEnvelope.declaredAgentSessionId}</code></dd>
            <dt>消息编号</dt><dd><code>{directEnvelope.declaredMessageId}</code></dd></dl>
          <ConversationProtocolOriginal label="查看原文" raw={firstText} />
        </section>
      </ConversationProtocolButton> : null}
      {eventProtocol && firstText !== undefined ? <ConversationProtocolButton identity={eventProtocol} attachToEvent={continuationMarker}>
        {continuationMarker ? <pre className="conversation-protocol__event-wire">{firstText}</pre>
          : <ConversationProtocolOriginal label="查看原文" raw={firstText} />}
      </ConversationProtocolButton> : null}
      {headerDeclarations ? <ConversationDeclarations contexts={headerDeclarations} /> : null}
    </span> : null,
    feedback: copyState === 'failed' ? <span className="log-turn__copy-error" role="alert">{copyReadError ?? 'Copy failed'} · Retry Copy</span> : null,
    details: eventActions || referenceEvidence || isIncoming || speaker?.role === 'agent' || isSystemContext || messageDetails || envelopeDetails || declaredChannel || recordedIdentity || detailsOnlyMetadata || sourceLabelsInDetails && sources || nativeCollaboration || processContent && recordedTime
      ? <ConversationInputDetails messageId={messageId} revealSourceKey={revealDetailsSourceKey} source={inputSource} publicContent={publicContent} executionHostId={executionHostId} speaker={recordedSpeaker}
        declaredAgentSessionId={prefix?.declaredAgentSessionId} sourceDeclaration={isDeclaredSender ? prefix.sourceLabel : undefined} describeSpeaker={describeSpeaker} recordedIdentity={Boolean(referenceEvidence) || recordedIdentity} protocolDetails={envelopeDetails && firstText !== undefined ? <ConversationA2AProtocolDetails prefix={envelopeDetails} raw={firstText} placement="message-details" declaredIdentity={unverifiedEnvelope ? senderIdentity : null} /> : null} floating={Boolean(envelopeDetails) || !embeddedContent && (!isSystemContext || Boolean(eventFace)) && !nativeCollaboration}>
        {readingSubmission && person ? <ConversationPersonIdentity avatar={avatar} name={person.name} identified={person.identified} sessionId={person.sessionId} /> : null}
        {recordedTime ? <dl className="conversation-input-details__facts"><dt>原记录时间</dt><dd>{recordedTime}</dd></dl> : null}
        {declaredChannel && firstText !== undefined ? <ConversationProtocolOriginal label="查看协议原文" raw={firstText} /> : null}
        {sourceLabelsInDetails && directToolPart && sources?.parts[0] ? <dl className="conversation-input-details__facts"><dt>工具内容来源</dt><dd><ConversationSourceLabels sources={sources.parts[0]} /></dd></dl> : null}
        {detailsOnlyMetadata && !unverifiedEnvelope ? senderIdentity : null}
        {(unverifiedEnvelope || bodyFirst && recordedUnknown) && !inputSource ? <dl className="conversation-input-details__facts"><dt>Recorded author</dt><dd>Not recorded</dd></dl> : null}
        {envelopeDetails && metadataInDetails && metadata && detailSourceLabels
          ? <div className="conversation-input-details__sources">{metadata}{detailSourceLabels}</div>
          : <>{metadataInDetails ? metadata : null}{detailSourceLabels}</>}
        {eventFace && recordTitle ? <dl className="conversation-input-details__facts"><dt>原记录标题</dt><dd>{recordTitle}</dd></dl> : null}
        {inspector ? <ConversationDirectReceiptInspector key={inspector.owner} {...inspector} /> : null}
        {messageDetails}{directEnvelope ? submissionMetadata : null}{collaborationOriginal}
        {eventActions ? <div className="conversation-event-details__actions">{messageActions}{copyAction}</div> : null}
      </ConversationInputDetails> : null,
    metadata: <>{capturedAgentSubmission && !directEnvelope ? <ConversationSubmissionSummary record={capturedAgentSubmission} renderClock={renderClock} showTime={false} attentionOnly /> : null}{metadataInDetails && (location || messageStatus || inlineSubmissions) ? <div className="log-turn__meta">{messageStatus}{inlineSubmissions}{location}</div> : null}{!metadataInDetails ? metadata : null}
      {sources && detailsOnlyMetadata && !nativeCollaboration && (!sourceLabelsInDetails || sources.main?.unread) ? <div className="log-turn__meta"><ConversationSourceLabels sources={sources.main} observation={sources.collectedReply} /></div> : null}
    </>,
    renderBody
  }

  if (bodyOnly) return <ContentCopyIntentContext.Provider value={messageCopy.cancelPreparation}>{renderBody()}</ContentCopyIntentContext.Provider>

  return (
    <ContentCopyIntentContext.Provider value={messageCopy.cancelPreparation}><ConversationMessageSurface
      notice={Boolean(primaryNotice || moteNotice)}
      data-reference-evidence={referenceEvidence ? true : undefined}
      data-compact={compact || undefined}
      data-body-first={bodyFirst || undefined}
      data-send-receipt={sendReceipt || undefined}
      data-process-content={processContent || undefined}
      data-native-collaboration={nativeCollaboration ? true : undefined}
      data-conversation-event-id={conversationEvent?.id}
      data-conversation-event-revision={conversationEvent?.revision}
      data-conversation-role={recordRole}
      data-conversation-author={conversationEvent ? JSON.stringify(conversationEvent.author) : undefined}
      data-message-phase={messagePhase}
      data-message-continuation={continuation || undefined}
      data-recorded-identity={recordedIdentity || undefined}
      data-message-id={messageId || undefined}
      data-a2a-notification-id={a2aNotificationId}
      data-message-source-key={conversationMessageSourceKey(itemRef?.agentSessionId ?? conversationSessionId, itemRef?.source ?? inputSource)}
      data-conversation-item-ref={itemRef ? JSON.stringify(itemRef) : undefined}
      data-message-located={located || undefined}
      tabIndex={-1}
      speakerRole={unverifiedEnvelope ? recordedSpeaker?.role : cardRole}
      data-speaker-relation={isPeerAgent ? 'other-agent' : undefined}
      personIdentity={Boolean(person && !embeddedContent && !nativeCollaboration)}
      data-message-direction={referenceEvidence ? undefined : isIncoming || declaredChannelSender ? 'incoming' : 'outgoing'}
      data-conversation-event-kind={eventFace ? triggerCard ?? 'system' : undefined}
      data-automatic-trigger={triggerCard}
      data-declared-source={prefix?.sourceLabel}
      data-status={status}
      data-trace-only={isTraceOnly ? 'true' : undefined}
      bubble={!unverifiedEnvelope && messagePhase !== 'progress' && !compact && !isTraceOnly && (cardRole === 'agent' || cardRole === 'human' || cardRole === 'external')}
      data-message-layout={replyByline || (!unverifiedEnvelope && messageLayout === 'stacked' && messagePhase !== 'progress' &&
        !compact && !isTraceOnly && (cardRole === 'human' || cardRole === 'external')) ? 'stacked' : undefined}
    >
      {referenceEvidence && firstText !== undefined ? <div className="log-turn__head">
        <div className="log-turn__identity"><div className="log-turn__title">
          <ConversationProtocolButton identity={referenceEvidence} inline label="原信引用">
            <ConversationA2AProtocolDetails prefix={referenceEvidence} raw={firstText} placement="popover" />
          </ConversationProtocolButton>
        </div>{card.time}</div>
        {card.actions}{card.details}{card.feedback}
      </div> : moteNotice ? <>
        <ConversationMoteNotice identity={readingIdentity} notice={moteNotice} scope={a2aReferenceScope} routeHostId={executionHostId} active={active} time={card.time} />
        {parts.length > 1 ? renderBody() : null}
      </> : primaryNotice && savedNotificationOrigin ? null : primaryNotice ? <>
        <div ref={bodyRef} className="conversation-a2a-notice__messages" onMouseUp={canAnnotate ? captureSelection : undefined} onKeyUp={canAnnotate ? captureSelection : undefined}>
        {originalNoticeMessages(active, true)}
        {parts.length > 1 ? renderBody() : null}
        </div>
        {status === 'streaming' || status === 'failed' || status === 'unverified' ? <div className="conversation-a2a-originals__pending" role="status">通知 · {card.badges}</div> : null}
      </> : nativeCollaboration ? <SubagentReportCard {...card} identity={readingIdentity} collaboration={nativeCollaboration} located={located}
        preview={collaborationPreview} hasResources={collaborationHasResources} emptyText={!collaborationPreview && parts.every(part => part.kind === 'text')} />
        : eventFace ? <ConversationEventCard {...card} {...eventFace} identity={readingIdentity} summary={eventPreview} fold={foldEvent} reveal={located} receipt={bubbleSubmissions}
          renderBody={continuationMarker ? undefined : card.renderBody} />
        : readingSubmission ? <ConversationRecordContent {...card} time={null} bodyFirst />
        : embeddedContent ? <ConversationRecordContent {...card} bodyFirst={replySnapshot} />
        : <ConversationSpeechCard {...card} bodyFirst={bodyFirst} person={person} senderIdentity={unverifiedEnvelope || detailsOnlyMetadata ? null : senderIdentity} sender={
          bodyFirst && recordedUnknown && !unverifiedEnvelope ? null : <span className="log-turn__who">{unverifiedEnvelope || recordedUnknown ? displayName : agentReference ? senderName : isDeclaredSender ? prefix.packet?.name ?? prefix.sourceLabel : displayName}</span>
        } />}
      {eventFace ? null : bubbleSubmissions}
      {messageTiming}
      {(!primaryNotice || savedNotificationOrigin || moteNotice) && noticeDetails()}
      {questionDiagnostic ? <p className="agent-interaction__error" role="status" data-question-reply-diagnostic={questionDiagnostic.code}>{questionDiagnostic.message}</p> : null}
      {onContinue ? <button type="button" className="log-turn__continue" onClick={onContinue}>Continue from here</button> : null}
    </ConversationMessageSurface></ContentCopyIntentContext.Provider>
  )
  function noticeDetails(mark?: ConversationReceiptMark, receipt?: ReactNode, receiptTitle?: string) {
    const origin = capturedNoticeContribution(a2aNotificationId, notificationRecords)
    return a2aNotificationId ? <ConversationNotificationDetails key={JSON.stringify([itemRef?.hostId, itemRef?.agentSessionId, a2aNotificationId, origin?.id ?? recordSourceKey])} mark={mark} receipt={receipt} receiptTitle={receiptTitle} notificationId={a2aNotificationId} savedOrigin={savedNotificationOrigin} protocol={firstText}
        {...(savedNotificationOrigin && primaryNotice ? { renderOriginals: (open: boolean) => originalNoticeMessages(active && open) } : {})}
        records={notificationRecords} locatedSourceKey={locatedSourceKey}>
        {primaryNotice || moteNotice ? <>{createdAt === undefined ? null : <p>通知记录时间 · {renderClock(createdAt)}</p>}{metadata}{messageDetails}{card.actions}{card.feedback}</> : null}
      </ConversationNotificationDetails> : null
  }
  function renderBody(contentId?: string): ReactNode {
    return hasContent ? discloseBody(
        <ConversationMessageBody ref={primaryNotice || moteNotice ? undefined : bodyRef} id={contentId}
          onMouseUp={canAnnotate && !primaryNotice ? captureSelection : undefined} onKeyUp={canAnnotate && !primaryNotice ? captureSelection : undefined}>
          {hasQuestionAnswers && firstTextIndex < 0 ? <ConversationQuestionReply visible={active} reveal={located} answers={questionAnswers!} primaryMessageBody={!processContent}
            inputMode={inputMarkdown} workspaceRoot={workspaceRoot} homeDir={homeDir}
            {...(openWorkspaceFile ? { openWorkspaceFile } : {})} {...(readPastedImage ? { readPastedImage } : {})} {...(openHttpLink ? { openHttpLink } : {})} /> : null}
          {parts.map((part, index) => {
            if ((primaryNotice || moteNotice) && index === 0) return null
            const key = partKeys[index]!
            return part.kind === 'text' && hasQuestionAnswers && index === firstTextIndex ? <ConversationQuestionReply visible={active} reveal={located} key={key} primaryMessageBody={!processContent}
              answers={questionAnswers!} originalText={part.text} inputMode={inputMarkdown} workspaceRoot={workspaceRoot} homeDir={homeDir}
              {...(openWorkspaceFile ? { openWorkspaceFile } : {})} {...(readPastedImage ? { readPastedImage } : {})} {...(openHttpLink ? { openHttpLink } : {})} />
            : part.kind === 'text' ? <ConversationMessageText key={key} tabIndex={-1}>
              <ConversationInputText visible={active} reveal={located} primaryMessageBody={!processContent}
                text={quote?.note ?? (index === 0 ? inlineAdoptedImages?.body : undefined) ?? sessionHistoryTextForReading(part)}
                prefix={index === 0 ? readingPrefix : null} declaredTrigger={index === 0 ? declaredTrigger : undefined} moteSender={described?.identifiedMote}
                triggerInHeading={index === 0 && Boolean(triggerCard)}
                directEnvelope={index === 0 && Boolean(directEnvelope)}
                declarationsInHeader={index === 0 && Boolean(headerDeclarations)}
                channelProtocolInDetails={index === 0 && Boolean(declaredChannel)}
                a2aProtocolInMessageDetails={index === 0 && Boolean(envelopeDetails)}
                unverifiedEnvelope={index === 0 && unverifiedEnvelope}
                embedIdentity={messageId && (conversationSessionId || itemRef || nativeResourceRecord) ? JSON.stringify([executionHostId, conversationSessionId, recordSourceKey, messageId, index]) : undefined}
                a2aReferenceScope={a2aReferenceScope} a2aNotificationId={a2aNotificationId} describeSpeaker={describeSpeaker}
                inputContext={index === contextPartIndex ? inputContext : undefined} inputContextSource={inputContextSource}
                inputMode={inputMarkdown || Boolean(declaredChannelSender)} workspaceRoot={workspaceRoot} homeDir={homeDir}
                {...(openWorkspaceFile ? { openWorkspaceFile } : {})}
                {...(inlineAdoptedImages ? { readPastedImage: inlineAdoptedImages.read } : readPastedImage ? { readPastedImage } : {})}
                {...(openHttpLink ? { openHttpLink } : {})}
              />{quote ? <ConversationQuoteExcerpt key={quote.quote} text={quote.quote} /> : null}</ConversationMessageText> : part.kind === 'tool-call' || part.kind === 'tool-result' ? directToolPart ? (
              <div key={key} className="conversation-tool-trace__payload conversation-tool-trace__payload--direct" data-trace-kind={part.kind}
                {...(part.kind === 'tool-result' && part.failed ? { 'data-status': 'failed' } : {})} data-call-id={part.callId}>
                <ConversationToolPayload text={part.kind === 'tool-call' ? part.input : part.output} identity={readingIdentity} sourceIdentity={readingIdentity}
                  leading={!sourceLabelsInDetails || sources?.parts[index]?.unread ? <ConversationSourceLabels sources={sources?.parts[index]} /> : null}
                  direction={part.kind === 'tool-call' ? 'input' : 'output'}
                  {...(part.callId ? { callId: part.callId } : {})} copyLabel={part.kind === 'tool-call' ? 'Copy tool input' : 'Copy tool output'} />
              </div>
            ) : (
              <ConversationToolTrace sources={sources?.parts[index]} key={key} part={part} workspaceRoot={workspaceRoot}
                copyIdentity={readingIdentity}
                traceId={traceDisclosureKey(messageId, key)}
                {...(expandedTraces ? { expanded: expandedTraces.has(traceDisclosureKey(messageId, key)) } : {})}
                {...(onToggleTrace ? { onToggle: (open: boolean) => onToggleTrace(traceDisclosureKey(messageId, key), open) } : {})} />
            ) : part.kind === 'reasoning' ? (
              <ConversationReasoningTrace
                active={active}
                key={key}
                part={part}
                sources={sources?.parts[index]}
                copyIdentity={readingIdentity}
                workspaceRoot={workspaceRoot}
                homeDir={homeDir}
                traceId={traceDisclosureKey(messageId, key)}
                {...(expandedTraces ? { expanded: expandedTraces.has(traceDisclosureKey(messageId, key)) } : {})}
                {...(onToggleTrace ? { onToggle: (open) => onToggleTrace(traceDisclosureKey(messageId, key), open) } : {})}
                {...(openWorkspaceFile ? { openWorkspaceFile } : {})}
                {...(readPastedImage ? { readPastedImage } : {})}
                {...(openHttpLink ? { openHttpLink } : {})}
              />
            ) : part.resourceType === 'text' && readHistoryResource && nativeResourceRecord ? (
              <ConversationResourceText sources={sources?.parts[index]} quoteEligible={quoteEligible} active={active} key={key} part={part} partIndex={index} record={nativeResourceRecord} readResource={readHistoryResource} workspaceRoot={workspaceRoot} homeDir={homeDir} inputMode={inputMarkdown} declaredTrigger={index === 0 ? declaredTrigger : undefined} contentBoundary={hasQuestionAnswers ? 'body' : contentBoundary} {...(a2aNotificationId ? { a2aNotificationId } : {})}
                embedIdentity={messageId ? JSON.stringify([executionHostId, conversationSessionId, recordSourceKey, messageId, index]) : undefined}
                a2aReferenceScope={a2aReferenceScope} describeSpeaker={describeSpeaker}
                inputContext={index === contextPartIndex ? inputContext : undefined} inputContextSource={inputContextSource}
                {...(openWorkspaceFile ? { openWorkspaceFile } : {})} {...(readPastedImage ? { readPastedImage } : {})} {...(openHttpLink ? { openHttpLink } : {})} />
            ) : inlineAdoptedImages?.indices.has(index) ? null : part.resourceType === 'image' && readHistoryResource && nativeResourceRecord ? (
              <ConversationProgressiveBody key={key} heavy reveal={located}><ConversationResourceImage active={active} part={part} partIndex={index} record={nativeResourceRecord} readResource={readHistoryResource} /></ConversationProgressiveBody>
            ) : part.resourceType === 'file' ? (
              <ConversationResourceFile active={active} key={key} part={part} partIndex={index} record={nativeResourceRecord} readResource={readHistoryResource} />
            ) : <div key={key} className="log-turn__resource">
              <span>{part.label ?? `${part.resourceType} resource`}</span>
              <code>{part.reference}</code>
              <small>Resource reference; preview is not available here.</small>
            </div>
          })}
          {files.length > 0 && openWorkspaceFile ? <ConversationFiles active={active} files={files} openFile={openWorkspaceFile} snapshot={replySnapshot} /> : null}
        </ConversationMessageBody>
      ) : null
  }
}
