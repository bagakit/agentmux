import { Button } from '@agentmux/client-ui/components/Button'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import type { AgentMuxHostExecutorDescriptor } from '@agentmux/core/executor-contract'
import { hostChecksExecutorAtLaunch } from '../lib/executors'

export function SourceAvailability({ executor, device, checking, alternatives, onCheck }: {
  executor: AgentMuxHostExecutorDescriptor
  device: string | undefined
  checking: boolean
  alternatives: boolean
  onCheck(): void
}) {
  const { label, availability, cause } = executor
  if (!checking && (availability === 'available' || hostChecksExecutorAtLaunch(executor))) return null
  const where = device || 'the Agent device'
  const missing = availability === 'missing' && !executor.rotation
  const message = missing
    ? checking ? `Checking ${label} again on ${where}…` : cause?.code === 'EXECUTABLE_NOT_FOUND' ? `${where} couldn’t find the command for ${label}.` : `${where} can’t run the command for ${label}.`
    : availability === 'missing' && !checking ? `Base executable for ${label} unavailable on ${where}. Launch profiles may override it.`
    : checking ? `Checking ${label} on ${where}…` : `Couldn’t verify ${label} on ${where}.`
  return <div className="source-availability" data-missing={missing || undefined}>
    <SemanticIcon name={checking ? 'status.loading' : 'status.warning'} animation={checking ? 'spin' : 'none'} size={14} aria-hidden="true" />
    <div role="status"><strong>{message}</strong>
      {missing ? <p>{checking ? 'The last check found no usable command.' : alternatives
        ? 'Choose another Agent or fix the command path.' : 'Fix the command path on that device, then check again.'}</p>
        : !checking ? <p>You can still try launching this configuration.</p> : null}
      {!checking && cause ? <details><summary>Check details</summary>{cause.message}</details> : null}
    </div>
    {!checking ? <Button type="button" onClick={onCheck}>Check again</Button> : null}
  </div>
}
