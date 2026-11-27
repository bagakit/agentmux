import type { ReactNode } from 'react'
import type { FocusContext } from '../lib/focus-context'
import { AgentContextAvatar, mandatoryAgentContextDetails } from './AgentContextContent'
import { FocusCreationMarks } from './FocusCreationConnections'
import { FocusCardAge } from './FocusInteractionAge'
import { FocusContextStateMark } from './FocusContextState'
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

export function focusTaskListDescription(context: FocusContext, pinnedOnly = false): string | undefined {
  const recap = pinnedOnly ? context.recap : listResultRecap(context)
  const detail = recap ? recap.displayText ?? recap.text : listWorkDetail(context) ??
    (mandatoryAgentContextDetails(context, 'card') && !context.detailIsRecap && context.detail !== context.stateLabel ? context.detail : undefined)
  const service = pinnedOnly && recap && !context.detailIsRecap && context.detail !== context.stateLabel ? context.detail : undefined
  return [context.originAddress, detail, service, context.nativeSubagents && `Subagents · ${context.nativeSubagents.summary}`].filter(Boolean).join(' · ') || undefined
}

/** The same presentation in a lightweight slot and in the original task button. */
export function FocusTaskListContent({ context, identity, device, placeholder = false, pinnedOnly = false, interactionAt, creationLabel, createdAgents }: {
  pinnedOnly?: boolean
  createdAgents?: string | undefined
  creationLabel?: string | undefined
  interactionAt?: number | undefined
  context: FocusContext
  identity?: ReactNode
  device?: ReactNode
  placeholder?: boolean
}) {
  const inlineRecovery = context.bucket === 'idle' && context.processState === 'interrupted'
  const inlineStatus = !pinnedOnly && !context.access && !context.runUnobserved && (context.detailKind === 'observation' || inlineRecovery)
  const showStatus = context.bucket !== 'results' && !inlineStatus && mandatoryAgentContextDetails(context, 'card')
  const showExplanation = !inlineStatus && (showStatus || context.detailKind === 'service' || context.detailKind === 'observation')
  const detail = showExplanation && !context.detailIsRecap && context.detail !== context.stateLabel ? context.detail : null
  const statePrefix = `${context.stateLabel} · `
  const explanation = showStatus && detail?.startsWith(statePrefix) ? detail.slice(statePrefix.length) : detail
  const summary = listWorkDetail(context) ?? (pinnedOnly ? explanation : null)
  const recap = placeholder ? undefined : pinnedOnly ? context.recap : listResultRecap(context)
  const activity = context.lastActivityAt
  const subagents = context.nativeSubagents
  return <>
    <FocusListLine identity={identity ?? <AgentContextAvatar context={context} placeholder={placeholder} />}
      mark={<span title={inlineStatus ? context.detail : context.stateLabel}><FocusContextStateMark context={context} /></span>}
      title={context.name}
      supporting={<>
        {device}
        {pinnedOnly && showStatus ? <span className="focus-task-list__state" title={context.detail}>{context.stateLabel}</span> : null}
        {inlineStatus ? <span className={`focus-task-list__summary${inlineRecovery ? ' focus-task-list__summary--recovery' : ''}`} title={context.detail}>{context.stateLabel}</span>
          : recap ? <span className={`focus-task-list__summary ${pinnedOnly ? 'focus-task-list__recap' : 'focus-task-list__summary--excerpt'}`}><MarkdownExcerpt content={launcherRecapExcerpt(recap)} /></span>
          : summary ? <span className="focus-task-list__summary focus-task-list__summary--excerpt">{summary}</span> : null}
      </>}
      trailing={<>
        <FocusCreationMarks createdBy={creationLabel} createdAgents={createdAgents} />
        {subagents ? <span className="focus-task-list__subagents" title={`Subagents · ${subagents.summary}`} aria-hidden="true">
          <TeamIcon size={13} /><span className="focus-task-list__subagent-count">{subagents.rows.length || '?'}{subagents.rows.length && subagents.coverageUnknown ? '+' : ''}</span>
          <span className="focus-task-list__subagent-states">{subagents.summary}</span>
        </span> : null}
        {context.kind === 'agent' && !context.access ? <AgentWorkModeBadge source={context} embedded /> : null}
        <span className="focus-task-list__clock"><FocusCardAge activityAt={placeholder ? null : activity} interactionAt={interactionAt} /></span>
      </>} />
    {!pinnedOnly && (showStatus || explanation) ? <span className="focus-task-list__detail">
      {showStatus ? <span className="focus-task-list__state">{context.stateLabel}</span> : null}
      {explanation ? <span className="focus-task-list__explanation">{explanation}</span> : null}
    </span> : null}
  </>
}
