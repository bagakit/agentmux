import { createRoot } from 'react-dom/client'
import { useRef, useState } from 'react'
import { usePendingDeliveryLayout } from '../../../src/renderer/src/lib/pending-delivery-layout'
import { DensityDesktop } from './desktop'
import { ConversationReceiptGallery } from '../../../src/renderer/src/components/ConversationReceiptGallery'
import { DesktopClientUiProvider } from '../../../src/renderer/src/components/DesktopClientUiProvider'
import { useAppStore } from '../../../src/renderer/src/store'
import { api } from '../../../src/renderer/src/lib/api'
import { MobileConversationSurface } from '../../../../mobile/src/conversation/MobileConversationSurface'
import { createBrowserPlatform } from '../../../../mobile/src/platform/browser'
import { mountThemeRuntime, updateThemeSelection } from '@agentmux/client-ui/theme'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import type { ConversationObservation } from '@agentmux/core/conversation'
import '../../../src/renderer/src/styles/index.css'
import '../../../../mobile/src/conversation/conversation.css'
import '../../../../mobile/src/conversation/chrome.css'
import './preview.css'

mountThemeRuntime(window, { appAppearance: 'dark' })
const data = await (await fetch('./reading.json')).json()
const config = await api.config.get()
const profileName = '林夕'
function setProfileName(displayName: string) {
  useAppStore.setState({ config: { ...config, profile: { about: '', avatar: '', shareWithAgents: false, ...config.profile, displayName } } })
}
setProfileName(profileName)
const copies: string[] = [], controls: string[] = [], reads: string[] = []
const watchers = new Set<(observation: ConversationObservation) => void>()
let updated = false
const loadingFixture = new URLSearchParams(location.search).has('loading')
let finishRead = () => {}
const rulerReturn = new URLSearchParams(location.search).has('ruler-return')
const roundtrip = new URLSearchParams(location.search).has('roundtrip')
let releaseEarlier = () => {}
const earlierGate = roundtrip ? new Promise<void>(resolve => { releaseEarlier = resolve }) : undefined
const holdRead = loadingFixture ? new Promise<void>(resolve => { finishRead = resolve }) : undefined
const retryFixture = new URLSearchParams(location.search).has('retry')
const receiptGallery = new URLSearchParams(location.search).has('receipt-gallery')
let retryAllowed = false, finishRetry = () => {}
const holdRetry = retryFixture ? new Promise<void>(resolve => { finishRetry = resolve }) : undefined
const reader = {
  readAgentConversation: async (input: { cursor?: string }) => {
    if (roundtrip && input.cursor) {
      if (data.continuations[input.cursor]) { reads.push('continuation'); return data.continuations[input.cursor] }
      if (input.cursor !== data.earlierCursor) throw Error('Unexpected direction cursor')
      reads.push('earlier')
      await earlierGate
      return data.older
    }
    reads.push('readAgentConversation')
    if (holdRead) await holdRead
    if (retryFixture && !retryAllowed) throw Error('The original conversation source could not be read.')
    if (holdRetry) await holdRetry
    return updated ? data.changes : data.frame
  },
  readConversationChanges: async (input: { view?: string }) => {
    reads.push('readConversationChanges')
    if (roundtrip && input.view) return data.changesByView[input.view]
    return updated ? data.changes : data.frame
  },
  observeConversation: async (_input: unknown, listener: (observation: ConversationObservation) => void) => {
    const closed = new AbortController(); watchers.add(listener)
    return { sourceHostId: data.frame.sourceHostId, scope: data.frame.scope, closed: closed.signal,
      dispose() { watchers.delete(listener); closed.abort() } }
  }, releaseConversationView: async () => {}
}
const searchCalls: unknown[] = []
if (data.search) {
  api.search.query = async (input, options) => {
    searchCalls.push(input)
    if (options?.signal?.aborted) throw options.signal.reason
    const page = [data.search, data.dense].find(candidate => candidate.query === input.query)
    if (!page || input.hostId !== page.scope.hostId || input.agentSessionId !== page.scope.agentSessionId) throw Error('Unexpected history search route or literal')
    return page
  }
  const readWindow = reader.readAgentConversation
  reader.readAgentConversation = async (input: { cursor?: string; record?: { source: { recordId: string } } }) => {
    const page = input.cursor && data.continuations[input.cursor] ? data.continuations[input.cursor] : input.record ? data.targetFrames[input.record.source.recordId] : await readWindow(input)
    reads.push('read ' + (input.record?.source.recordId ?? 'current') + ' ' + (input.cursor ? 'cursor' : 'initial') + ' ' + page.window.id)
    return page
  }
  reader.readConversationChanges = async input => {
    const page = data.changesByView[input.view ?? ''] ?? data.changes
    reads.push('changes ' + (input.view && data.changesByView[input.view] ? 'matched' : 'opening') + ' ' + page.window.id)
    return page
  }
}
Object.assign(api.conversation, reader)
api.ui.writeClipboardText = async text => { copies.push(text) }
const prohibit = async () => { controls.push('input'); throw Error('Read-only private qualification cannot control a Run') }
const client = { ...reader, agentSession: () => data.session, agentSessions: () => [data.session], runtimeOwnerIdentity: () => null,
  statusAgent: async () => { throw Error('The sample has no active Run') }, onEvent: () => () => {},
  submitAgentPrompt: prohibit, submitAgentMessage: prohibit, respondAgentInteraction: prohibit, catalog: () => [] } as unknown as AgentMuxHostedClient
