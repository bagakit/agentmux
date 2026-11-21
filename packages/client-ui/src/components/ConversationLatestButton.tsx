import type { ComponentProps } from 'react'
import { SemanticIcon } from '../theme/semantic-icon.js'
import '../styles/conversation-latest.css'

export function ConversationLatestButton({ className = '', label = '滚动到最新', title = label, ...button }:
  Omit<ComponentProps<'button'>, 'children' | 'type' | 'onMouseDown'> & { label?: string }) {
  return <button {...button} type="button" className={`conversation-latest-button ${className}`}
    data-message-tool-control="jump-to-latest" title={title} aria-label={label} onMouseDown={event => event.preventDefault()}>
    <SemanticIcon name="action.current" size={12} aria-hidden="true" />{label}
  </button>
}
