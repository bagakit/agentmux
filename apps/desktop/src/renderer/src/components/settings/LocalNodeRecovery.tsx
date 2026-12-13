import { NoticeDiagnostics } from '@agentmux/client-ui/components/Notice'
import { Button } from '@agentmux/client-ui/components/Button'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import type { useLocalRuntimeRecovery } from '../../lib/use-local-runtime-recovery'

export function LocalNodeRecoveryDot() {
  return <i className="settings-node-recovery-dot" role="img" aria-label="This Mac’s Node needs attention" />
}

export function LocalNodeRecovery({ recovery }: { recovery: ReturnType<typeof useLocalRuntimeRecovery> }) {
  const { issue } = recovery
  if (!issue) return null
  return <section className="local-node-recovery" aria-label="This Mac’s Node recovery" data-local-node-recovery={issue.state}>
    <SemanticIcon name="object.node" size={19} aria-hidden="true" />
    <div className="local-node-recovery__body">
      <div role="status">
        <h3>Reconnect this Mac’s Node</h3>
        <p>{recovery.guidance}</p>
      </div>
      <div className="local-node-recovery__actions" aria-busy={recovery.restoring}>
        <Button variant="primary" onClick={recovery.retry} disabled={recovery.restoring}>
          {recovery.action ? 'Reconnecting…' : 'Reconnect'}
        </Button>
      </div>
      {recovery.failure ? <p role="alert">Couldn’t complete the recovery check. Try again.</p> : null}
      <NoticeDiagnostics text={recovery.diagnostic} summary="Technical details" actionLabel="Copy diagnostics" />
    </div>
  </section>
}
