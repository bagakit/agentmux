import { createContext, useContext, useMemo, type ReactNode } from 'react'
import type { AgentProviderId, DurableAgentMuxMessage, MoteInputInspection } from '@agentmux/core'
import type { ConversationRef } from '@agentmux/core/conversation'
import type { AmuxObjectLinkTarget } from '@agentmux/core/sharing'
import type { BrowserInputImageReference } from '@agentmux/core/browser-input-context'
import type { ConversationSenderDetails, ConversationSpeaker } from './lib/conversation-speaker.js'
import type { NoteResource } from '@agentmux/core/notebook-catalog'
import type { ConnectionApplication } from '@agentmux/core/connections'
import { ClientUiOverlayProvider, type ClientUiOverlayHost } from './overlay-host.js'

export type ClientUiIconName = 'neutral' | 'working' | 'failed'
export type ObjectLinkReference = { uri: string; target: AmuxObjectLinkTarget; label?: string }
export type CapsuleEmbedInput = { uri: string; capsuleId: string; title: string; visible: boolean; presentationKey?: string | undefined }
export type MarkdownDiagramInput = { code: string; language: 'mermaid' | 'dot' | 'gv' | 'drawio' | 'plantuml'; visible: boolean }
export type MarkdownPngBlock =
  | { kind: 'table'; rows: string[][]; align: readonly ('left' | 'right' | 'center' | null)[] }
  | { kind: 'code'; source: string; language: string; highlighted?: string | undefined }
  | { kind: 'mermaid'; source: string }
export type MarkdownPngRequest = { block: MarkdownPngBlock; trigger: HTMLButtonElement }
export type BrowserSelectionImageInput = { reference: BrowserInputImageReference; visible: boolean; interactive: boolean }
export type NoteImageInput = { resource: NoteResource | null; src: string; alt: string; title?: string }
/** Accepted conversation provenance and its original client route are independent facts. */
export type MoteInputNoticeOwner = { routeHostId: string; sourceHostId: string; recipientAgentSessionId: string }

export type ConversationToolLabels = {
  copy: string; copying: string; copied: string; retryCopy: string; formatJson: string; formatJsonHint: string
  input: string; output: string
  /** How this client names its own person as a speaker; recorded identity is unchanged. */
  self?: string
}
const defaultConversationToolLabels: ConversationToolLabels = {
  copy: 'Copy', copying: 'Copying…', copied: 'Copied', retryCopy: 'Retry copy',
  formatJson: 'Format JSON', formatJsonHint: 'Format JSON for reading; copying keeps the original text',
  input: 'Input', output: 'Output'
}

export const chineseConversationToolLabels: ConversationToolLabels = {
  copy: '复制', copying: '正在复制…', copied: '已复制', retryCopy: '重新复制',
  formatJson: '格式化 JSON', formatJsonHint: '格式化便于阅读；复制时保留原文', input: '输入', output: '输出', self: '我'
}

/** Client-owned IO and presentation. Nothing here discovers a Runtime or retains its facts. */
export type ClientUiPlatform = ClientUiOverlayHost & {
  /** Client-owned reading preference; never an input or Runtime capability. */
  conversationDetailLevel?: import('./lib/conversation-detail-level.js').ConversationDetailLevel
  /** Current client profile used by the conversation’s self display. */
  conversationSelfName?: string
  conversationShowSendReceipts?: boolean
  conversationConfirmedSendReceipt?: import('./lib/conversation-send-receipts.js').ConversationConfirmedSendReceipt
  /** Host-owned wording for shared conversation copy and payload controls. */
  conversationToolLabels?: ConversationToolLabels
  /** How a person's own message bubble arranges its rows. 'stacked' puts the words first and copy
   * and details in a quiet footer below them, for narrow touch screens. Absent keeps the header row. */
  messageLayout?: 'header' | 'stacked'

  /** A failed copy must call reportError and return false; success alone returns true. */
  copyText(text: string, reportError: (error: unknown) => void): Promise<boolean>
  /** Register this editor with the host's focus policy; unregister when disabled or unmounted. */
  bindComposerFocus(element: HTMLElement, focus: () => boolean): () => void
  /** Handle this host's explicit draft link gesture. False leaves the gesture with the editor. */
  activateComposerLink?(url: string, event: MouseEvent): boolean
  renderMessageAvatar(input: {
    speaker: ConversationSpeaker
    name: string
    size?: number
    providerId?: AgentProviderId | undefined
    project?: ConversationSenderDetails['project'] | undefined
  }): ReactNode
  renderChannelMark?(application: ConnectionApplication): ReactNode
  renderProjectIcon(project: NonNullable<ConversationSenderDetails['project']>): ReactNode
  renderProjectLabel(project: NonNullable<ConversationSenderDetails['project']>): ReactNode
  renderIcon(name: ClientUiIconName, size: number): ReactNode
  /** Read one original Inbox message at its recorded Host/participant. Never sends or acknowledges input. */
  readA2AMessage?(reference: ConversationRef, messageId: string, notificationId?: string): Promise<DurableAgentMuxMessage | null>
  /** Read an original member observation at the qualified notification's Host. Never submits input. */
  readMoteInput?(owner: MoteInputNoticeOwner, memberAgentSessionId: string, observationId: string): Promise<MoteInputInspection | null>
  /** Current exact member metadata, independent of a Mote's aggregated conversation identity. No IO. */
  moteMemberName?(owner: MoteInputNoticeOwner, memberAgentSessionId: string): string | undefined
  /** Optional inline presentation of an exact Core object URI. The host owns facts and navigation. */
  renderObjectLink?(reference: ObjectLinkReference): ReactNode
  /** Explicit block-level Capsule embedding; the host owns native document isolation and lifecycle. */
  renderCapsuleEmbed?(input: CapsuleEmbedInput): ReactNode
  /** Explicit snapshot of the selected reading block. The host owns preview and output. */
  previewMarkdownPng?(request: MarkdownPngRequest): void
  /** Defer the clipboard write until the requesting block confirms it still owns the copy. */
  prepareMarkdownPngCopy?(block: MarkdownPngBlock, signal: AbortSignal): Promise<() => Promise<boolean>>
  /** Optional transient diagram presentation. The host owns cancelable, isolated computation. */
  renderMarkdownDiagram?(input: MarkdownDiagramInput): ReactNode
  /** Original Note resource owns relative image reads; no inferred local filesystem. */
  renderNoteImage?(input: NoteImageInput): ReactNode
  /** Resolve an authored link against its original Note resource; false keeps it visible in place. */
  openNoteLink?(resource: NoteResource | null, href: string): Promise<boolean>
  /** Exact saved selection image. The host validates Host, confined path, hash and dimensions;
   * the shared reader never falls back to path-only local or network IO. */
  renderBrowserSelectionImage?(input: BrowserSelectionImageInput): ReactNode
}

