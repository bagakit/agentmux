import { looksLikeMarkdown } from '@agentmux/client-ui/agent-markdown'
import { PointerRestGateContext } from '../lib/pointer-rest-gate'
import { holdRevealedCard } from '../lib/focus-preview-transit'
import { FocusRelationKey } from './FocusRelationMark'
import type { QuestionTrail } from '../lib/focus-question-trail'
import { focusMessageVoice } from '../lib/focus-message-markers'
import { focusExcerptLabel, hasHiddenParts } from '../lib/focus-work-clips'
import { focusReaderExcerpt, focusRecordSummary, focusRecordTitle, matchesNotice } from '../lib/focus-record-summary'
import { FocusRelations } from './FocusCardRelations'
import { FocusExcerpt } from './FocusExcerpt'
import { FocusMessageContext } from './FocusMessageContext'
import { sameFocusTrack, type FocusMessageLine } from '../lib/focus-message-context'
import { defaultRangeExtractor, measureElement, observeElementRect, useVirtualizer } from '@tanstack/react-virtual'
import { COLLECTED_REPLY_TITLE, describeCapturedConversationSource } from '@agentmux/client-ui/conversation-sources'
import { ConversationCoverage } from '@agentmux/client-ui/components/ConversationCoverage'
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react'
import type { AgentSessionHistoryResourceRequest } from '@agentmux/core'
import { autoUpdate, computePosition, offset, shift, size, type VirtualElement } from '@floating-ui/dom'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { conversationMessageEvidence, describeConversationRecordSource, type ConversationRecord } from '@agentmux/client-ui/conversation-records'
import { completedNativeReply } from '@agentmux/client-ui/conversation-files'
import type { FocusContext } from '../lib/focus-context'
import type { FocusHierarchyFacts, FocusProjectLane } from '../lib/focus-project-lanes'
import { ConversationMessage } from '@agentmux/client-ui/components/ConversationMessage'
import { ShowOnTimeline, type LocateRecords } from './FocusTimelineFind'
import { FocusSpeakerAvatar } from './FocusSpeakerAvatar'
import type { FocusDescribeSpeaker } from '../lib/conversation-sender-details'
import { WindowOverlayPortal } from './WindowOverlayHost'
import { api } from '../lib/api'
import { createFocusTimeFormatters, type FocusTimeFormatters } from '../lib/focus-timeline-ruler'
import { conversationA2ANotificationId, conversationItemRef } from '@agentmux/core/conversation'
import type { RevealConversationItem } from '../lib/mailbox-message-navigation'

const ThemeConversationOutgoingIcon = semanticIconComponent('conversation.outgoing')
const ThemeObjectConversationIcon = semanticIconComponent('object.conversation')
const ThemeActionCloseIcon = semanticIconComponent('action.close')


export type FocusMessageReader = {
  onLocate?: { now: number; begin: LocateRecords }
  scope: string | undefined
  messages: readonly ConversationRecord[]; loading: boolean; coverage: string; error: string | null
  onMessage(message: ConversationRecord): void
  serviceNotice?: string | null
} & ({ selectionOnly: true } | {
  selectionOnly?: false
  describeSpeaker: FocusDescribeSpeaker
  selectedId: string | undefined
  contexts: readonly { id: string; name: string; workspaceName: string; details?: string }[]; contextId: string | null; canContinue: boolean
  onContext(id: string): void; onContinue(): void; onRefresh(): void
  sourceCoverage?: string; sourceError?: string | null; onMoreSources?: (() => void) | undefined; onRefreshSources?: () => void
  windowFrozen?: boolean
})

// Give the virtual list its final viewport before the first measurement.
// React owns these properties while expanded and removes them on return
// to an anchored preview, even when the same portal is kept mounted.
const readerBounds = {
  width: 'min(968px, 100vw - 32px)', height: 'min(704px, 100vh - 48px)', maxHeight: 'none',
  inset: 0, margin: 'auto'
}

const readPastedImage = (path: string) => api.ui.readPastedImage(path)

// Selecting the recipient can remount the track before the preview opens.
function replacementMarker(header: HTMLElement, anchor: HTMLElement) {
  const timeline = header.closest('.recent-focus')
  const trackId = anchor.closest<HTMLElement>('[data-focus-timeline-id]')?.dataset.focusTimelineId
  const messageId = anchor.dataset.messageId
  const matches = timeline && trackId && messageId ? [...timeline.querySelectorAll<HTMLElement>('.recent-focus__message')].filter(marker =>
    marker.dataset.messageId === messageId && marker.closest<HTMLElement>('[data-focus-timeline-id]')?.dataset.focusTimelineId === trackId
  ) : []
  return matches.length === 1 ? matches[0] : undefined
}

