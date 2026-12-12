import { Button } from '@agentmux/client-ui/components/Button'
import { lifecycleNotification } from '../store'
import { useObservedAppStore } from '../lib/use-observed-app-store'
import { agentLifecycleFailureNotice, lifecycleFeedbackOwnerKey, type AgentLifecycleFeedbackOwner } from '../lib/agent-lifecycle-feedback'
import { SessionStatusDisclosure } from './ContinuitySupervisionNotice'
import { ServiceWindowNotice } from './ServiceWindowNotice'

export type AgentLifecycleFeedbackProps = {
  owner: AgentLifecycleFeedbackOwner
  retry?(): void
  busy?: boolean
  refreshObservation?(): void
  visible?: boolean
}

const lifecycleScope = { sessionIds: [], navigation: false }

export function useAgentLifecycleNotice(owner?: AgentLifecycleFeedbackOwner) {
  const record = useObservedAppStore('lifecycle', true, lifecycleScope,
    state => owner ? lifecycleNotification(state.notificationEvents, owner) : undefined)
  const failure = record?.context?.lifecycle
  if (!owner || !record || !failure) return null
  return { id: 'lifecycle', cause: record.id, readKey: record.id, readScope: 'global:events' as const,
    readOrigin: { scope: `local:lifecycle:${lifecycleFeedbackOwnerKey(owner)}`, id: 'lifecycle' },
    notice: agentLifecycleFailureNotice(failure, record.message, record.context?.storageCapacity) }
}

export function AgentLifecycleNoticeActions({ owner, retry, busy = false, refreshObservation }: AgentLifecycleFeedbackProps) {
  return <>
    {refreshObservation ? <Button type="button" disabled={busy} onClick={refreshObservation}>Refresh observation</Button> : null}
    {retry ? <Button type="button" disabled={busy} onClick={retry}>Retry {'regionId' in owner ? 'Start agent' : 'Resume'}</Button> : null}
  </>
}

/** Local recovery and the global inbox consume the same source-owned failure record. */
export function AgentLifecycleFeedback(props: AgentLifecycleFeedbackProps) {
  const { owner, visible = true } = props
  const item = useAgentLifecycleNotice(owner)
  const loading = useObservedAppStore('lifecycle', visible, lifecycleScope, state => state.loading)
  const identity = lifecycleFeedbackOwnerKey(owner)
  const scope = `local:lifecycle:${identity}`
  const launch = 'regionId' in owner
  return <div className={launch ? (item ? 'agent-launch-notice' : 'service-disclosure-home') : 'agent-resume-notice'}>
    <SessionStatusDisclosure active={!launch} scope={scope} notices={item ? [item] : []} visible={visible} available={!loading || Boolean(item)}
      {...(launch ? {} : { compact: true, className: 'session-status-float', detailsTitle: 'Session recovery' })}
      actions={item ? <AgentLifecycleNoticeActions {...props} /> : null}>
      <ServiceWindowNotice notice={item?.notice ?? null} />
    </SessionStatusDisclosure>
  </div>
}
