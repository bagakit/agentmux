import { useMemo } from 'react'
import { useContentCopyAction } from '../lib/use-content-copy-action.js'
import { useMarkdownCopyText, useConversationToolLabels } from '../platform.js'
import { SemanticIcon } from '../theme/icons.js'

/** Copy original content through the host; feedback belongs to this source and attempt. */
export function ContentCopyButton({ text, identity, label, actionLabel, title, className = '', onCopyError, resetAfterMs }: {
  text: string | (() => Promise<string>)
  identity: unknown
  label: string
  actionLabel?: string
  title?: string
  className?: string
  onCopyError?: ((error: unknown) => void) | undefined
  resetAfterMs?: number
}) {
  const copyText = useMarkdownCopyText()
  const labels = useConversationToolLabels()
  const identityScope = useMemo(() => ({}), [text, identity])
  const copy = useContentCopyAction(identityScope, copyText, true, resetAfterMs)
  const copyState = copy.state
  if (!copyText) return null
  return <button type="button" className={`content-copy ${className}`} data-copy-state={copyState} aria-label={label} title={title} aria-disabled={copyState === 'copying' || undefined} aria-busy={copyState === 'copying' || undefined} onClick={() => { void copy.copy(text, onCopyError) }}>
    <SemanticIcon name={copyState === 'copied' ? 'action.confirm' : copyState === 'failed' ? 'status.failed' : 'action.copy'} size={13} aria-hidden="true" />
    <span role="status" aria-live="polite">{copyState === 'copying' ? labels.copying : copyState === 'copied' ? labels.copied : copyState === 'failed' ? labels.retryCopy : actionLabel ?? labels.copy}</span>
  </button>
}