/** One inspected recorded message. Current Context facts never become its historical author or Run. */
export function FocusMessagePreview({ follow, nearby, headerRef, initialBounds, active = true, autoFocus = true, message, originalSource, sender, recipient, recipientName, workspaceRoot, lane, hierarchy, interactive, anchor, reader, describeSpeaker, timeFormatters, onSelect, onReveal, onClose, onMouseEnter, onMouseLeave }: {
  follow?: { trail: QuestionTrail; begin: LocateRecords } | undefined
  nearby?: readonly FocusMessageLine[] | undefined
  headerRef?: RefObject<HTMLElement | null>
  initialBounds?: DOMRect | undefined
  autoFocus?: boolean
  active?: boolean
  originalSource?: boolean
  describeSpeaker: FocusDescribeSpeaker
  message: ConversationRecord | undefined; sender: FocusContext | undefined; recipient: FocusContext | undefined
  lane: FocusProjectLane | undefined; hierarchy: FocusHierarchyFacts | undefined
  interactive: boolean; anchor: HTMLElement; reader?: FocusMessageReader; onSelect(id: string): void; onClose(): void
  onReveal?: RevealConversationItem | undefined
  recipientName?: string | undefined; workspaceRoot?: string | undefined
  onMouseEnter?(): void; onMouseLeave?(): void
  timeFormatters?: FocusTimeFormatters
}) {
  const time = timeFormatters ?? createFocusTimeFormatters('system')
  const hasContext = !!nearby?.length && !interactive
  const expanded = !!reader && interactive
  const element = useRef<HTMLDivElement>(null)
  const previewId = useId()
  const pointerGate = useContext(PointerRestGateContext)
  const returnFocus = useRef<'previous' | 'marker' | false>('previous')
  const closePreview = useCallback((keyboard: boolean) => {
    if (element.current) holdRevealedCard(element.current, pointerGate, previewId)
    if (keyboard && returnFocus.current) returnFocus.current = 'marker'
    onClose()
  }, [onClose, pointerGate, previewId])
  const focusIntent = useRef(autoFocus); focusIntent.current = autoFocus
  const [navigationFeedback, setNavigationFeedback] = useState<{ kind: 'pending' | 'unavailable'; message: string } | null>(null)
  const revealGeneration = useRef(0)
  useLayoutEffect(() => {
    setNavigationFeedback(null)
    return () => { ++revealGeneration.current }
  }, [message, originalSource, recipient?.access?.identity.runtimeId])
  const insidePointer = useRef<PointerEvent | null>(null)
  const notices = useContext(FocusRelations)?.notices
  const speaker = message?.speaker
  const reply = message?.kind === 'assistant-message'
  const system = speaker?.role === 'system'
  const agent = speaker?.role === 'agent'
  const authorId = agent ? speaker.id : undefined
  const described = speaker ? describeSpeaker(speaker) : undefined
  const topic = sender?.topicId && lane ? hierarchy?.topics[lane.workspaceId]?.find(item => item.id === sender.topicId) : undefined
  const branch = sender?.workspace?.branch ?? hierarchy?.worktrees.find(item => item.hostId === sender?.hostId && item.path === sender.workspacePath)?.branch
  const project = lane?.projectWorkspaceId ? lane.labels[0] : sender?.workspace?.name
  const targetName = recipient?.name ?? recipientName ?? message?.agentSessionId ?? 'Context'
  const hoverText = !interactive && message ? focusReaderExcerpt(message, notices) : undefined
  const observation = message?.role === 'observation' && message.original.kind === 'captured'
    ? describeCapturedConversationSource(message.original.item.source).label : undefined
  const roleName = speaker?.nativeCollaboration ? 'Native collaboration' : message?.role === 'interaction' ? 'Recorded interaction' : observation ? 'Author unknown' : system ? 'System message' : speaker?.role === 'external' ? 'External message' : speaker?.role === 'human' ? 'Human message' : agent ? reply ? 'Agent reply' : 'Agent input' : 'Prompt · Sender not recorded'
  const executionHostId = message?.executionHostId, agentSessionId = message?.agentSessionId
  const originalResource = recipient?.access?.conversationPort?.resource
  const readHistoryResource = useCallback(async (input: AgentSessionHistoryResourceRequest) => {
    if (originalSource) {
      if (originalResource) return originalResource(input)
      throw new Error('The original source is unavailable. The message is still readable. Reconnect the source to load this resource.')
    }
    if (!executionHostId || !agentSessionId) throw new Error('The original conversation Host is unknown. Its recorded text remains readable; reopen its original source to read this resource.')
    return api.sessions.historyResource({ hostId: executionHostId, agentSessionId }, input)
  }, [originalSource, originalResource, executionHostId, agentSessionId])
  const resources = message?.contentParts.filter(part => part.kind !== 'text').map(part => part.kind === 'resource' ? `${part.label ?? part.reference}` : part.kind === 'tool-call' ? `Tool call · ${part.name}` : part.kind === 'tool-result' ? `Tool result${part.name ? ` · ${part.name}` : ''}` : 'Reasoning record') ?? []
  useLayoutEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const surface = element.current
    if (!surface) return
    // The window Portal outlives the visible Timeline. Keep its reading position
    // while releasing focus, positioning and document input to the active surface.
    if (!active) {
      surface.style.removeProperty('visibility')
      if (previous && surface.contains(previous)) previous.blur()
      return
    }
    const priorDescription = anchor.getAttribute('aria-describedby')
    anchor.setAttribute('aria-describedby', previewId)
    returnFocus.current = 'previous'
    let disposed = false
    const header = headerRef?.current ?? anchor.closest('.recent-focus')!.querySelector<HTMLElement>('.recent-focus__header')!
    let positioned = false
    const revealPosition = () => {
      surface.style.visibility = 'visible'
      if (positioned) return
      positioned = true
      if (interactive && focusIntent.current && (document.activeElement === previous || document.activeElement === document.body)) surface.focus()
    }
    let stopPosition: (() => void) | undefined
    if (expanded) revealPosition()
    else {
      let markerBounds = initialBounds ?? anchor.getBoundingClientRect()
      const reference: VirtualElement = {
        contextElement: header,
        getBoundingClientRect() {
          if (anchor.isConnected) markerBounds = anchor.getBoundingClientRect()
          return new DOMRect(markerBounds.left, header.getBoundingClientRect().top, markerBounds.width, 0)
        }
      }
      const update = async () => {
        const { x, y } = await computePosition(reference, surface, {
          strategy: 'fixed', placement: 'top', middleware: [offset(6), shift({ padding: 8 }), size({ padding: 8,
            apply({ availableWidth, availableHeight }) {
              if (disposed) return
              surface.style.width = `${Math.max(0, Math.min(hasContext ? 440 : 366, availableWidth))}px`
              surface.style.maxHeight = `${Math.max(0, Math.min(560, window.innerHeight * .74, availableHeight))}px`
            }
          })]
        })
        if (disposed) return
        Object.assign(surface.style, { left: `${x}px`, top: `${y}px` })
        revealPosition()
      }
      stopPosition = autoUpdate(reference, surface, () => { void update() })
    }
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault(); event.stopPropagation()
        closePreview(true)
      }
    }
    const outside = (event: PointerEvent) => {
      // A nested image Portal remains inside this React subtree, though DOM.contains is false.
      if (insidePointer.current === event) { insidePointer.current = null; return }
      if (interactive && event.target instanceof Node && !surface.contains(event.target) && !(event.target instanceof Element && event.target.closest('.recent-focus__message, [data-focus-project-scope-control]'))) onClose()
    }
    document.addEventListener('keydown', dismiss)
    document.addEventListener('pointerdown', outside)
    return () => {
      disposed = true
      stopPosition?.()
      document.removeEventListener('keydown', dismiss)
      document.removeEventListener('pointerdown', outside)
      if (anchor.getAttribute('aria-describedby') === previewId) {
        if (priorDescription) anchor.setAttribute('aria-describedby', priorDescription)
        else anchor.removeAttribute('aria-describedby')
      }
      if (!surface.hidden && interactive && returnFocus.current && surface.contains(document.activeElement)) {
        const target = returnFocus.current === 'marker' && anchor.dataset.messageId
          ? anchor.isConnected ? anchor : replacementMarker(header, anchor)
          : previous
        if (target?.isConnected) target.focus()
      }
    }
  }, [active, anchor, headerRef, initialBounds, expanded, hasContext, interactive, onClose, closePreview, previewId])
  const navigate = (context: FocusContext | undefined) => {
    if (!context) return
    returnFocus.current = false
    onSelect(context.id)
    onClose()
  }
  const reveal = async () => {
    if (!message) return
    const generation = ++revealGeneration.current
    const itemRef = conversationItemRef(message)
    if (!itemRef) { setNavigationFeedback({ kind: 'unavailable', message: 'Original Host is unknown. The recorded content remains readable.' }); return }
    if (!onReveal) {
      if (originalSource) setNavigationFeedback({ kind: 'unavailable', message: 'The original reading location is unavailable. The message is kept.' })
      else navigate(recipient)
      return
    }
    setNavigationFeedback({ kind: 'pending', message: 'Locating original record…' })
    try {
      const result = await onReveal(itemRef, message.executionHostId)
      if (generation !== revealGeneration.current) return
      if (result.kind === 'located') {
        returnFocus.current = false
        onClose()
      } else setNavigationFeedback(result.kind === 'unavailable' ? { kind: 'unavailable', message: result.message } : null)
    } catch (cause) {
      if (generation === revealGeneration.current) setNavigationFeedback({ kind: 'unavailable', message: cause instanceof Error ? cause.message : String(cause) })
    }
  }
  return <WindowOverlayPortal layer={interactive ? 'popover' : 'tooltip'}><div ref={element} id={previewId} tabIndex={interactive ? -1 : undefined} className="recent-focus__message-preview" data-interactive={interactive}
    hidden={!active} inert={!active} data-state={active ? 'open' : 'closed'}
    data-with-context={hasContext || undefined}
    data-expanded-reader={expanded || undefined} style={expanded ? readerBounds : undefined}
    data-record-list={reader && reader.messages.length > 1 ? '' : undefined}
    data-preview-message-id={message?.id} data-message-author={speaker?.role}
    onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave} onPointerDownCapture={event => { insidePointer.current = event.nativeEvent }} role={interactive ? 'dialog' : 'tooltip'} aria-label="Message">
    <header>{!interactive && speaker ? <FocusSpeakerAvatar speaker={speaker} identity={described!} size={20} /> : <ThemeObjectConversationIcon size={14} aria-hidden="true" />}<strong>{interactive ? reader ? 'Conversation records' : targetName : message ? focusRecordTitle(message, described?.name ?? 'Input', notices) : 'Input'}</strong>
      {!interactive ? <span className="recent-focus__author-kind">{roleName}</span> : null}
      {interactive ? <button type="button" className="icon-button" aria-label="Close message" onClick={event => closePreview(event.detail === 0)}><ThemeActionCloseIcon size={12} /></button> : null}</header>
    {reader && <FocusRecordBrowser key={reader.selectionOnly ? JSON.stringify([reader.scope, anchor.dataset.messageId]) : reader.scope}
      reader={reader} overview={expanded && !message} selectedId={reader.selectionOnly ? message?.id : reader.selectedId}
      describeSpeaker={reader.selectionOnly ? describeSpeaker : reader.describeSpeaker} time={time} />}
    {message ? !interactive ? <>
      <p className="recent-focus__message-caption">{observation ? `${observation} · ` : system ? 'System record in ' : reply ? 'Reply in ' : <><ThemeConversationOutgoingIcon size={11} role="img" aria-hidden="false" aria-label="To" /> </>}{targetName}</p>
      <p className="recent-focus__message-excerpt">{hoverText ? <FocusExcerpt text={hoverText} /> : (message.content ? 'Open original' : resources.length ? resources.join(' · ') : system ? 'System message has no recorded text' : 'Input has no recorded text')}</p>
      <footer className="recent-focus__message-meta"><span title={describeConversationRecordSource(message).title}>{describeConversationRecordSource(message).caption}</span><time title="Record time, not a verified sender time">{message.recordedAt !== undefined && Number.isFinite(message.recordedAt) ? time.dateClock(message.recordedAt) : 'Record time unknown'}</time></footer>
      {hasContext && <FocusMessageContext lines={nearby} />}
      <span className="recent-focus__message-hint">Click or press Enter to keep reading</span>
    </> : <div className="recent-focus__record-detail" key={message.id}>
    {expanded && focusMessageVoice(message) === 'a2a' && speaker?.role === 'agent' && speaker.id !== message.agentSessionId && !speaker.nativeCollaboration &&
      <div className="recent-focus__transfer">
        <FocusSpeakerAvatar speaker={speaker} identity={described!} size={26} />
        <strong>{described!.name}</strong><FocusRelationKey kind="communication" />
        <strong>{targetName}</strong>
      </div>}
    <p className="recent-focus__message-caption" title={describeConversationRecordSource(message).title}>{reply || system ? 'In' : 'To'} {targetName} · {observation && `${COLLECTED_REPLY_TITLE} · ${observation} · `}{roleName}{message.recordedAt === undefined || !Number.isFinite(message.recordedAt) ? ' · Record time unknown' : ''}</p>
    {agent ? <details className="recent-focus__sender-details"><summary>Sender Context · {sender?.name ?? 'Unavailable'}</summary><dl className="recent-focus__sender">
      <dt>Sender</dt><dd>{sender?.name ?? 'Context unavailable'}<small title={authorId}>{authorId}</small></dd>
      <dt>Current project</dt><dd>{project ?? 'Not recorded'}</dd>
      <dt>Current branch</dt><dd>{branch ?? 'Not recorded'}</dd>
      <dt>Current topic</dt><dd>{topic && !topic.readError ? topic.title || 'Untitled topic' : 'Not recorded'}</dd>
    </dl>{sender ? <p className="recent-focus__sender-work">Current: {sender.stateLabel} · {sender.detail}</p> : null}
      <p className="recent-focus__sender-run">Sender Run not recorded · Execution relationship unknown</p></details> : null}
    {message.coverage ? <ConversationCoverage coverage={message.coverage} record={message} {...(onReveal ? { onLocate: onReveal } : {})} /> : null}
    <div className="recent-focus__message-body" data-input-preview-id={message.input?.id} data-input-source={message.input?.source.kind} data-record-preview-id={message.id} data-record-source={message.source.kind} data-conversation-role={message.role}><ConversationMessage sources={message.sources} active={active} {...(message.event ? { conversationEvent: message.event } : {})} messageId={message.input?.id ?? message.id}
      {...conversationMessageEvidence(message)} speaker={speaker!} recordedIdentity a2aNotificationId={conversationA2ANotificationId(message)} notificationRecords={message.records}
      describeSpeaker={describeSpeaker} {...(message.input ? { inputSource: message.input.source } : {})} conversationSessionId={message.agentSessionId}
      {...(conversationItemRef(message) ? { itemRef: conversationItemRef(message)! } : {})}
      {...(message.original.kind === 'native' && message.source.kind === 'native' ? {
        nativeResourceRecord: { source: { providerId: message.source.providerId, nativeSessionId: message.source.nativeSessionId },
          recordId: message.rawId, ...(message.original.item.turnId === undefined ? {} : { turnId: message.original.item.turnId }) },
        readHistoryResource,
        ...(system ? { recordTitle: `${message.source.providerId} · ${message.original.item.title ?? 'System record'}` } : {})
      } : {})}
      {...(message.original.kind === 'native' && message.original.item.messagePhase ? { messagePhase: message.original.item.messagePhase } : {})}
      {...(message.original.kind === 'captured' ? { status: message.original.item.status } : message.original.kind === 'native' && completedNativeReply(message.original.item) ? { status: 'complete' } : {})}
      {...(message.executionHostId ? { executionHostId: message.executionHostId } : {})}
      name={described!.name} content={message.contentParts}
      {...(message.original.kind === 'native' && message.original.item.questionAnswers ? { questionAnswers: message.original.item.questionAnswers } : {})}
      {...(message.original.kind === 'native' && message.original.item.questionDiagnostic ? { questionDiagnostic: message.original.item.questionDiagnostic } : {})}
      timeFormatter={time}
      {...(message.recordedAt === undefined || !Number.isFinite(message.recordedAt) ? {} : { createdAt: message.recordedAt })}
      workspaceRoot={recipient?.workspacePath ?? workspaceRoot ?? ''} {...(!originalSource ? { readPastedImage } : {})} />{!conversationA2ANotificationId(message) && message.records && message.records.length > 1 ? <details><summary>Contributing source records</summary>{message.records.map(record => <pre key={record.id} data-original-contribution={record.id}>{JSON.stringify(record.original.item, null, 2)}</pre>)}</details> : null}</div>
    {expanded && <RecordLinks reader={reader} selected={message} describe={reader.selectionOnly ? describeSpeaker : reader.describeSpeaker} time={time} />}
    <footer className="recent-focus__navigation">
    {follow && follow.trail.records.length > 1 && <button type="button" className="focus-follow"
      title={follow.trail.kind === 'turn' ? 'Step through loaded messages in this recorded turn' :
        'Messages in the same work segment. Timing alone does not establish a reply.'}
      onClick={event => follow.begin(follow.trail.records, message.id, event.currentTarget, follow.trail.kind)}>
      {follow.trail.kind === 'turn' ? 'Trace turn' : 'Trace segment'} · {follow.trail.records.length}
    </button>}
    {agent ? <button type="button" className="recent-focus__sender-link" disabled={!sender} onClick={() => navigate(sender)}>View sender</button> : null}
    <button type="button" disabled={!recipient && !onReveal} onClick={() => { void reveal() }}>Return to Context</button>
    {navigationFeedback ? <p className={navigationFeedback.kind === 'pending' ? 'recent-focus__input-coverage' : 'recent-focus__input-error'} role="status">{navigationFeedback.message}</p> : null}</footer></div> : null}
  </div></WindowOverlayPortal>
}