export type PersonalLinkTitleReader = {
  matches(url: string): boolean
  read(url: string): Promise<{ title: string } | { issue: string }>
}
/** Host-scoped optional presentation. Ordinary Markdown and drafting have no reader. */
export const PersonalLinkTitleContext = createContext<PersonalLinkTitleReader | undefined>(undefined)
export const usePersonalLinkTitleReader = () => useContext(PersonalLinkTitleContext)

const PlatformContext = createContext<ClientUiPlatform | null>(null)

export function useConversationSelfLabel(): string {
  const platform = useContext(PlatformContext)
  return platform?.conversationSelfName ?? platform?.conversationToolLabels?.self ?? 'You'
}

export function useConversationToolLabels(): ConversationToolLabels {
  return useContext(PlatformContext)?.conversationToolLabels ?? defaultConversationToolLabels
}

export function useMessageLayout(): NonNullable<ClientUiPlatform['messageLayout']> {
  return useContext(PlatformContext)?.messageLayout ?? 'header'
}

export function useMoteInputReader(): ClientUiPlatform['readMoteInput'] { return useContext(PlatformContext)?.readMoteInput }

export function useA2AMessageReader(): ClientUiPlatform['readA2AMessage'] {
  return useContext(PlatformContext)?.readA2AMessage
}

/** Standalone Markdown also works without a host adapter, retaining its original text. */
export function useObjectLinkRenderer(): ClientUiPlatform['renderObjectLink'] {
  return useContext(PlatformContext)?.renderObjectLink
}

export function useMarkdownPngPreview(): ClientUiPlatform['previewMarkdownPng'] {
  return useContext(PlatformContext)?.previewMarkdownPng
}

export function useMarkdownDiagramRenderer(): ClientUiPlatform['renderMarkdownDiagram'] {
  return useContext(PlatformContext)?.renderMarkdownDiagram
}
export function useCapsuleEmbedRenderer(): ClientUiPlatform['renderCapsuleEmbed'] { return useContext(PlatformContext)?.renderCapsuleEmbed }
export function useNoteLinkOpener(): ClientUiPlatform['openNoteLink'] { return useContext(PlatformContext)?.openNoteLink }
export function useNoteImageRenderer(): ClientUiPlatform['renderNoteImage'] { return useContext(PlatformContext)?.renderNoteImage }

export function useBrowserSelectionImageRenderer(): ClientUiPlatform['renderBrowserSelectionImage'] {
  return useContext(PlatformContext)?.renderBrowserSelectionImage
}

/** Standalone Markdown has no implicit clipboard IO; preserve the adapter's receiver. */
export function useMarkdownCopyText(): ClientUiPlatform['copyText'] | undefined {
  const platform = useContext(PlatformContext)
  return useMemo(() => platform?.copyText ? platform.copyText.bind(platform) : undefined, [platform, platform?.copyText])
}

/** Each application supplies one explicit adapter; there is no Desktop or browser IO default. */
export function ClientUiProvider({ platform, children }: { platform: ClientUiPlatform; children: ReactNode }) {
  return <PlatformContext.Provider value={platform}><ClientUiOverlayProvider host={platform}>{children}</ClientUiOverlayProvider></PlatformContext.Provider>
}

export function useClientUiPlatform(): ClientUiPlatform {
  const platform = useContext(PlatformContext)
  if (!platform) throw new Error('ClientUiProvider requires an explicit client platform adapter')
  return platform
}