const mobilePlatform = { ...createBrowserPlatform(), copyText: async (text: string) => { copies.push(text); return true } }
function Scene() {
  const body = useRef<HTMLDivElement>(null)
  const layout = usePendingDeliveryLayout({ boundaryRef: body, bodyRef: body })
  const [mode, setMode] = useState('desktop'), [revision, setRevision] = useState(0)
  const [visible, setVisible] = useState(true)
  const [draft, setDraft] = useState(data.expected.draft)
  Object.assign(window, { readingDensityPreview: { copies, controls, reads, searchCalls, data, mode: async (next: string) => {
      if (next === 'mobile') await import('../../../../mobile/src/mobile.css')
      setMode(next)
    }, visible: setVisible, finishRead, releaseEarlier, armRetry: () => { retryAllowed = true }, finishRetry, profileName, setProfileName,
    appearance: (appAppearance: 'dark' | 'light') => updateThemeSelection({ appAppearance }),
    reserve(overlap: number) {
      const rect = body.current!.getBoundingClientRect()
      layout.reserveReadingSpace?.(overlap ? new DOMRect(rect.left, rect.bottom - overlap, rect.width, overlap) : null)
    },
    unrelated: () => setRevision(value => value + 1),
    append: () => { updated = true; for (const listener of watchers) listener({ ...data.frame.scope, hostId: 'local', agentSessionId: data.expected.sessionId,
      sourceHostId: data.frame.sourceHostId, source: data.frame.scope.sources.find((source: { kind: string }) => source.kind === 'native'), kind: 'invalidated' }) }
  } })
  return <main className="reading-density-preview" data-scene={mode} data-revision={revision}>
    <header><strong>Conversation</strong><span>原记录与来源贡献</span></header>
    <div ref={body} data-observation-surface={rulerReturn ? 'workflow' : undefined}
      className={`reading-density-preview__reading${mode === 'mobile' ? ' mobile-app' : rulerReturn ? ' agent-body' : ''}`}>
      {receiptGallery ? <DesktopClientUiProvider><ConversationReceiptGallery /></DesktopClientUiProvider>
        : mode === 'mobile' ? <MobileConversationSurface client={client} agentSessionId={data.expected.sessionId} displayName="Conversation review"
        connection={{ state: 'connected', message: 'Private original reading sample' }} platform={mobilePlatform} />
        : <DensityDesktop data={data} {...(loadingFixture ? { visible } : {})} />}
    </div>
    {mode === 'desktop' ? <footer><textarea aria-label="Reply draft" value={draft} onChange={event => setDraft(event.target.value)} /></footer> : null}
  </main>
}
createRoot(document.getElementById('root')!).render(<Scene />)
