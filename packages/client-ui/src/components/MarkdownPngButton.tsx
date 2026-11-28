import { SemanticIcon } from '../theme/icons.js'
import type { ClientUiPlatform, MarkdownPngBlock } from '../platform.js'

export function MarkdownPngButton({ kind, block, onExport }: {
  kind: MarkdownPngBlock['kind']
  block(): MarkdownPngBlock
  onExport: NonNullable<ClientUiPlatform['previewMarkdownPng']>
}) {
  const label = `Export ${kind === 'mermaid' ? 'diagram' : kind} as PNG`
  return <button type="button" className="content-copy md-png-action" data-reading-find-exclude aria-label={label} title={label}
    onClick={event => onExport({ block: block(), trigger: event.currentTarget })}>
    <SemanticIcon name="action.download" size={14} aria-hidden="true" />
  </button>
}
