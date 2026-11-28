import { AMUX_PROTOCOL_DEFINITIONS } from '@agentmux/core/amux-protocol'
import type { AgentMuxMessagePrefix, AmuxTriggerKind } from '@agentmux/core/agent-message-render'
import { browserInputContextJson, type BrowserInputContext, type BrowserInputContextSource } from '@agentmux/core/browser-input-context'
import { ConversationDeclarations, messageDeclarations } from './ConversationDeclarations.js'
import { memo, type ComponentProps } from 'react'
import { SemanticIcon } from '../theme/icons.js'
import { AgentMarkdown } from './AgentMarkdown.js'
import { ConversationBrowserContext } from './ConversationBrowserContext.js'
import { ConversationA2AProtocolDetails, ConversationAmuxProtocol, ConversationProtocolCard } from './ConversationAmuxProtocol.js'
import { ConversationA2AReferences } from './ConversationA2AReferences.js'
import { ConversationChannelQuote } from './ConversationChannelQuote.js'
import type { ConversationRef } from '@agentmux/core/conversation'
import type { DescribeSpeaker } from '../lib/conversation-speaker.js'
import { conversationTriggerAppearance } from '../lib/conversation-records.js'
import { useA2AMessageReader } from '../platform.js'

const Markdown = memo(AgentMarkdown)
type MarkdownProps = Omit<ComponentProps<typeof AgentMarkdown>, 'content' | 'className'>

/** One reading face for complete input text and explicitly opened text resources.
 * Core owns parsing; these spans are declarations and never establish authorship.
 * Full Copy continues to use the original content, independently of this face.
 */
