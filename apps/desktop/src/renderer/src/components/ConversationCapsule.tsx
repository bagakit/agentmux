import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { deriveObjectId } from '@agentmux/core/object-id'
import type { CapsuleEmbedInput } from '@agentmux/client-ui/platform'
import type { CapsuleInspection } from '@agentmux/core/capsule'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { Button } from '@agentmux/client-ui/components/Button'
import type { BrowserSnapshot } from '../../../shared/contracts'
import { api } from '../lib/api'
import { acquiredBrowser } from '../lib/browser-state'
import { useWorkbenchBrowserPresentation, type WorkbenchPresentation } from '../lib/workbench-presentation'
import { useWorkbenchWindowDocument } from '../lib/workbench-document'
import { BrowserPresentationStage, useBrowserPresentationCapture, type BrowserStagePresentation } from './BrowserPresentationStage'
import { BrowserAppLink } from './BrowserAppLink'
import { CapsuleInteractionChrome, type CapsuleAttention } from './CapsuleInteractionChrome'

const PageIcon = semanticIconComponent('object.browser')
const ShowIcon = semanticIconComponent('navigation.down')
const HideIcon = semanticIconComponent('navigation.up')
const ExpandIcon = semanticIconComponent('layout.expand')
const CompactIcon = semanticIconComponent('layout.collapse')
const OpenIcon = semanticIconComponent('action.open-external')
const AnswerIcon = semanticIconComponent('object.collaboration')

/** A card owns its presentation only. Content, native document and human input keep their original owners. */
export function ConversationCapsule(input: CapsuleEmbedInput) {
  const owner = useWorkbenchBrowserPresentation()
  const windowDocument = useWorkbenchWindowDocument()
  const anchor = owner.projection?.presentationId ?? owner.reference?.regionId ?? windowDocument?.windowId
  const browserId = useMemo(() => input.presentationKey && anchor ? deriveObjectId('conversation-capsule', JSON.stringify([
    input.presentationKey, owner.surface, anchor
  ])) : null, [input.presentationKey, owner.surface, anchor])
  return browserId ? <CapsulePage key={browserId} {...input} browserId={browserId} owner={owner} />
    : <CapsuleReference {...input} />
}

function CapsuleReference({ uri, title }: CapsuleEmbedInput) {
  const [notice, setNotice] = useState('Page presentation location is unconfirmed. The original page reference is retained.')
  const { reference: occurrence } = useWorkbenchBrowserPresentation()
  return <div className="conversation-capsule__reference"><strong>{title || 'Saved page'}</strong><code>{uri}</code><span role="status">{notice}</span>
    <Button type="button" onClick={() => { void (occurrence ? api.ui.openObjectLink(uri, { occurrence }) : api.ui.openObjectLink(uri)).catch(error => setNotice(presentError(error))) }}>Open in Browser</Button></div>
}

