import type { ReactNode } from 'react'
import type { UserContextParamsMap } from '@agentmux/core'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { ContentCopyIntentContext, useContentCopyAction } from '@agentmux/client-ui/use-content-copy-action'
import { api } from '../../lib/api'
import { copyTextToClipboard } from '../../lib/clipboard-copy'
import './CopyContextLink.css'

export function useCopyContextLink({ source, message }: UserContextParamsMap['context.link'], resetAfterMs?: number) {
  const identity = JSON.stringify([source.adapterId, source.accountId, source.channelId, message?.sequence, message?.id])
  const copy = useContentCopyAction(identity, copyTextToClipboard, true, resetAfterMs)
  const label = message ? 'Copy message link' : 'Copy conversation link'
  const scope = 'Opens only in the original personal archive. No access is granted.'
  const busy = copy.state === 'copying'
  const status = busy ? 'Preparing link…' : copy.state === 'copied' ? 'Link copied' :
    copy.state === 'failed' ? 'Could not copy link. ' + presentError(copy.error) + ' Try again.' : ''
  function prepare() {
    return api.userContext.call('context.link', { source, ...(message && { message }) }).then(result => result.url)
  }
  return { ...copy, label, scope, busy, status, copy: () => void copy.copy(prepare) }
}

export function CopyContextLink({ children, ...address }: UserContextParamsMap['context.link'] & {
  children?: ReactNode
}) {
  const copy = useCopyContextLink(address)
  const { label, scope, busy, status } = copy
  return <>
    {children && <ContentCopyIntentContext.Provider value={copy.cancelPreparation}>{children}</ContentCopyIntentContext.Provider>}
    <button type="button" className="content-copy hi-copy-link" data-copy-state={copy.state}
      aria-label={label} aria-description={scope} title={(status || label) + ' · ' + scope}
      aria-disabled={busy || undefined} aria-busy={busy || undefined} onClick={copy.copy}>
      <SemanticIcon name={busy ? 'status.loading' : copy.state === 'copied' ? 'action.confirm' :
        copy.state === 'failed' ? 'status.failed' : 'object.link'} size={14} aria-hidden="true" />
      <span role="status">{status}</span>
    </button>
  </>
}
