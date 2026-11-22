import type { OpenHttpLink } from './AgentMarkdown.js'
import { ContentCopyButton } from './ContentCopyButton.js'
import { SemanticIcon } from '../theme/icons.js'
import { usePersonalLinkTitleReader } from '../platform.js'
import { useLinkTitlePreview } from '../lib/link-title-preview.js'
type LinkCardProps = { url: string; href: string; label: string; open: OpenHttpLink; visible?: boolean }
/** A reading projection of an already-classified link. It never acquires a page. */
export function ConversationLinkCard({ url, href, label, open, visible = true }: LinkCardProps) {
  const reader = usePersonalLinkTitleReader()
  const matching = visible && reader?.matches(url) ? reader : undefined
  const preview = useLinkTitlePreview(matching, Boolean(matching), url)
  const reading = preview.reading
  const observed = reading && 'title' in reading ? reading.title : undefined
  const target = new URL(url)
  const authored = Boolean(label.trim() && label.trim() !== href && label.trim() !== url)
  const title = observed ?? (authored ? label : target.host)
  const destination = authored ? url : label || href
  return <div className="md-link-card" data-reading-find-block>
    <button type="button" className="md-link md-link-card__open" title={url} aria-label={`Open ${title}`} onClick={event => open(url, {
      metaKey: event.metaKey, ctrlKey: event.ctrlKey, altKey: event.altKey, clientX: event.clientX, clientY: event.clientY
    })}>
      <span className="md-link-card__mark" aria-hidden="true"><SemanticIcon name="object.browser" size={18} /></span>
      <span className="md-link-card__text"><span className="md-link-card__title" data-reading-find-exclude={authored && !observed ? undefined : true}>{title}</span>
        <span className="md-link-card__destination" data-reading-find-boundary={authored && !observed ? true : undefined}>
          {observed && authored ? <><span data-reading-find-boundary>{label}</span><span data-reading-find-exclude> · </span>
            <span data-reading-find-boundary>{destination}</span></> : destination}
        </span></span>
      <SemanticIcon name="action.open-external" size={14} className="md-link-card__arrow" aria-hidden="true" />
    </button>
    <div className="md-link-card__footer" data-reading-find-boundary>
      <details className="md-link-card__address"><summary>Link address</summary><code>{url}</code></details>
      <ContentCopyButton text={url} identity={url} label="Copy link address" />
      {matching ? <div className="md-link-card__preview">
        <button type="button" className="small-button" onClick={reading && !('issue' in reading) ? preview.dismiss : () => preview.read(url)}>
          {reading && !('issue' in reading) ? 'Hide title' : reading ? 'Retry title' : 'Preview title'}
        </button>
        {reading && !('title' in reading) ? <span role="status">{'pending' in reading ? 'Reading title…' : reading.issue}</span> : null}
      </div> : null}
    </div>
  </div>
}
