import { useEffect, useMemo, useState } from 'react'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { useVisibleWork } from '@agentmux/client-ui/use-visible-work'
import type { AgentMuxBrowserTarget } from '@agentmux/core'
import { BROWSER_RECOVERY_PREVIEW_JPEG_PREFIX } from '../../../shared/browser-recovery-preview'
import { api } from '../lib/api'

/** A stored preview decorates only the visible original document. It never drives the page or the selection. */
export function ComposerBrowserPreview({ target }: { target: AgentMuxBrowserTarget }) {
  const { id, workspaceId, mode, profile, url, navigationId, navigation } = target
  const profileId = profile?.id ?? null
  const eligible = target.source === 'embedded' && target.status === 'ready' && !target.objectLink &&
    !!id && !!workspaceId && !!url && !!navigationId && (mode === 'normal' ? !!profileId : mode === 'private' && !profile) &&
    (!navigation || navigation.navigationId === navigationId && navigation.committedNavigationId === navigationId &&
      navigation.documentUrl === url && navigation.error === null)
  const { ref, visible } = useVisibleWork<HTMLSpanElement>(eligible)
  const source = useMemo(() => visible ? { id, workspaceId, mode, profileId, url, navigationId } : null,
    [visible, id, workspaceId, mode, profileId, url, navigationId])
  const [image, setImage] = useState<{ source: typeof source; src: string } | null>(null)
  useEffect(() => {
    setImage(null)
    if (!source) return
    let current = true
    void api.browser.getRecoveryPreview(source.id).then(result => {
      if (!current || result.status !== 'available') return
      const { scope, url, navigationId, image } = result.preview
      if (scope.browserId === source.id && scope.workspaceId === source.workspaceId && scope.mode === source.mode &&
          scope.profileId === source.profileId && url === source.url && navigationId === source.navigationId &&
          image.dataUrl.startsWith(BROWSER_RECOVERY_PREVIEW_JPEG_PREFIX)) setImage({ source, src: image.dataUrl })
    }).catch(() => { /* Optional artwork. Keep the Browser icon and the choice available. */ })
    return () => { current = false }
  }, [source])
  return <span ref={ref} className="composer-browser-preview" aria-hidden="true">
    {source && image?.source === source
      ? <img src={image.src} alt="" title="Last viewed preview" draggable={false} onError={() => setImage(null)} />
      : <SemanticIcon name="object.browser" size={15} />}
  </span>
}
