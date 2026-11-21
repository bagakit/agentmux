import type { ChannelTranscriptQuote } from '@agentmux/core'
import { useState } from 'react'
import { ConversationProtocolOriginal } from './ConversationAmuxProtocol.js'
import { SemanticIcon } from '../theme/icons.js'

/** Reading only. Quoted actors and content never acquire actions or sender authority. */
export function ConversationChannelQuote({ quote, raw }: { quote: ChannelTranscriptQuote; raw: string }) {
  const [presented, setPresented] = useState(false)
  return <section className="conversation-protocol" data-protocol-kind="channel-quote" aria-label="Quoted channel history">
    <details className="conversation-channel-quote__history conversation-protocol-disclosure"
      onToggle={event => { if (event.target === event.currentTarget && event.currentTarget.open) setPresented(true) }} data-channel-quote={quote.coverage}>
      <summary><SemanticIcon name="navigation.disclosure" size={12} className="conversation-protocol-disclosure__chevron" aria-hidden="true" />
        <span>{quote.records.length} earlier {quote.records.length === 1 ? 'message' : 'messages'} · {quote.coverage === 'complete' ? 'Observed interval complete' : 'History has gaps'}</span></summary>
      {presented ? <>
        <dl className="conversation-protocol__attributes">
          <div><dt>Conversation</dt><dd>{quote.application.domain} · {quote.externalConversationId}</dd></div>
          <div><dt>From</dt><dd>{quote.range.from ? `${quote.range.from.inclusive ? 'Including' : 'After'} ${quote.range.from.messageId}` : 'Original boundary unknown'}</dd></div>
          <div><dt>Before</dt><dd>{quote.range.throughMessageId}</dd></div>
          <div><dt>Baseline</dt><dd>{quote.range.origin === 'first-observed' ? 'First observed position; earlier history is outside this interval' : 'Original admitted input'}</dd></div>
        </dl>
        {quote.gaps.length ? <p role="status">History gaps: {quote.gaps.map(gap => gap.reason).join(', ')}. Missing content remains unknown.</p> : null}
        <ol className="conversation-channel-quote__records">{quote.records.map(record => <li key={record.messageId}>
          <p>{record.author.kind === 'unknown' ? 'Unknown author' : `${record.author.kind === 'bot' ? 'Bot · ' : ''}${record.author.profile?.profile?.name ?? record.author.actor.userId}`}
            {' · '}<code>{record.messageId}</code>{' · '}{record.contentType}</p>
          <pre className="conversation-protocol__body">{record.content}</pre>
          {record.replyToMessageId ? <p>Reply to <code>{record.replyToMessageId}</code></p> : null}
          {record.threadId ? <p>Thread <code>{record.threadId}</code></p> : null}
          {record.resources?.length ? <ul>{record.resources.map(resource => <li key={resource.resourceId}>
            {resource.kind}{' · '}{resource.name ?? resource.resourceId}{resource.sizeBytes === undefined ? null : ` · ${resource.sizeBytes} bytes`}
            <details data-quote-resource={resource.resourceId}><summary>Resource details</summary><pre className="conversation-protocol__body">{JSON.stringify(resource)}</pre></details>
          </li>)}</ul> : null}
        </li>)}</ol>
        <ConversationProtocolOriginal raw={raw} />
      </> : null}
    </details>
  </section>
}
