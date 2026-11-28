import { useId, useState, type ReactNode } from 'react'
import type { AgentMuxMessagePrefix, AmuxTriggerKind } from '@agentmux/core/agent-message-render'
import { SemanticIcon } from '../theme/icons.js'
import { ConversationDetailPopover } from './ConversationDetailPopover.js'

type Contexts = NonNullable<AgentMuxMessagePrefix['declaredContexts']>

/** Other envelope types have their own readable object, trigger or original-letter inspector. */
export function messageDeclarations(prefix: AgentMuxMessagePrefix | null | undefined, trigger?: AmuxTriggerKind): Contexts | undefined {
  return prefix?.kind === 'content' && !trigger && !prefix.declaredTrigger && !prefix.protocol && !prefix.packet &&
    !prefix.declaredChannelQuote && !prefix.sourceLabel && prefix.declaredContexts?.length ? prefix.declaredContexts : undefined
}

export function ConversationDeclarations({ contexts, inline = false, headline }: { contexts: Contexts; inline?: boolean; headline?: string | undefined }) {
  return <ConversationProtocolButton identity={contexts} inline={inline} {...(headline ? { label: headline } : {})}>
    <div className="conversation-declarations"><p>{contexts.length === 1 ? '随消息附带的说明' : '随消息附带的 ' + contexts.length + ' 段说明'}</p>
      {contexts.map((context, index) => <details key={index} className="log-turn__declared-context conversation-protocol-disclosure">
        <summary><SemanticIcon name="navigation.disclosure" size={12} className="conversation-protocol-disclosure__chevron" aria-hidden="true" />
          {context.inputContext ? '网页上下文原文' : '查看原文'}{contexts.length > 1 ? ' ' + (index + 1) : ''}</summary>
        <pre>{context.raw}</pre>
      </details>)}
    </div>
  </ConversationProtocolButton>
}

export function ConversationProtocolButton({ identity, inline = false, label = inline ? '附带说明' : '查看 AMUX 协议', title = 'AMUX 协议', attachToEvent = false, children }: { identity: object; inline?: boolean; label?: string; title?: string; attachToEvent?: boolean; children: ReactNode }) {
  const id = useId()
  const [opened, setOpened] = useState<{ identity: object; button: HTMLButtonElement } | null>(null)
  const anchor = opened?.identity === identity ? opened.button : null
  return <>
    <button type="button" className={inline ? 'conversation-declaration__toggle' : 'log-turn__action conversation-declaration__icon'}
      title={label} aria-label={label} aria-haspopup="dialog" aria-expanded={Boolean(anchor)} aria-controls={anchor ? id : undefined}
      onClick={event => setOpened(anchor ? null : { identity, button: event.currentTarget })}>
      <SemanticIcon name="object.amux-protocols" size={14} aria-hidden="true" />{inline ? <span className="conversation-declaration__label">{label}</span> : null}
    </button>
    {anchor ? <ConversationDetailPopover anchor={anchor} avoidOverlapWith={anchor.closest<HTMLElement>('[data-message-id], [data-conversation-event-kind]')} attachToOwner={attachToEvent} id={id} title={title} onClose={() => setOpened(null)}>
      {children}
    </ConversationDetailPopover> : null}
  </>
}