function FocusSourceStatus({ reader }: { reader: FocusMessageReader }) {
  if (reader.selectionOnly) return <p role="status" className="recent-focus__input-coverage">{reader.coverage}</p>
  const details = reader.contexts.find(context => context.id === reader.contextId)?.details
  const issue = reader.sourceError ? 'Source list incomplete' : reader.error ? 'Partial history' :
    reader.serviceNotice ? 'Updates interrupted' : null
  return <details className="recent-focus__source-details">
    <summary>Source details<span role="status" data-issue={!!issue || undefined}>
      {reader.loading ? 'Reading…' : issue ?? (reader.windowFrozen ? 'Earlier records' : 'Loaded window')}
    </span></summary>
    {(reader.onMoreSources || reader.sourceError) ? <div className="recent-focus__input-actions">{reader.onMoreSources ? <button type="button" onClick={reader.onMoreSources}>Show more record sources</button> : null}{reader.sourceError && reader.onRefreshSources ? <button type="button" onClick={reader.onRefreshSources}>Retry record sources</button> : null}</div> : null}
    <div className="recent-focus__source-info">
    {details && <p>{details}</p>}
    {reader.sourceCoverage && <p className="recent-focus__input-coverage">{reader.sourceCoverage}</p>}
    {reader.sourceError && <p className="recent-focus__input-error">{reader.sourceError} Existing records remain readable.</p>}
    <p className="recent-focus__input-coverage">{reader.coverage}</p>
    {reader.error && <p className="recent-focus__input-error">{reader.error} Existing records and live input are preserved.</p>}
    {reader.serviceNotice && <p className="recent-focus__input-coverage" data-input-observation-notice>{reader.serviceNotice}</p>}
    </div>
  </details>
}

