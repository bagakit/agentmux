import { createContext, memo, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { ConversationItemRef } from '@agentmux/core/conversation'
import { conversationRecordId } from '@agentmux/core/conversation'
import { conversationMessageEvidence, type ConversationRecord } from '@agentmux/client-ui/conversation-records'
import { ConversationMenuCommand, ConversationMenuContribution, ConversationMessage, type ConversationMessageProps } from '@agentmux/client-ui/components/ConversationMessage'
import { CapturedConversationMessage } from '@agentmux/client-ui/components/CapturedConversationMessage'
import { SemanticIcon } from './semantic-icons'
import { conversationMessageSourceKey } from '@agentmux/client-ui/conversation-message-location'
import type { ConversationRevealRequest, MailboxMessageNavigationResult, RevealConversationItem } from '../lib/mailbox-message-navigation'

type Reference = { ref: ConversationItemRef; routeHostId?: string; record: ConversationRecord; name?: string; providerId?: ConversationMessageProps['providerId'] }
type Keep = (reference: Reference, trigger: HTMLButtonElement) => void
const KeepReference = createContext<Keep | null>(null)
const CurrentReference = createContext<string | null>(null)

/** The same Activity handles in-place reveals for a live or a retired Session, including a target outside its loaded window. */
export function useReferenceReveal(viewport: HTMLElement | null, active: boolean, source: string, external: ConversationRevealRequest | null | undefined) {
  const [request, setRequest] = useState<ConversationRevealRequest | null>(null)
  const generation = useRef(0)
  const pending = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => pending.current?.abort(), [viewport, active, source, external])
  const reveal: RevealConversationItem = reference => new Promise(resolve => {
    pending.current?.abort()
    const sourceKey = conversationMessageSourceKey(reference.agentSessionId, reference.source)
    if (!active || !viewport || !sourceKey) { resolve({ kind: 'unavailable', message: '当前工作面无法定位这条原消息。' }); return }
    const controller = new AbortController()
    const signal = controller.signal
    const id = --generation.current
    function finish(result: MailboxMessageNavigationResult) {
      if (pending.current !== controller) return
      pending.current = null
      controller.abort()
      setRequest(previous => previous?.generation === id ? null : previous)
      resolve(result)
    }
    function changedIntent(event: Event) {
      if (event.type === 'focusin' && event.target instanceof HTMLElement &&
        event.target.dataset.messageSourceKey === sourceKey && viewport?.contains(event.target)) return
      controller.abort()
    }
    pending.current = controller
    signal.addEventListener('abort', () => finish({ kind: 'cancelled' }), { once: true })
    for (const name of ['pointerdown', 'keydown', 'wheel', 'touchmove', 'focusin']) {
      viewport.ownerDocument.addEventListener(name, changedIntent, { capture: true, signal })
    }
    setRequest({ generation: id, record: reference, signal, sourceKey, isCurrent: () => !signal.aborted,
      present: () => false, complete: (located, error) => finish(located ? { kind: 'located' } :
        { kind: 'unavailable', message: error ?? '未能定位到这条原消息，对照仍可阅读。' }) })
  })
  return { request, reveal }
}

function ReferenceCommand({ reference, choose }: { reference: ConversationItemRef; choose(trigger: HTMLButtonElement): void }) {
  const current = useContext(CurrentReference)
  const label = current === null ? '留在旁边对照' : current === conversationRecordId(reference) ? '查看对照消息' : '换为这条对照消息'
  return <ConversationMenuCommand label={label} icon="layout.columns-2" onSelect={choose} />
}

export function ConversationReferenceAction({ reference, record, routeHostId, describeSpeaker }: {
  reference: ConversationItemRef; record: ConversationRecord; routeHostId: string | undefined
  describeSpeaker: ConversationMessageProps['describeSpeaker']
}) {
  const keep = useContext(KeepReference)
  return keep ? <ConversationMenuContribution section="knowledge">{() =>
    <ReferenceCommand reference={reference} choose={trigger => {
      const author = record.speaker && describeSpeaker?.(record.speaker)
      keep({ ref: reference, record, ...(routeHostId ? { routeHostId } : {}), ...(author?.name ? { name: author.name } : {}),
        providerId: author?.providerId ?? (reference.source.kind === 'native' ? reference.source.providerId : undefined) }, trigger)
    }} />}</ConversationMenuContribution> : null
}

