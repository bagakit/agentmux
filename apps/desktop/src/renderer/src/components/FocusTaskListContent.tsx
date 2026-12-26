import type { ReactNode } from 'react'
import type { FocusContext } from '../lib/focus-context'
import { AgentContextAvatar, mandatoryAgentContextDetails } from './AgentContextContent'
import type { FocusCreationPort } from '../lib/focus-agent-creations'
import { FocusCreationMarks } from './FocusCardConnections'
import { FocusCardAge } from './FocusInteractionAge'
import { FocusContextStateMark, FocusRecoveryMark } from './FocusContextState'
import { FocusListLine } from './FocusListLine'
import { AgentWorkModeBadge } from './AgentWorkModeBadge'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { MarkdownExcerpt } from '@agentmux/client-ui/components/MarkdownExcerpt'
import { launcherRecapExcerpt } from '@agentmux/client-ui/conversation-recap'

const TeamIcon = semanticIconComponent('object.team')

function listWorkDetail(context: FocusContext) {
  return context.bucket === 'working' && context.detailKind === 'activity' ? context.detail : undefined
}

function listResultRecap(context: FocusContext) {
  return context.bucket === 'results' && context.detailKind === 'message' ? context.recap : undefined
}

export function focusTaskListDescription(context: FocusContext): string | undefined {
  const recap = listResultRecap(context)
  const detail = recap ? recap.displayText ?? recap.text : listWorkDetail(context) ??
    (mandatoryAgentContextDetails(context, 'card') && !context.detailIsRecap && context.detail !== context.stateLabel ? context.detail : undefined)
  return [context.originAddress, detail, context.nativeSubagents && `Subagents · ${context.nativeSubagents.summary}`].filter(Boolean).join(' · ') || undefined
}

/** The same presentation in a lightweight slot and in the original task button. */
export function FocusTaskListContent({ context, identity, title, detailAction, device, placeholder = false, interactionAt, incoming, createdAgents, visible = true, groupChangeSlot }: {
  createdAgents?: string | undefined
  incoming?: FocusCreationPort | undefined
  interactionAt?: number | undefined
  context: FocusContext
  title?: ReactNode
  groupChangeSlot?: ReactNode
  detailAction?: ReactNode
  identity?: ReactNode
  device?: ReactNode
  placeholder?: boolean
  visible?: boolean
}) {
  const inlineRecovery = context.bucket === 'idle' && context.processState === 'interrupted' && context.recovery === 'unconfirmed'
  const inlineStatus = !detailAction && !context.access && !context.runUnobserved && (context.detailKind === 'observation' || inlineRecovery)
  const showStatus = context.bucket !== 'results' && !inlineStatus && mandatoryAgentContextDetails(context, 'card')
  const showExplanation = !inlineStatus && (!context.recovery || context.runUnobserved) &&
    (showStatus || context.detailKind === 'service' || context.detailKind === 'observation')
  const detail = showExplanation && !context.detailIsRecap && context.detail !== context.stateLabel ? context.detail : null
  const statePrefix = `${context.stateLabel} · `
  const explanation = showStatus && detail?.startsWith(statePrefix) ? detail.slice(statePrefix.length) : detail
  const state = showStatus ? <span className="focus-task-list__state">{context.stateLabel}</span> : null
  const summary = listWorkDetail(context)
  const recap = placeholder ? undefined : listResultRecap(context)
  const activity = context.lastActivityAt
  const subagents = context.nativeSubagents
  const mark = <span title={inlineStatus ? context.detail : context.stateLabel}><FocusContextStateMark context={context} /></span>
  const recoveryNotice = context.recovery && context.recovery !== 'pending' ? <FocusRecoveryMark context={context} /> : null
  const metadata = <>
    {!explanation && !detailAction ? state : null}
    {context.recovery === 'pending' ? <FocusRecoveryMark context={context} /> : null}
    <FocusCreationMarks embedded incoming={incoming} createdAgents={createdAgents} />
    {subagents ? <span className="focus-task-list__subagents" title={`Subagents · ${subagents.summary}`} aria-hidden="true">
      <TeamIcon size={13} /><span className="focus-task-list__subagent-count">{subagents.rows.length || '?'}{subagents.rows.length && subagents.coverageUnknown ? '+' : ''}</span>
      <span className="focus-task-list__subagent-states">{subagents.summary}</span>
    </span> : null}
    {context.kind === 'agent' && !context.access ? <AgentWorkModeBadge source={context} embedded /> : null}
    <span className="focus-task-list__clock"><FocusCardAge activityAt={placeholder ? null : activity} interactionAt={interactionAt} active={visible} /></span>
    {groupChangeSlot}
  </>
  const excerpt = recap ? <MarkdownExcerpt content={launcherRecapExcerpt(recap)} /> : summary
  return <>
    <FocusListLine identity={identity ?? <AgentContextAvatar context={context} placeholder={placeholder} />} mark={mark}
      title={title ?? context.name} agentTitleSource={title == null && context.kind === 'agent' ? context.nameSource ?? '' : undefined}
      notice={recoveryNotice} trailing={metadata}
      supporting={<>
        {device}
        {inlineStatus ? <span className="focus-task-list__summary" title={context.detail}>{context.stateLabel}</span>
          : excerpt ? <span className="focus-task-list__summary focus-task-list__summary--excerpt">{excerpt}</span> : null}
      </>} />
    {explanation || detailAction ? <span className="focus-task-list__detail" role={detailAction ? 'status' : undefined}>
      {state}
      {explanation ? <span className="focus-task-list__explanation">{explanation}</span> : null}
      {detailAction}
    </span> : null}
  </>
}