type RecordLink = { item: ConversationRecord; text: string }

function recordLink(item: ConversationRecord) {
  if (!item.speaker || conversationA2ANotificationId(item)) return
  const text = focusRecordSummary(item)
  return text ? { item, text } : undefined
}

// Apply the limit to eligible excerpts, not raw rows. A tail of service events
// must not displace the last readable conversation. No additional pages or media.
function recordOverview(messages: readonly ConversationRecord[]) {
  const peers: RecordLink[] = [], recent: RecordLink[] = []
  const limit = 5
  for (let i = messages.length - 1; i >= 0 && peers.length < limit; --i) {
    const item = messages[i]!
    const group = focusMessageVoice(item) === 'a2a' ? peers : recent
    if (group.length >= limit) continue
    const link = recordLink(item)
    if (link) group.push(link)
  }
  return [
    { title: 'Other agents', links: peers },
    { title: 'Recent messages', links: recent.slice(0, limit - peers.length) }
  ]
}

// Never cross the pinned record's original source when showing nearby rows.
function RecordLinks({ reader, selected, describe, time, messages = reader.messages }: {
  reader: FocusMessageReader; selected?: ConversationRecord; describe: FocusDescribeSpeaker; time: FocusTimeFormatters
  messages?: readonly ConversationRecord[]
}) {
  const selectedId = reader.selectionOnly ? selected?.id : reader.selectedId
  const groups = useMemo(() => {
    if (!selected) return recordOverview(messages)
    const index = messages.findIndex(item => item.id === selected.id && sameFocusTrack(selected, item))
    if (index < 0 || selectedId !== selected.id) return []
    const links = messages.slice(Math.max(0, index - 2), index + 3).flatMap(item => {
      if (item === messages[index] || !sameFocusTrack(selected, item)) return []
      return recordLink(item) ?? []
    })
    return [{ title: 'Nearby records', links }]
  }, [messages, selectedId, selected])
  if (!groups.some(group => group.links.length)) return selected ? null : <strong>Select a record to read the original</strong>
  return <>{groups.map(({ title, links }) => links.length > 0 && <section key={title} className="recent-focus__record-links">
    <h3>{title}</h3>
    {links.map(({ item, text }) => {
      const speaker = item.speaker!, identity = describe(speaker)
      return <button type="button" key={item.id} data-link-id={item.id} onClick={event => {
        // The link unmounts on selection. Keep Escape returning to the original trigger.
        event.currentTarget.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true })
        reader.onMessage(item)
      }}>
        <FocusSpeakerAvatar speaker={speaker} identity={identity} size={22} />
        <strong>{focusRecordTitle(item, identity.name)}</strong>
        {item.recordedAt !== undefined && <time>{time.dateClock(item.recordedAt)}</time>}
        <span dir="auto"><FocusExcerpt text={text} /></span>
      </button>
    })}
  </section>)}</>
}

