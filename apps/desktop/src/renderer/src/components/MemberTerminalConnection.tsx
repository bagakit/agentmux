import { Button } from '@agentmux/client-ui/components/Button'
import type { SessionSnapshot } from '../../../shared/contracts'
import { FullPageLoadingSurface } from './FullPageLoadingSurface'

/** Only an attachment failure parks this terminal. The other readers can
 * describe the last request, but cannot prove that it is still pending. */
export function MemberTerminalConnection({ visible, session, error, updates, snapshot, reconnect }: {
  visible: boolean
  session: SessionSnapshot | undefined
  error: string | undefined
  updates: string | undefined
  snapshot: string | undefined
  reconnect(): void
}) {
  const agent = session?.kind === 'agent' ? session : undefined
  const request = agent?.pendingInteraction
  const permission = request?.kind === 'permission' ? request.title : undefined
  const reason = agent?.interactionResponseUnavailableReason
  return <FullPageLoadingSurface scope="region" visible={visible} phase={error ? 'parked' : 'recovering'}
    title={error ? 'Can’t connect to the terminal' : 'Connecting to the terminal'}
    description={permission ? <>Last permission request · <strong>{permission}</strong></> : undefined}
    detail={permission ? 'Check the command in the original terminal before deciding. A chat message won’t answer this request.'
      : 'Your Agent and draft are kept. Reconnecting opens the same terminal without resending messages.'}
    actions={error ? <Button type="button" variant="primary" onClick={reconnect}>Reconnect terminal</Button> : undefined}
    {...(error || updates || snapshot || reason ? { details: { summary: 'Connection details', content: <>
      {error && <p>{error}</p>}
      {reason && <p>{reason}</p>}
      {updates && updates !== error && <p>Live updates · {updates}</p>}
      {snapshot && snapshot !== updates && snapshot !== error && <p>Agent status · {snapshot}</p>}
    </> } } : {})} />
}
