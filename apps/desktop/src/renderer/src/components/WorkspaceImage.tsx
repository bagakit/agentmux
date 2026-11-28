import type { WorkspaceFilePreviewReadOptions } from '../../../shared/workspace-file-preview'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { OpenWorkspaceFile } from '@agentmux/client-ui/components/AgentMarkdown'
import { sessionFileResourcePath, type SessionProjectFileContext } from '../lib/session-project-file-context'
import { usePreviewObjectUrl, useWorkspaceFilePreview } from '../lib/use-workspace-file-preview'

/** Local Markdown image bytes use the same Main authority and resource fence as file media. */
export function WorkspaceImage({ workspaceId, path, alt, openFile, linked = false, expectedResource, title }: {
  workspaceId: string; path: string; alt: string; openFile: () => void; linked?: boolean; title?: string; expectedResource?: WorkspaceFilePreviewReadOptions['expectedResource']
}) {
  const element = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  const [height, setHeight] = useState(linked ? 24 : 160)
  useEffect(() => {
    const target = element.current
    if (!target) return
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return }
    const observer = new IntersectionObserver(entries => setVisible(entries.some(entry => entry.isIntersecting)), { rootMargin: '160px 0px' })
    observer.observe(target)
    return () => observer.disconnect()
  }, [])
  const { preview, failure, reload } = useWorkspaceFilePreview(workspaceId, path, visible, expectedResource)
  const url = usePreviewObjectUrl(preview?.kind === 'image' ? preview : null)
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const unavailable = failure || preview && preview.kind !== 'image' || url && failedUrl === url
  return <span ref={element} className="file-markdown-image" style={{ minHeight: height }}>
    {unavailable ? <span className="file-markdown-image__failure" role="status">
      <span>{alt || path}: {failure?.message ?? 'Image could not be decoded.'}</span>
      {!linked ? <><button className="small-button" onClick={() => { setFailedUrl(null); reload() }}>Retry</button>
      <button className="small-button" onClick={openFile}>Open file</button></> : null}
    </span> : url ? <img src={url} alt={alt} title={title ?? path} onLoad={event => setHeight(event.currentTarget.getBoundingClientRect().height)} onError={() => setFailedUrl(url)} />
      : visible ? <span className="file-markdown-image__loading" role="status">Loading {alt || path}…</span> : null}
  </span>
}

/** Keep the same origin for the file row and its click, even when a Session is displayed elsewhere. */
export function withSessionFileThumbnails(open: OpenWorkspaceFile, context: SessionProjectFileContext): OpenWorkspaceFile {
  const { workspaceId, placement } = context
  if (context.kind !== 'session' || !workspaceId || !placement) return open
  const { hostId, path: workspacePath } = placement.resource
  const renderThumbnail: NonNullable<OpenWorkspaceFile['renderThumbnail']> = (path, image) =>
    <WorkspaceThumbnail workspaceId={workspaceId} path={sessionFileResourcePath(context, path)}
      expectedResource={{ hostId, workspacePath }} image={image} />
  return Object.assign(open, { renderThumbnail })
}

function WorkspaceThumbnail({ workspaceId, path, expectedResource, image }: {
  workspaceId: string; path: string; expectedResource: NonNullable<WorkspaceFilePreviewReadOptions['expectedResource']>
  image: (src: string) => ReactNode
}) {
  const { preview } = useWorkspaceFilePreview(workspaceId, path, true, expectedResource, 'thumbnail')
  const url = usePreviewObjectUrl(preview?.kind === 'image' ? preview : null)
  return url ? image(url) : null
}
