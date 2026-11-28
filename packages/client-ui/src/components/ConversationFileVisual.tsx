import { useState, type ReactNode } from 'react'
import { isConversationBitmap } from '../lib/conversation-files.js'
import { useVisibleWork } from '../lib/use-visible-work.js'
import { fileTypeIconId, SemanticIcon } from '../theme/icons.js'

/** The host owns the exact source, its byte budget and its lifetime. A name never grants a read. */
export type RenderFileThumbnail = (path: string, image: (src: string) => ReactNode) => ReactNode

function Thumbnail({ src }: { src: string }) {
  const [loaded, setLoaded] = useState(false)
  return <img src={src} alt="" draggable={false} decoding="async" data-loaded={loaded}
    onLoad={() => setLoaded(true)} onError={() => setLoaded(false)} />
}

function VisibleImage({ path, render, children }: { path: string; render: RenderFileThumbnail; children: ReactNode }) {
  const { ref, visible } = useVisibleWork<HTMLSpanElement>()
  return <span ref={ref} aria-hidden="true" className="conversation-file-visual">
    {children}
    {visible && render(path, src => <Thumbnail key={src} src={src} />)}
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
    ? <VisibleImage path={path} render={renderThumbnail}>{icon}</VisibleImage>
    : <span aria-hidden="true" className="conversation-file-visual">{icon}</span>
}