function CapsulePage({ uri, capsuleId, title, visible, browserId, owner }: CapsuleEmbedInput & { browserId: string; owner: WorkbenchPresentation }) {
  const occurrenceId = useId()
  const [collapsed, setCollapsed] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [retry, setRetry] = useState(0)
  const [page, setPage] = useState<CapsuleInspection | null>(null)
  const [browser, setBrowser] = useState<BrowserSnapshot | null>(null)
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(false)
  const [toolbar, setToolbar] = useState<HTMLSpanElement | null>(null)
  const [previewNoticeHost, setPreviewNoticeHost] = useState<HTMLDivElement | null>(null)
  const [waiting, setWaiting] = useState(0)
  const [answerRequest, setAnswerRequest] = useState(0)
  const attention = useCallback((state: CapsuleAttention, pending: number | undefined) => setWaiting(state === 'pending' ? pending ?? 0 : 0), [])
  const current = useRef<BrowserSnapshot | null | undefined>(undefined)
  const alive = useRef(true)
  const active = visible && !collapsed
  const currentActivity = useRef(active)
  currentActivity.current = active
  const release = useCallback(() => {
    // Reparenting one live occurrence is not the end of its native document.
    if (alive.current && currentActivity.current) return
    const held = current.current
    if (!held) return
    void api.browser.release(held.id, held.navigationId).then(receipt => {
      if (receipt.browserId !== held.id || receipt.navigationId !== held.navigationId) throw new Error('The original page release returned a different document. The page is retained.')
      if (alive.current && receipt.status === 'unknown') setNotice('Page resource release is unconfirmed. Its original Browser and saved page are retained; return here to reconnect.')
    }).catch(error => { if (alive.current) setNotice(`Page resources are retained. ${presentError(error)}`) })
  }, [])
  useEffect(() => { alive.current = true; return () => { alive.current = false; release() } }, [release])
  useEffect(() => api.browser.onEvent(event => {
    if (event.type === 'updated' && event.browser.id === browserId && event.browser.capsuleId === capsuleId) {
      current.current = event.browser; setBrowser(event.browser)
    } else if (event.type === 'unavailable' && event.id === browserId) setNotice(event.error)
    else if (event.type === 'closed' && event.id === browserId) {
      current.current = null; setBrowser(null); setNotice('This page presentation was closed. The saved Capsule and original reference remain; retry here to display it.')
    }
  }), [browserId, capsuleId])
  useEffect(() => {
    if (!active) return
    let cancelled = false
    let restoredDocument = false
    // Only an event during this acquisition supersedes its reply. A fresh retry
    // after closure has no native page yet.
    const before = current.current ?? undefined
    current.current = before
    const accept = (reply: BrowserSnapshot) => {
      if (reply.id !== browserId || reply.capsuleId !== capsuleId) throw new Error('The original Browser returned another page. Its original document is kept.')
      if (current.current === null) return
      if (cancelled && alive.current && currentActivity.current) return
      current.current = acquiredBrowser(reply, current.current === before ? undefined : current.current)
      if (cancelled) release()
      else setBrowser(current.current)
    }
    setLoading(true); setNotice('')
    void (async () => {
      // The native owner's exact existing/released document wins over service observation.
      // A first embed has no cold Region, so an absent owner proceeds through inspect/create below.
      let retained: BrowserSnapshot | null = null
      try { retained = await api.browser.restore(browserId, { workspaceId: null, profileId: null, mode: 'normal', viewport: 'responsive' }) } catch { /* Acquisition below still addresses this same native identity. */ }
      if (retained) {
        accept(retained)
        restoredDocument = true
      }
      if (cancelled) return
      const original = await api.capsules.call('capsule.inspect', { capsuleId })
      if (cancelled) return
      if (original.record.capsuleId !== capsuleId) throw new Error('The original Capsule owner returned a different page. The reference is kept.')
      setPage(original)
      if (original.endpoint.status !== 'available') { setNotice(original.endpoint.issue.message); return }
      if (retained || current.current !== before) return
      // Reuse the retained native identity after hidden/released/unknown outcomes. Never Close or mint a replacement.
      const result = await api.browser.create(browserId, original.endpoint.url, null, undefined, 'normal', 'responsive', capsuleId)
      accept(result)
    })().catch(error => { if (!cancelled) setNotice(`${restoredDocument ? 'Page information refresh failed. The original page remains available.' : 'Page preview is unavailable.'} ${presentError(error)}`) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [active, capsuleId, browserId, retry, release])
  // The containing workface supplies its exact occurrence. Gallery cards belong to the original Renderer document,
  // not to a guessed focused Region or the Agent's execution cwd. This card owns its page, so its page area is the
  // page's layout: the page fills it 1:1 and relays out on Expand, Compact and window changes.
  const presentation = useMemo<BrowserStagePresentation>(() => ({
    occurrence: { presentationId: `capsule:${occurrenceId}`, location: owner.reference ?? { kind: 'inline' }, layoutHost: true },
    stageHostId: `capsule:${occurrenceId}`, visible: active, active: false, yieldToFocusRing: true, clipToScrollport: true,
    target: { hostId: `capsule:${occurrenceId}`, active: false, visible: active, ...(owner.reference ? { reference: owner.reference } : {}) }
  }), [occurrenceId, owner.reference, active])
  const open = () => { void (owner.reference ? api.ui.openObjectLink(uri, { occurrence: owner.reference }) : api.ui.openObjectLink(uri)).catch(error => setNotice(presentError(error))) }
  return <section className={`conversation-capsule${expanded ? ' conversation-capsule--expanded' : ''}`} aria-label={title || 'Capsule page'} data-capsule-id={capsuleId} data-conversation-keyframe={browser?.navigationId}>
    <header className="conversation-capsule__header"><span className="conversation-capsule__identity"><PageIcon size={15} aria-hidden="true" /><strong>{title || page?.record.title || 'Saved page'}</strong></span>
      <div className="conversation-capsule__actions">
        <div className="browser-toolbar__preview-status" ref={setPreviewNoticeHost} />
        {/* Also shown while the page is hidden: the header is then the only place that says a person is awaited. */}
        {waiting > 0 ? <button type="button" className="conversation-capsule__waiting" aria-label="Needs your answer" title="Needs your answer"
          onClick={() => { setCollapsed(false); setAnswerRequest(value => value + 1) }}><AnswerIcon size={13} aria-hidden="true" /><span>{waiting}</span></button> : null}
        <CardTool label={collapsed ? 'Show page' : 'Hide page'} onClick={() => setCollapsed(value => !value)} expanded={!collapsed}>{collapsed ? <ShowIcon size={14} aria-hidden="true" /> : <HideIcon size={14} aria-hidden="true" />}</CardTool>
        {!collapsed ? <CardTool label={expanded ? 'Compact page' : 'Expand page'} onClick={() => setExpanded(value => !value)} pressed={expanded}>{expanded ? <CompactIcon size={14} aria-hidden="true" /> : <ExpandIcon size={14} aria-hidden="true" />}</CardTool> : null}
        <CardTool label="Open in Browser" onClick={open}><OpenIcon size={14} aria-hidden="true" /></CardTool>
      </div>
    </header>
    {!collapsed ? <>
      {notice ? <div className="conversation-capsule__notice" role="status"><span>{notice}</span><Button type="button" onClick={() => setRetry(value => value + 1)}>Retry original page</Button></div> : null}
      {active && browser?.capsuleId === capsuleId && !browser.certificateRequest ?
        <BrowserAppLink browserId={browserId} prompt={browser.appLinkPrompt} notice={browser.appLinkNotice} /> : null}
      {active && browser ? <CapsuleNativePage browser={browser} presentation={presentation} release={release} noticeHost={previewNoticeHost} />
        : <div className="conversation-capsule__placeholder" role={loading ? 'status' : undefined} data-loading={loading ? '' : undefined}>{loading ? 'Connecting saved page…' : !visible ? 'Page preview paused while outside the reading window' : 'The original page reference is kept below.'}</div>}
    </> : null}
    {browser?.capsuleId === capsuleId ? <div hidden={!active} inert={!active}><span className="conversation-capsule__questions" ref={setToolbar} /><CapsuleInteractionChrome embedded browserId={browser.id} capsuleId={browser.capsuleId} active={browser.capsuleActive === true} visible={active} toolbarHost={toolbar}
      onAttention={attention} openRequest={answerRequest} /></div> : null}
    <details className="conversation-capsule__source"><summary>Page reference</summary><code>{uri}</code>{page ? <span className="conversation-capsule__mode">{page.record.mode === 'injected' ? 'Injected' : 'Isolated'} page</span> : null}{browser ? <code>Browser {browser.id}</code> : null}
      {page ? <><code>{page.record.contentRoot}</code>{page.endpoint.status === 'available' ? <code>{page.endpoint.url}</code> : <p>{page.endpoint.issue.message}</p>}</> : null}</details>
  </section>
}

/** A quiet icon tool; its name stays readable to assistive tech and on hover. */
function CardTool({ label, onClick, expanded, pressed, children }: { label: string; onClick(): void; expanded?: boolean; pressed?: boolean; children: ReactNode }) {
  return <button type="button" className="icon-button conversation-capsule__tool" aria-label={label} title={label} onClick={onClick}
    {...(expanded === undefined ? {} : { 'aria-expanded': expanded })} {...(pressed === undefined ? {} : { 'aria-pressed': pressed })}>{children}</button>
}

function CapsuleNativePage({ browser, presentation, release, noticeHost }: { browser: BrowserSnapshot; presentation: BrowserStagePresentation; release(): void; noticeHost: HTMLElement | null }) {
  const media = useBrowserPresentationCapture(browser.id, browser.presentationOwnerId)
  const [selected, setSelected] = useState(false)
  return <BrowserPresentationStage browserId={browser.id} navigationId={browser.navigationId} presentation={presentation}
    inputSelected={selected} blocked={false} media={media} noticeHost={noticeHost} onInputSelected={() => setSelected(true)} onPresentationRemoved={release} />
}
