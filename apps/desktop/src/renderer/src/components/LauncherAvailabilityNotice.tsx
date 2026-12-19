import { Button } from '@agentmux/client-ui/components/Button'
import { executorNeedsAvailabilityRetry, type ExecutorChoice } from '../lib/executors'
import { ServiceWindowNotice } from './ServiceWindowNotice'

export function LauncherAvailabilityNotice({ executor, checking, retrying, onCheck }: {
  executor: ExecutorChoice | undefined
  checking: boolean
  retrying: boolean
  onCheck(): void
}) {
  if (!executor) return null
  const { detection } = executor
  if (detection?.state === 'base-missing') return <ServiceWindowNotice notice={{ kind: 'indeterminate', notice: {
    step: 'Base executable unavailable', mode: `${executor.label} has launch profiles. The base check does not cover their overrides.`,
    restore: 'You can still launch or check the base command again.'
  } }} actions={<Button onClick={onCheck}>Check again</Button>} />
  if (!executorNeedsAvailabilityRetry(executor)) return null
  const failed = detection?.state === 'error' || Boolean(detection?.detail)
  const step = checking ? 'Checking Agent availability' : failed ? 'Agent check needs attention' : 'Agent availability has not been checked'
  const mode = `${executor.label} remains available to launch.${detection?.detail ? ` ${detection.detail}` : ''}`
  const restore = checking ? 'Checking this host. You can keep writing or launch now.'
    : retrying ? 'Rechecking automatically. You can keep writing or check again now.'
      : 'Check again to refresh this host. Your draft and launch options are kept.'
  return <ServiceWindowNotice notice={{ kind: 'indeterminate', notice: { step, mode, restore } }}
    summary={{ step, mode: `${executor.label} is configured. Launch remains available.`, restore }}
    actions={<Button type="button" disabled={checking} onClick={onCheck}>
      {checking ? 'Checking…' : 'Check again'}
    </Button>} />
}
