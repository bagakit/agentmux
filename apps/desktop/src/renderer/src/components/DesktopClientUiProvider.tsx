import { ClientUiProvider, type ClientUiPlatform, type MarkdownPngRequest } from '@agentmux/client-ui/platform'
import type { ConversationSenderDetails } from '@agentmux/client-ui/conversation-speaker'
import { resolveConversationDetailLevel } from '@agentmux/client-ui/conversation-detail-level'
import { resolveConversationShowSendReceipts, resolveConversationConfirmedSendReceipt } from '@agentmux/client-ui/conversation-send-receipts'
import { lazy, Suspense, useContext, useMemo, useState, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { useWorkbenchDocument } from '../lib/workbench-document'
import { observeWorkbenchHostPlacement } from '../lib/workbench-host-placement'
import { desktopElementVisible, desktopPresentationCommitted, desktopSpacePrimaryRegionMatches } from '../lib/desktop-presentation'
import { useAppStore, compareAndSwapCapsuleQuestionEditor, flushCapsuleQuestionEditors } from '../store'
import { subscribeComposerCaret, useWorkfaceField } from '../lib/use-observed-app-store'
import { CapsuleQuestionEditorsContext, type CapsuleQuestionEditorPort } from '../lib/capsule-question-editors'
import { usePathDisplay } from '../hooks/usePathDisplay'
import { ConversationMessageAvatar } from './ConversationMessageAvatar'
import { ProjectIcon } from './ProjectIcon'
import { SemanticIcon } from './semantic-icons'
import { resolveOverlayContainer } from './WindowOverlayHost'
import { InlineObjectLink } from './InlineObjectLink'
import { openDesktopNoteLink } from '../lib/note-file-link'
import { NoteImageResource } from './NoteImageResource'
import { BrowserSelectionImage } from './BrowserSelectionImage'
import { ConversationCapsule } from './ConversationCapsule'
import { api } from '../lib/api'
import { createDesktopMoteInputReader, desktopMoteMemberName } from '../lib/mote-input-reader'
import { isMacPlatform } from '../lib/host-platform'
import { terminalLinkModifierOpensSystemBrowser } from '../lib/terminal-link-gesture'
import type { ConnectionApplication } from '@agentmux/core/connections'
import { resolveConversationImageTemplate } from '../../../shared/conversation-image-template'
import type { ImageStyle } from '../lib/markdown-png-style'
import { SettingsNavigation } from './SettingsNavigation'

const MarkdownPngPreview = lazy(() => import('./MarkdownPngPreview').then(module => ({ default: module.MarkdownPngPreview })))
const DiagramFilePreview = lazy(() => import('./file-preview/DiagramFilePreview').then(module => ({ default: module.DiagramFilePreview })))
const DotFilePreview = lazy(() => import('@agentmux/editor-extensions/ui/DotFilePreview').then(module => ({ default: module.DotFilePreview })))
const DrawioFilePreview = lazy(() => import('./file-preview/DiagramFilePreview').then(module => ({ default: module.DrawioFilePreview })))

/** Focus intents are Desktop workface facts; a shared editor only registers its own DOM target. */
export function bindDesktopComposerFocus(target: HTMLElement, focus: () => boolean): () => void {
  // WorkbenchRegionOwners keys the retained subtree by Region. Tab and window
  // moves preserve that key. Recheck the committed DOM before every focus attempt.
  const currentRegion = () => target.closest<HTMLElement>('[data-workbench-region-id]')?.dataset.workbenchRegionId
  let regionId = currentRegion()
  let observer: MutationObserver | undefined
  let queued = false
  let disposed = false
  const stopObserving = (): void => { observer?.disconnect(); observer = undefined }
  const update = (): void => {
    stopObserving()
    if (disposed) return
    // Portal content may bind before its first placement commits.
    if (!regionId) {
      regionId = currentRegion()
      if (!regionId) return
      unsubscribe()
      unsubscribe = subscribeComposerCaret(regionId, schedule)
    }
    const intent = useAppStore.getState().regionCaretFocus
    if (!intent || intent.target === 'terminal' || intent.regionId !== regionId) return
    const attempt = (): void => {
      const state = useAppStore.getState()
      if (disposed || state.regionCaretFocus?.nonce !== intent.nonce) { stopObserving(); return }
      if (!target.isConnected || currentRegion() !== intent.regionId) return
      if (target.closest('[data-input-surface="terminal"]')) return
      if (state.workbenchNavigationInputPolicy === 'target' &&
        (target.closest('[data-pmo-teams-topic-floating]') ||
         !desktopSpacePrimaryRegionMatches(target.closest('[data-workbench-region-id]'), state.workbenchSpaceSelection, state.tabs))) return
      if (desktopElementVisible(target) && focus()) {
        useAppStore.getState().clearRegionCaretFocus(intent.nonce)
        desktopPresentationCommitted()
      }
      if (useAppStore.getState().regionCaretFocus?.nonce !== intent.nonce) stopObserving()
    }
    attempt()
    if (useAppStore.getState().regionCaretFocus?.nonce !== intent.nonce) return
    // The editor can become usable through its own attributes or a move of its
    // committed placement. Output mutations in another View do not qualify it.
    const placement = ['inert', 'hidden', 'aria-hidden', 'data-input-surface',
      'data-workbench-primary-reference', 'data-workbench-region-reference']
    const watchPlacement = () => {
      observer?.disconnect()
      observer?.observe(target, { attributes: true, attributeFilter: [...placement, 'contenteditable'] })
      for (let ancestor = target.parentElement; ancestor; ancestor = ancestor.parentElement) {
        observer?.observe(ancestor, { childList: true, attributes: true, attributeFilter: placement })
      }
    }
    observer = new (target.ownerDocument.defaultView?.MutationObserver ?? MutationObserver)(records => {
      const moved = records.some(record => record.type === 'childList' &&
        [...record.addedNodes, ...record.removedNodes].some(node => node.contains(target)))
      if (moved && target.isConnected) watchPlacement()
      if (moved || records.some(record => record.type === 'attributes')) attempt()
    })
    watchPlacement()
  }
  const schedule = (): void => {
    if (queued) return
    queued = true
    queueMicrotask(() => { queued = false; update() })
  }
  // Observe the committed choice after both synchronous location and policy updates.
  let unsubscribe = subscribeComposerCaret(regionId, schedule)
  // The host can receive its first Region or a new window after the intent.
  // Placement sends the initial check too, without observing ordinary DOM changes.
  const releasePlacement = observeWorkbenchHostPlacement(target, schedule)
  return () => { disposed = true; releasePlacement(); unsubscribe(); stopObserving() }
}

function SenderProject({ project }: { project: NonNullable<ConversationSenderDetails['project']> }) {
  const displayPath = usePathDisplay()
  const workspaces = useAppStore(state => state.config?.workspaces)
  const hostId = workspaces?.find(workspace => workspace.id === project.workspaceId)?.hostId
  return <small title={displayPath(project.path, hostId)}>{project.name}{project.branch ? ` · ${project.branch}` : ''}</small>
}

function ChannelMark({ application }: { application: ConnectionApplication }) {
  const channel = useContext(SettingsNavigation)?.channelPresentation(application)
  const label = channel?.title ?? application.domain
  return <span className="conversation-channel-mark" role="img" aria-label={label} title={label}>
    {channel ? <channel.icon size={13} aria-hidden="true" /> : <SemanticIcon name="object.connection" size={13} aria-hidden="true" />}
  </span>
}

const capsuleQuestionEditors: CapsuleQuestionEditorPort = {
  get: key => useAppStore.getState().capsuleQuestionEditors[key],
  compareAndSwap: compareAndSwapCapsuleQuestionEditor,
  subscribe: changed => useAppStore.subscribe((state, previous) => {
    if (state.capsuleQuestionEditors !== previous.capsuleQuestionEditors) changed()
  }),
  flush: flushCapsuleQuestionEditors
}

const desktopPlatform: ClientUiPlatform = {
  copyText: copyTextToClipboard,
  overlayContainer: resolveOverlayContainer,
  bindComposerFocus: bindDesktopComposerFocus,
  activateComposerLink: (url, event) => {
    if (!terminalLinkModifierOpensSystemBrowser(event, isMacPlatform())) return false
    void api.ui.openExternal(url).catch(useAppStore.getState().reportError)
    return true
  },
  renderMessageAvatar: ({ size, ...input }) => <ConversationMessageAvatar {...input} {...(size === undefined ? {} : { size, humanSize: size })} />,
  renderChannelMark: application => <ChannelMark application={application} />,
  renderProjectIcon: project => <ProjectIcon workspaceId={project.workspaceId} name={project.name} />,
  renderProjectLabel: project => <SenderProject project={project} />,
  renderIcon: (name, size) => <SemanticIcon name={`status.${name}`} size={size} />,
  readA2AMessage: async (reference, messageId, notificationId) => {
    const result = await api.sessions.readMessage(reference, messageId, notificationId)
    if (result.hostId !== reference.hostId) throw new Error('The original message Host could not be confirmed. The reference is retained.')
    return result.message
  },
  readMoteInput: createDesktopMoteInputReader((reference, observationId) => api.sessions.inspectMoteInput(reference, observationId)),
  moteMemberName: (owner, memberAgentSessionId) => {
    const state = useAppStore.getState()
    return desktopMoteMemberName(owner, memberAgentSessionId, state.sessions, state.agentNames)
  },
  renderObjectLink: reference => <InlineObjectLink {...reference} />,
  renderCapsuleEmbed: input => <ConversationCapsule key={input.uri} {...input} />,
  openNoteLink: openDesktopNoteLink,
  renderNoteImage: input => <NoteImageResource {...input} />,
  renderBrowserSelectionImage: input => <BrowserSelectionImage {...input} />,
  renderMarkdownDiagram: ({ code, language, visible }) => <Suspense fallback={<span role="status">Preparing diagram…</span>}>
    {language === 'dot' || language === 'gv' ? <DotFilePreview content={code} visible={visible} />
      : language === 'drawio' ? <DrawioFilePreview content={code} visible={visible} />
      : <DiagramFilePreview kind={language} content={code} visible={visible} />}
  </Suspense>
}

// Snapshot only at activation. Saving preferences must not rerender the entire conversation
// or replace an image that the user is already annotating.
function exportStyle(): ImageStyle {
  const appearance = useAppStore.getState().config?.appearance
  return { template: resolveConversationImageTemplate(appearance?.conversationImageTemplate), icon: appearance?.appIcon }
}

/** Electron IO, the Desktop identity surface and its workface focus policy stay in this client. */
export function DesktopClientUiProvider({ children, document: presentationDocument }: { children: ReactNode; document?: Document }) {
  const [png, setPng] = useState<(MarkdownPngRequest & { style: ImageStyle }) | null>(null)
  const { detailLevel, selfName, showSendReceipts, confirmedSendReceipt } = useWorkfaceField('config', useShallow(config => ({
    detailLevel: config?.appearance.conversationDetailLevel,
    selfName: config?.profile?.displayName?.trim(),
    showSendReceipts: config?.appearance.conversationShowSendReceipts,
    confirmedSendReceipt: config?.appearance.conversationConfirmedSendReceipt
  })))
  const contextDocument = useWorkbenchDocument()
  const ownerDocument = presentationDocument ?? contextDocument
  const platform = useMemo<ClientUiPlatform>(() => ({ ...desktopPlatform, ...(typeof __AGENTMUX_WEB_PREVIEW__ === 'undefined' || !__AGENTMUX_WEB_PREVIEW__ ? {
    previewMarkdownPng: request => setPng({ ...request, style: exportStyle() }),
    async prepareMarkdownPngCopy(block, signal) {
      const style = exportStyle()
      const { renderMarkdownPng } = await import('../lib/markdown-png')
      signal.throwIfAborted()
      const png = await renderMarkdownPng(block, ownerDocument, signal, style)
      return async () => {
        await api.ui.writeClipboardImage(png)
        return true
      }
    }
  } : {}), ownerDocument, conversationDetailLevel: resolveConversationDetailLevel(detailLevel),
    ...(selfName ? { conversationSelfName: selfName } : {}),
    conversationShowSendReceipts: resolveConversationShowSendReceipts(showSendReceipts),
    conversationConfirmedSendReceipt: resolveConversationConfirmedSendReceipt(confirmedSendReceipt),
    overlayContainer: () => resolveOverlayContainer(undefined, ownerDocument)
  }), [ownerDocument, detailLevel, selfName, showSendReceipts, confirmedSendReceipt])
  return <CapsuleQuestionEditorsContext.Provider value={capsuleQuestionEditors}><ClientUiProvider platform={platform}>{children}
    {png ? <Suspense fallback={<span role="status">Preparing PNG preview…</span>}>
      <MarkdownPngPreview request={png} onClose={() => setPng(null)} />
    </Suspense> : null}
  </ClientUiProvider></CapsuleQuestionEditorsContext.Provider>
}