export function ConversationInputText({ text, prefix, declaredTrigger, inputContext, inputContextSource, a2aReferenceScope, a2aNotificationId, a2aProtocolInMessageDetails = false, triggerInHeading = false, describeSpeaker, moteSender,
  primaryMessageBody = false, declarationsInHeader = false, channelProtocolInDetails = false, directEnvelope = false, unverifiedEnvelope = false, ...markdown }: MarkdownProps & {
  text: string
  prefix?: AgentMuxMessagePrefix | null
  triggerInHeading?: boolean
  declaredTrigger?: AmuxTriggerKind | undefined
  inputContext?: BrowserInputContext | undefined
  inputContextSource?: BrowserInputContextSource | undefined
  a2aReferenceScope?: ConversationRef | undefined
  a2aNotificationId?: string | undefined
  a2aProtocolInMessageDetails?: boolean | undefined
  unverifiedEnvelope?: boolean
  directEnvelope?: boolean
  declarationsInHeader?: boolean
  channelProtocolInDetails?: boolean
  describeSpeaker?: DescribeSpeaker | undefined
  moteSender?: true | undefined
}) {
  const readA2AMessage = useA2AMessageReader()
  const originals = prefix?.kind === 'references' && a2aReferenceScope && readA2AMessage
    ? <ConversationA2AReferences references={prefix.references} scope={a2aReferenceScope} active={markdown.visible ?? true} notificationId={a2aNotificationId}
      {...(describeSpeaker ? { describeSpeaker } : {})}
      {...(markdown.workspaceRoot ? { workspaceRoot: markdown.workspaceRoot } : {})} {...(markdown.homeDir ? { homeDir: markdown.homeDir } : {})}
      {...(markdown.openWorkspaceFile ? { openWorkspaceFile: markdown.openWorkspaceFile } : {})}
      {...(markdown.readPastedImage ? { readPastedImage: markdown.readPastedImage } : {})} {...(markdown.openHttpLink ? { openHttpLink: markdown.openHttpLink } : {})} /> : null
  const body = prefix ? prefix.declaredContexts && !prefix.sourceLabel
    ? prefix.body.replace(/^(?:\r?\n){1,2}/u, '') : prefix.body : text
  // Only the same original structured context can qualify the declaration's producer.
  // A different wire declaration stays declared and does not borrow another observation's source.
  const recorded = inputContext ? browserInputContextJson(inputContext) : null
  const matching = prefix?.declaredContexts?.findIndex(context => context.inputContext && browserInputContextJson(context.inputContext) === recorded) ?? -1
  const reading = originals ?? (prefix?.protocol ? <ConversationAmuxProtocol declaration={prefix.protocol} />
    : prefix?.packet ? prefix.packet.parts.map((part, index) => part.kind === 'text'
      ? <Markdown {...markdown} exportBlocks primaryMessageBody={primaryMessageBody} embedIdentity={markdown.embedIdentity ? JSON.stringify([markdown.embedIdentity, 'packet', index]) : undefined} key={index} className="log-turn__packet-text" content={part.text} />
      : <blockquote key={index} className="log-turn__citation"><span className="log-turn__citation-from">{part.from}</span>
        {part.reference ? <code className="log-turn__citation-ref">{part.reference}</code> : null}
        <Markdown {...markdown} exportBlocks embedIdentity={markdown.embedIdentity ? JSON.stringify([markdown.embedIdentity, 'packet', index]) : undefined} className="log-turn__packet-text" content={part.text} />
      </blockquote>) : body ? <Markdown {...markdown} exportBlocks primaryMessageBody={primaryMessageBody} content={body} /> : null)
  const a2a = prefix?.kind === 'references' || prefix?.declaredMessageId !== undefined
  const a2aDetails = a2a && !directEnvelope && !a2aProtocolInMessageDetails ? <ConversationA2AProtocolDetails prefix={prefix} raw={text} showReferences={!originals} /> : null
  const trigger = !a2a && (declaredTrigger ?? prefix?.declaredTrigger)
  const browserImages = { visible: markdown.visible ?? true, readOnly: markdown.readOnly ?? false, readOnlyImages: markdown.readOnlyImages ?? false }
  const declarations = messageDeclarations(prefix, declaredTrigger)
  const contexts = <>
    {inputContext && matching < 0 ? <ConversationBrowserContext {...browserImages} context={inputContext} source={inputContextSource} /> : null}
    {prefix?.declaredContexts?.map((context, index) => context.inputContext
      ? <ConversationBrowserContext {...browserImages} key={index} context={context.inputContext} source={index === matching ? inputContextSource ?? 'caller-declared' : 'caller-declared'} raw={context.raw} />
      : trigger || declarations || channelProtocolInDetails ? null : <details key={index} className="log-turn__declared-context conversation-protocol-disclosure">
      <summary><SemanticIcon name="navigation.disclosure" size={12} className="conversation-protocol-disclosure__chevron" aria-hidden="true" />{AMUX_PROTOCOL_DEFINITIONS.context.title}{prefix.declaredContexts!.length > 1 ? ` ${index + 1}` : ''}</summary>
      <pre>{context.raw}</pre>
    </details>)}
  </>
  return <>
    {originals ? <>{originals}{a2aDetails}</>
      : prefix?.kind === 'references' ? a2aDetails
      : unverifiedEnvelope ? <div className="conversation-protocol" data-protocol-kind="a2a">{reading}{a2aDetails}</div>
      : directEnvelope ? reading
      : a2a ? <ConversationProtocolCard title={moteSender ? 'Mote 来信' : 'Agent 来信'} kind="a2a"
        icon="conversation.incoming">{reading}{a2aDetails}</ConversationProtocolCard>
      : trigger ? <ConversationProtocolCard headerInParent={triggerInHeading} title={conversationTriggerAppearance[trigger].title} kind={trigger} icon={conversationTriggerAppearance[trigger].icon} raw={!triggerInHeading && prefix?.declaredTrigger ? text : undefined}>
        {reading}
      </ConversationProtocolCard> : reading}
    {contexts}
    {declarations && !declarationsInHeader ? <ConversationDeclarations contexts={declarations} inline headline={prefix?.declarationHeadline} /> : null}
    {prefix?.declaredChannelQuote ? <ConversationChannelQuote quote={prefix.declaredChannelQuote.quote} raw={prefix.declaredChannelQuote.raw} /> : null}
  </>
}
