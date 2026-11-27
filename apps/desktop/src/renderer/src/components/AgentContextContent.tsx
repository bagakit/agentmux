import { AgentWorkModeBadge } from './AgentWorkModeBadge'
import type { ReactNode } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { MarkdownExcerpt } from '@agentmux/client-ui/components/MarkdownExcerpt'
import type { FocusContext } from '../lib/focus-context'
import { launcherRecapExcerpt } from '@agentmux/client-ui/conversation-recap'
import { AgentAvatar, ResolvedAgentAvatar } from './AgentAvatar'
import { FocusContextStateMark } from './FocusContextState'
import { useWorkbenchPresentationActive } from '../lib/workbench-presentation'
import type { FocusTopicHeading } from '../lib/focus-collection-lanes'
import { FocusTopicLabel } from './FocusTopicLabel'

const ThemeObjectTerminalIcon = semanticIconComponent('object.terminal')
const ThemeObjectConversationIcon = semanticIconComponent('object.conversation')

function showsActivity(context: FocusContext, presentation: 'row' | 'card'): boolean {
  return context.detailKind === 'service' && !context.detailIsRecap || presentation === 'card' && context.detailKind === 'observation'
}

/** Shared visibility rule for status and service facts, independent of the surface. */
export function mandatoryAgentContextDetails(context: FocusContext, presentation: 'row' | 'card'): boolean {
  return context.bucket === 'attention' || showsActivity(context, presentation) || context.detailKind === 'observation' || context.activitySemantic === 'unknown' || context.state === 'disconnected'
}

/** A shortcut shares the task's status and original editable name. */
export function FocusShortcutHeading({ context, title }: { context: FocusContext; title?: ReactNode }) {
  return <span className="focus-context__copy"><span className="focus-context__identity">
    <span title={context.stateLabel}><FocusContextStateMark context={context} /></span>
    {title ?? <strong title={context.name}>{context.name}</strong>}
  </span></span>
}

/** Identity used by both the detailed card and the compact task line. */
export function AgentContextAvatar({ context, placeholder = false }: { context: FocusContext; placeholder?: boolean }) {
  const active = useWorkbenchPresentationActive()
  const providerId = context.providerId ?? undefined
  return <span className="focus-context__avatar focus-context__avatar--compact-content" inert aria-hidden="true">
    {context.kind !== 'agent' ? <ThemeObjectTerminalIcon size={16} /> : context.access || placeholder
      ? <ResolvedAgentAvatar label={context.name} providerId={providerId} executorId={context.executorId} state={context.state} size={18} />
      : <AgentAvatar sessionId={active ? context.id : undefined} label={context.name} providerId={providerId} executorId={context.executorId} state={context.state} size={18} visible={false} />}
  </span>
}

/** Pure held-fact content. Each surface keeps its own button, navigation and disclosures. */
export function AgentContextContent({ context, metadata, identity, headingAccessory, title, detailAction, device, presentation = 'row', disclosure, topic, scanCard = false, animate = false }: {
  context: FocusContext; title?: ReactNode; detailAction?: ReactNode; metadata?: ReactNode; identity?: ReactNode; headingAccessory?: ReactNode; device?: ReactNode; presentation?: 'row' | 'card'
  disclosure?: { status: number; summary: number } | undefined
  topic?: FocusTopicHeading | undefined
  scanCard?: boolean; animate?: boolean
}) {
  // A retained excerpt describes its original record, even after its known Run
  // was interrupted. The adjacent state and service reason keep that distinct
  // from a current reply or a working Agent.
  const recap = context.bucket !== 'attention' ? context.recap : null
  const interrupted = scanCard && context.interruptionOnly && !context.access
  const sourceIssue = context.sourceIssueLabel ?? (context.access?.issue ? 'Source unconfirmed' : undefined)
  const service = context.detailKind === 'service', observation = context.detailKind === 'observation'
  const recoveryStatus = interrupted || context.runUnobserved || Boolean(sourceIssue)
  const statusOnly = scanCard && context.bucket !== 'attention' && (recoveryStatus || observation)
  const showActivity = !scanCard && showsActivity(context, presentation)
  const mandatory = mandatoryAgentContextDetails(context, presentation)
  const status = mandatory ? 1 : disclosure?.status ?? 1, summary = mandatory ? 1 : disclosure?.summary ?? 1
  const avatar = identity ?? <AgentContextAvatar context={context} />
  const mode = !scanCard && context.kind === 'agent' && !context.access ? <AgentWorkModeBadge source={context} embedded /> : null
  const stateHint = interrupted ? `Open session to view recovery options. ${context.detail}` :
    service || observation ? context.detail : context.stateLabel
  const state = <span className="focus-context__state" style={disclosure ? { opacity: status } : undefined} title={stateHint} aria-hidden={context.detailKind === 'observation' ? undefined : true}>
    <FocusContextStateMark context={context} animate={scanCard && animate} />
    <small>{scanCard && sourceIssue ? sourceIssue : presentation !== 'card' && observation ? context.detail : context.stateLabel}</small>
  </span>
  const detail = statusOnly && !detailAction ? null : presentation !== 'card' && observation ? context.stateLabel : context.detail
  const serviceNote = Boolean(detailAction && recap && !context.detailIsRecap && !showActivity)
  const body = scanCard || recap || detail ? <span role={detailAction && !serviceNote ? 'status' : undefined} className={`focus-context__detail${recap ? ' focus-context__detail--recap' : ''}${showActivity ? ' focus-context__detail--service' : ''}`} style={disclosure ? { opacity: summary } : undefined} aria-hidden={summary === 0 || undefined}>
        {recap ? <><span className="focus-context__recap" title={`${recap.source} (${recap.origin})`}>{presentation === 'row' ? <ThemeObjectConversationIcon size={10} aria-hidden="true" /> : null}<MarkdownExcerpt content={launcherRecapExcerpt(recap)} /></span>{showActivity ? <span className="focus-context__activity">{context.detail}</span> : null}</> : detail}
      </span> : null
  return <>
    {presentation === 'row' ? avatar : null}
    <span className="focus-context__copy">
      {topic ? <FocusTopicLabel topic={topic} /> : null}
      <span className="focus-context__identity">{presentation === 'card' ? avatar : null}{title ?? <strong title={scanCard ? context.name : undefined}>{context.name}</strong>}
        {scanCard ? <span className="focus-context__scan-meta">{state}{metadata}</span> : <>{mode}{metadata}</>}{headingAccessory}{!scanCard ? state : null}</span>
      {device}
      {detailAction ? <span className="focus-context__rename-service">{body}{detailAction}</span> : body}
      {serviceNote ? <span role="status" className="focus-context__rename-service-note">{context.detail}</span> : null}
    </span>
  </>
}
