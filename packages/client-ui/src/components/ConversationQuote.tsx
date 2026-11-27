import { useId, useState } from 'react'
import { readConversationRecordLocation, type ConversationQuote } from '@agentmux/core/conversation-quote'
import { SemanticIcon } from '../theme/icons.js'
import { ContentCopyButton } from './ContentCopyButton.js'
import { ConversationProtocolOriginal } from './ConversationAmuxProtocol.js'
import { ConversationProtocolButton } from './ConversationDeclarations.js'

export function ConversationQuoteExcerpt({ text }: { text: string }) {
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  // End the preview at a line or a complete Unicode code point.
  const preview = /^[^\r\n]{0,96}/u.exec(text)![0]
  const folded = preview.length < text.length
  return <div className="conversation-quote">
    <blockquote className="conversation-quote__excerpt" id={id} aria-label="引文">
      {expanded || !folded ? text : preview + '…'}
    </blockquote>
    {folded ? <button type="button" className="conversation-quote__toggle" aria-label={expanded ? '收起引文' : '展开完整引文'}
      aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
      <SemanticIcon name="navigation.disclosure" size={12} aria-hidden="true" />
    </button> : null}
  </div>
}

export function ConversationQuoteSource({ quote, raw }: { quote: ConversationQuote; raw: string }) {
  const location = readConversationRecordLocation(quote.messageId)
  return <ConversationProtocolButton identity={quote} label="查看引用来源" title="引用来源">
    <dl className="conversation-protocol__attributes">
      <div><dt>来源会话</dt><dd><code>{quote.sourceSessionId}</code></dd></div>
      <div><dt>原消息</dt><dd><code>{location?.source.recordId ?? quote.messageId}</code></dd></div>
      {location && location.agentSessionId !== quote.sourceSessionId ? <div><dt>记录会话</dt><dd><code>{location.agentSessionId}</code></dd></div> : null}
      {location?.hostId ? <div><dt>来源主机</dt><dd><code>{location.hostId}</code></dd></div> : null}
      {location?.routeHostId && location.routeHostId !== location.hostId ? <div><dt>访问主机</dt><dd><code>{location.routeHostId}</code></dd></div> : null}
    </dl>
    <ConversationProtocolOriginal raw={raw} label="查看原文">
      <ContentCopyButton text={raw} identity={quote} label="复制原文" actionLabel="复制原文" />
    </ConversationProtocolOriginal>
  </ConversationProtocolButton>
}
