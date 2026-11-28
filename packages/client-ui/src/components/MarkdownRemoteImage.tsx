import { useState } from 'react'
import { semanticIconComponent } from '../theme/icons.js'
import { parseHttpLinkUrl } from '../lib/link-url.js'

const ImageReferenceIcon = semanticIconComponent('object.image')

export function MarkdownRemoteImage({ href, alt }: { href: string; alt: string }) {
  const url = parseHttpLinkUrl(href)
  return <RemoteImage key={href} href={href} url={url?.startsWith('https:') ? url : null} alt={alt} />
}

function RemoteImage({ href, url, alt }: { href: string; url: string | null; alt: string }) {
  const [state, setState] = useState<'pending' | 'loaded' | 'failed'>(url ? 'pending' : 'failed')
  const loaded = state === 'loaded'
  // A lazy image can stay pending indefinitely. Keep the alternative visible until the image loads.
  return <>
    {url && state !== 'failed' && <img className="md-remote-image" src={url} alt={alt} title={alt || undefined}
      data-markdown-remote-image={loaded ? state : undefined} aria-hidden={loaded ? undefined : true}
      loading="lazy" decoding="async" referrerPolicy="no-referrer" draggable={false}
      onLoad={() => setState('loaded')} onError={() => setState('failed')} />}
    {!loaded && <span className="md-image-attachment md-image-attachment--unavailable" title={href} data-markdown-remote-image={state}>
      <ImageReferenceIcon size={14} /> {alt || href}</span>}
  </>
}