function FocusRecordBrowser({ reader, overview, selectedId, describeSpeaker, time }: {
  reader: FocusMessageReader; overview: boolean; selectedId: string | undefined
  describeSpeaker: FocusDescribeSpeaker; time: FocusTimeFormatters
}) {
  const notices = useContext(FocusRelations)?.notices
  const [query, setQuery] = useState('')
  const [peers, setPeers] = useState(false)
  const needle = query.trim().toLocaleLowerCase()
  const { messages } = reader
  const captions = useMemo(() => new WeakMap<ConversationRecord, string>(), [messages])
  const results = useMemo(() => !needle && !peers ? messages : messages.filter(item => {
    const speaker = item.speaker
    if (peers && focusMessageVoice(item) !== 'a2a') return false
    if (!needle) return true
    const notice = conversationA2ANotificationId(item)
    if (notice) return matchesNotice(item, notice, needle, notices)
    if (speaker && (speaker.id.toLocaleLowerCase().includes(needle) || describeSpeaker(speaker).name.toLocaleLowerCase().includes(needle))) return true
    // Search the reader's projected text only. Process details are separate
    // parts and may coexist with an ordinary public answer on the same row.
    if (item.original.kind === 'captured' && hasHiddenParts(item)) return false
    if (item.content.toLocaleLowerCase().includes(needle)) return true
    if (item.role === 'observation' && COLLECTED_REPLY_TITLE.includes(needle)) return true
    let caption = captions.get(item)
    if (caption === undefined) {
      caption = looksLikeMarkdown(item.content) ? focusExcerptLabel(focusReaderExcerpt(item) ?? '').toLocaleLowerCase() : ''
      captions.set(item, caption)
    }
    return caption.includes(needle)
  }), [messages, needle, peers, describeSpeaker, notices, captions])
  return <>
    <div className="recent-focus__input-reader" data-single-result={results.length === 1 || undefined}>
      {!reader.selectionOnly ? <select aria-label="Conversation records Context" value={reader.contextId ?? ''} onChange={event => reader.onContext(event.target.value)}><option value="" disabled>Choose a Context</option>{reader.contexts.map(context => <option key={context.id} value={context.id} title={context.details}>{context.name} · {context.workspaceName}</option>)}</select> : null}
      <div className="recent-focus__record-search">
        <input type="search" aria-label="Search loaded records" placeholder="Search text or sender" value={query}
          onChange={event => setQuery(event.currentTarget.value)} />
        <button type="button" aria-pressed={peers} onClick={() => setPeers(!peers)}>Other agents</button>
        <span role="status">{results.length} / {messages.length}</span>
        {reader.onLocate && (needle || peers) && results.length > 0 &&
          <ShowOnTimeline results={results} selectedId={selectedId} now={reader.onLocate.now} onLocate={reader.onLocate.begin} />}
      </div>
      {results.length > 0 && results !== messages && selectedId && !results.some(item => item.id === selectedId) &&
        <p role="status">Open record outside results</p>}
      {messages.length && !results.length ? <p role="status">No matches in loaded records.</p> : null}
      <FocusRecordList messages={results} selectedId={selectedId} describeSpeaker={describeSpeaker} onMessage={reader.onMessage} time={time} />
      {!reader.loading && !messages.length ? <p>No conversation records read in this view. Coverage may be incomplete.</p> : null}
      <div className="recent-focus__record-controls">
        <FocusSourceStatus reader={reader} />
        {!reader.selectionOnly ? <div className="recent-focus__input-actions"><button type="button" disabled={reader.loading || !reader.canContinue} onClick={reader.onContinue}>Read earlier records</button><button type="button" disabled={reader.loading} onClick={reader.onRefresh}>{reader.windowFrozen ? 'Read latest records' : 'Refresh source'}</button></div> : null}
      </div>
    </div>
    {overview && <div className="recent-focus__record-empty">
      {results.length ? <RecordLinks reader={reader} messages={results} describe={describeSpeaker} time={time} /> :
        messages.length ? <strong>No matching records</strong> : <>
          <ThemeObjectConversationIcon size={30} aria-hidden="true" />
          <strong>{reader.loading ? 'Reading messages…' : 'No records loaded'}</strong>
          <span>{reader.loading ? reader.coverage : 'Choose a Context or refresh its source.'}</span>
        </>}
    </div>}
  </>
}