const ReferenceBody = memo(function ReferenceBody({ selected, active, readHistoryResource, readPastedImage, workspaceRoot, homeDir }: {
  selected: Reference; active: boolean; readHistoryResource: ConversationMessageProps['readHistoryResource']
  readPastedImage: ConversationMessageProps['readPastedImage']; workspaceRoot: string; homeDir: string
}) {
  const { record, ref, name, providerId } = selected
  const common = { active, compact: true, expandedContent: true, detailsOnlyMetadata: true, showInputSource: false,
    itemRef: ref, conversationSessionId: ref.agentSessionId, workspaceRoot, homeDir,
    ...(name ? { name } : {}), ...(providerId ? { providerId } : {}), ...(record.speaker ? { speaker: record.speaker } : {}),
    ...(readHistoryResource ? { readHistoryResource } : {}), ...(readPastedImage ? { readPastedImage } : {}) }
  if (record.original.kind === 'captured') return <CapturedConversationMessage {...common} item={record.original.item} record={record} />
  const native = record.original.kind === 'native' ? record.original.item : undefined
  return <ConversationMessage {...common} {...conversationMessageEvidence(record)} messageId={record.id} content={record.contentParts}
    {...(record.input ? { inputSource: record.input.source, publicContent: record.input.publicContent, inputContext: record.input.inputContext,
      inputContextSource: record.input.inputContextSource } : {})}
    {...(record.recordedAt === undefined ? {} : { createdAt: record.recordedAt })}
    {...(native?.questionAnswers ? { questionAnswers: native.questionAnswers } : {})}
    {...(ref.source.kind === 'native' ? { nativeResourceRecord: { source: ref.source, recordId: ref.source.recordId,
      ...(native?.turnId === undefined ? {} : { turnId: native.turnId }) } } : {})} />
})

export function ConversationSideReference({ children, source, active, onReveal, preserveReading, readHistoryResource, readPastedImage, workspaceRoot, homeDir }: {
  children: ReactNode; source: string; active: boolean; onReveal: RevealConversationItem; preserveReading(): () => void
  readHistoryResource: ConversationMessageProps['readHistoryResource']; readPastedImage: ConversationMessageProps['readPastedImage']
  workspaceRoot: string; homeDir: string
}) {
  const [reference, setReference] = useState<Reference | null>(null)
  const [collapsed, setCollapsed] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [scope, setScope] = useState(source)
  if (scope !== source) {
    setScope(source)
    setReference(null)
  }
  const originalTrigger = useRef<WeakRef<HTMLButtonElement> | null>(null)
  const restore = useRef<(() => void) | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const intent = useRef(0)
  // A stable command context keeps reference-only navigation out of the main list.
  const reading = useRef(preserveReading)
  reading.current = preserveReading
  const keep = useCallback<Keep>((target, trigger) => {
    restore.current = reading.current()
    originalTrigger.current = new WeakRef(trigger)
    ++intent.current
    setNotice(null)
    setCollapsed(false)
    setReference(target)
  }, [])
  useLayoutEffect(() => {
    restore.current?.()
    restore.current = null
  }, [reference, collapsed])
  useLayoutEffect(() => () => { ++intent.current }, [active, source])
  function close() {
    restore.current = preserveReading()
    ++intent.current
    const trigger = originalTrigger.current?.deref()
    const destination = trigger?.isConnected ? trigger : root.current?.querySelector<HTMLElement>('.activity-feed')
    destination?.focus({ preventScroll: true })
    originalTrigger.current = null
    setReference(null)
  }
  function toggle() {
    restore.current = preserveReading()
    ++intent.current
    setNotice(null)
    setCollapsed(value => !value)
  }
  async function reveal() {
    if (!reference) return
    const generation = ++intent.current
    setNotice(null)
    try {
      const result = await onReveal(reference.ref, reference.routeHostId)
      if (generation === intent.current && result.kind === 'unavailable') setNotice(result.message)
    } catch (error) { if (generation === intent.current) setNotice(String(error)) }
  }
  return <div className="activity-feed-frame conversation-reference-frame" ref={root}>
    <div className="conversation-reference-layout" data-reference-state={reference ? collapsed ? 'collapsed' : 'open' : undefined}>
      <KeepReference.Provider value={keep}><CurrentReference.Provider value={reference ? conversationRecordId(reference.ref) : null}>{children}</CurrentReference.Provider></KeepReference.Provider>
      {reference ? <aside className="conversation-reference" aria-label="对照消息" onKeyDown={event => {
        if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) {
          event.stopPropagation(); event.preventDefault(); close()
        }
      }}>
        <header className="conversation-reference__head"><span className="conversation-reference__title"><SemanticIcon name="layout.columns-2" size={15} />对照消息</span>
          <button type="button" onClick={toggle} aria-expanded={!collapsed} title={collapsed ? '展开对照' : '收起对照'} aria-label={collapsed ? '展开对照' : '收起对照'}>
            <SemanticIcon name={collapsed ? 'navigation.up' : 'navigation.down'} size={14} /></button>
          <button type="button" onClick={close} aria-label="关闭对照" title="关闭对照"><SemanticIcon name="action.close" size={14} /></button>
        </header>
        {!collapsed ? <><div className="conversation-reference__body" key={conversationRecordId(reference.ref)}>
          <ReferenceBody selected={reference} active={active} readHistoryResource={readHistoryResource} readPastedImage={readPastedImage} workspaceRoot={workspaceRoot} homeDir={homeDir} />
        </div><footer className="conversation-reference__foot"><button type="button" onClick={() => void reveal()}><SemanticIcon name="action.locate" size={14} />回原文</button>
          {notice ? <span role="status">{notice}</span> : null}</footer></> : null}
      </aside> : null}
    </div>
  </div>
}
