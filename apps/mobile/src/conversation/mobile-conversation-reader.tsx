import { useRef, type ComponentType, type RefObject } from 'react'
import type { MobileConversationSurfaceProps } from './MobileConversationSurface'
import { useMobileConversationReading } from './use-mobile-conversation-reading'
// Preserve the reading layout through a failed controls import and its retry.
import './composer-options.css'
import './session-shortcuts.css'
import './conversation.css'
import './conversation-opening.css'

type Reader = ReturnType<typeof useMobileConversationReading>
export type MobileConversationBodyProps = MobileConversationSurfaceProps & {
  reader: Omit<Reader, 'readers'> & { feed: RefObject<HTMLDivElement | null> }
}

/** A short, inert excerpt of the accepted page. Never infer delivery or authorship from text. */
export function ConversationOpening({ reading, retry }: { reading?: Reader['reading']; retry?: (() => void) | undefined }) {
  const record = reading?.projection?.records.at(-1)
  const excerpt = record?.kind === 'assistant-message' && (record.role === 'message' || record.role === 'observation')
    ? record.content.slice(0, 512).trim() : ''
  return <div className="mobile-conversation-opening" aria-busy={!retry}>
    {excerpt && <blockquote>{excerpt}</blockquote>}
    {retry ? <div role="status">对话控件未加载。<button type="button" className="mobile-text-button" onClick={retry}>重试加载</button></div>
      : <span role="status">{excerpt ? (record?.role === 'observation' ? '回复快照 · 正在展开对话…' : '回复节选 · 正在展开对话…') : '正在打开对话…'}</span>}
  </div>
}

/** Keep the same Reader and DOM owner while the editor and rich controls arrive. */
export function withMobileConversationReading(Body: ComponentType<MobileConversationBodyProps>) {
  return function MobileConversationSurface(props: MobileConversationSurfaceProps) {
    const { client, agentSessionId, moteTarget, visible = true, connection, preferFirstPage } = props
    const feed = useRef<HTMLDivElement>(null)
    const { readers, ...reader } = useMobileConversationReading(client, agentSessionId, moteTarget,
      visible && connection.state === 'connected', feed, preferFirstPage)
    return <section className="mobile-conversation" aria-label="会话" data-agent-surface-mode="activity" data-agent-session-id={agentSessionId ?? ''}>
      {readers}
      <Body {...props} reader={{ ...reader, feed }} />
    </section>
  }
}