const recordRowEstimate = 58

/** Keep one extra button while it owns keyboard focus, even when scrolled out. */
function FocusRecordList({ messages, selectedId, describeSpeaker, onMessage, time }: {
  messages: readonly ConversationRecord[]; selectedId: string | undefined; describeSpeaker: FocusDescribeSpeaker
  onMessage(message: ConversationRecord): void; time: FocusTimeFormatters
}) {
  const notices = useContext(FocusRelations)?.notices
  const viewport = useRef<HTMLDivElement>(null)
  const [focused, setFocused] = useState<{ id: string; index: number }>()
  const moving = useRef(false)
  const focusedIndex = useMemo(() => !focused ? -1 : messages[focused.index]?.id === focused.id
    ? focused.index : messages.findIndex(item => item.id === focused.id), [focused, messages])
  const getItemKey = useCallback((index: number) => messages[index]!.id, [messages])
  const list = useVirtualizer({
    count: messages.length, getScrollElement: () => viewport.current, getItemKey,
    estimateSize: () => recordRowEstimate, overscan: 3, anchorTo: 'end', useFlushSync: false,
    // A hidden or unmeasured popover must still reserve a bounded first screen.
    observeElementRect: (instance, emit) => observeElementRect(instance, rect => emit({ ...rect, height: rect.height || 120 })),
    measureElement: (element, entry, instance) => measureElement(element, entry, instance) || recordRowEstimate,
    rangeExtractor: range => {
      const indexes = defaultRangeExtractor(range)
      if (focusedIndex >= 0 && focusedIndex < indexes[0]!) indexes.unshift(focusedIndex)
      if (focusedIndex > indexes.at(-1)!) indexes.push(focusedIndex)
      return indexes
    }
  })
  useLayoutEffect(() => {
    if (!selectedId || !viewport.current?.clientHeight) return
    const index = messages.findIndex(item => item.id === selectedId)
    if (index !== -1) list.scrollToIndex(index, { align: 'auto' })
  }, [selectedId, list, messages])
  useLayoutEffect(() => {
    if (focused && focusedIndex < 0) setFocused(undefined)
    if (!moving.current) return
    moving.current = false
    viewport.current?.querySelector<HTMLButtonElement>(`[data-index="${focusedIndex}"] button`)?.focus()
  }, [focused, focusedIndex])
  const move = (event: ReactKeyboardEvent, index: number) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    let next: number
    switch (event.key) {
      case 'Tab': next = index + (event.shiftKey ? -1 : 1); break
      case 'ArrowDown': next = index + 1; break
      case 'ArrowUp': next = index - 1; break
      case 'Home': next = 0; break
      case 'End': next = messages.length - 1; break
      default: return
    }
    // The first and last buttons retain the browser's normal Tab exits.
    const target = messages[next]
    if (!target) return
    event.preventDefault()
    // Focusing the same button again won't reveal it after a manual scroll.
    if (next === index) list.scrollToIndex(index)
    else {
      moving.current = true
      setFocused({ id: target.id, index: next })
    }
  }
  return <div ref={viewport} className="recent-focus__input-list" role="list" aria-label="Available conversation records"
    style={{ overflowAnchor: 'none' }} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined) }}>
    <div style={{ position: 'relative', height: list.getTotalSize() }}>
      {list.getVirtualItems().map(({ index, start }) => {
        const item = messages[index]!
        const itemSpeaker = item.speaker!
        const itemIdentity = describeSpeaker(itemSpeaker)
        const ref = conversationItemRef(item), source = describeConversationRecordSource(item)
        const authorLabel = itemSpeaker.nativeCollaboration ? `Native collaboration from ${itemIdentity.name}` : item.role === 'interaction' ? 'Recorded interaction' : item.role === 'observation' ? COLLECTED_REPLY_TITLE : itemSpeaker.role === 'external' ? `External message from ${itemIdentity.name}` : itemSpeaker.role === 'system' ? `System message from ${itemSpeaker.id}` : itemSpeaker.role === 'human' ? 'Human message' : itemSpeaker.role === 'agent' ? `${item.kind === 'assistant-message' ? 'Agent reply' : 'Agent input'} from ${itemIdentity.name} · Sender ${itemSpeaker.id}` : 'Input, sender not recorded'
        const title = focusRecordTitle(item, itemIdentity.name, notices)
        const excerpt = focusReaderExcerpt(item, notices) || (item.content ? 'Open original' : item.kind === 'system-message' ? 'System message with resources' : 'Input with resources')
        return <div key={item.id} ref={list.measureElement} data-index={index} role="listitem"
          aria-posinset={index + 1} aria-setsize={messages.length} style={{ position: 'absolute', top: start, width: '100%' }}>
          <button type="button" onFocus={() => { if (focusedIndex !== index) setFocused({ id: item.id, index }) }} onKeyDown={event => move(event, index)} data-input-message-id={item.input?.id} data-input-source={item.input?.source.kind} data-conversation-record-id={item.id} data-conversation-role={item.role} data-record-kind={item.kind} data-record-source={item.source.kind} data-record-raw-id={item.rawId} data-conversation-item-ref={ref ? JSON.stringify(ref) : undefined} data-message-author={itemSpeaker.role} aria-label={`${authorLabel}${conversationA2ANotificationId(item) ? " · " + title : ""}: ${excerpt}`} aria-description={source.caption} aria-pressed={selectedId === item.id} onClick={() => onMessage(item)}>
            <FocusSpeakerAvatar speaker={itemSpeaker} identity={itemIdentity} size={22} />
            <strong>{title}</strong>
            <time>{item.recordedAt === undefined || !Number.isFinite(item.recordedAt) ? 'Time unknown' : time.dateClock(item.recordedAt)}</time>
            <span dir="auto" title={source.title}><FocusExcerpt text={excerpt} /></span>
          </button>
        </div>
      })}
    </div>
  </div>
}
