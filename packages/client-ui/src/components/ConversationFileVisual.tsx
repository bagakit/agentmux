import { useState, type ReactNode } from 'react'
import { isConversationBitmap } from '../lib/conversation-files.js'
import { useVisibleWork } from '../lib/use-visible-work.js'
import { fileTypeIconId, SemanticIcon } from '../theme/icons.js'

/** The host owns the exact source, its byte budget and its lifetime. A name never grants a read. */
export type RenderFileThumbnail = (path: string, image: (src: string) => ReactNode) => ReactNode

function Thumbnail({ src, alt = '', onSize }: {
  src: string; alt?: string; onSize?: ((width: number, height: number) => void) | undefined
}) {
  const [loaded, setLoaded] = useState(false)
  return <img src={src} alt={alt} draggable={false} decoding="async" data-loaded={loaded}
    onLoad={({ currentTarget }) => {
      setLoaded(true)
      if (currentTarget.naturalWidth && currentTarget.naturalHeight) onSize?.(currentTarget.naturalWidth, currentTarget.naturalHeight)
    }} onError={() => setLoaded(false)} />
}

export function VisibleFileImage({ path, render, children, alt, active = true }: {
  path: string; render: RenderFileThumbnail; children: ReactNode; alt?: string; active?: boolean
}) {
  const { ref, visible } = useVisibleWork<HTMLSpanElement>(active)
  // Keep only intrinsic geometry when the viewport releases the bitmap. Scrolling
  // a tall image out of sight must not collapse the text the user is reading.
  const [size, setSize] = useState<{ path: string; width: number; ratio: number }>()
  const measure = alt === undefined ? undefined : (width: number, height: number) => setSize({ path, width, ratio: width / height })
  const dimensions = size?.path === path ? {
    width: `min(${size.width}px, calc(var(--reply-image-limit) * ${size.ratio}))`, aspectRatio: size.ratio
  } : undefined
  return <span ref={ref} style={dimensions} aria-hidden={alt === undefined || undefined} className={alt === undefined ? 'conversation-file-visual' : 'md-workspace-image'}>
    {children}
    {visible && render(path, src => <Thumbnail key={src} src={src} alt={alt ?? ''} onSize={measure} />)}
  </span>
}

/** Static files never mount an observer. The icon stays in place until a real bitmap loads. */
export function ConversationFileVisual({ name, path, renderThumbnail }: {
  name: string | undefined
  path?: string
  renderThumbnail?: RenderFileThumbnail | undefined
}) {
  const icon = <SemanticIcon name={fileTypeIconId(name)} size={21} />
  return path && renderThumbnail && isConversationBitmap(path)
    ? <VisibleFileImage path={path} render={renderThumbnail}>{icon}</VisibleFileImage>
    : <span aria-hidden="true" className="conversation-file-visual">{icon}</span>
}
