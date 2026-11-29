import { useLayoutEffect, type ComponentProps } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { BrowserPane } from './BrowserPane'
import { StableWorkbenchView } from './StableWorkbenchView'
import { SurveyOpeningPage } from './SurveyOpeningPage'
import { SurfaceState } from './SurfaceState'
import { useDeferredSurface } from '../hooks/useDeferredSurface'
import { browserPresentationConsumed } from '../lib/browser-presentation-selection'
import { desktopPresentationCommitted } from '../lib/desktop-presentation'

const loadBrowserPane = () => import('./BrowserPane').then(module => module.BrowserPane)

/** Saved placement can exist before this Region needs the interactive Browser pane. */
export function BrowserRegionContent(props: ComponentProps<typeof BrowserPane>) {
  const consumed = browserPresentationConsumed(props.visible, props.presentations)
  const { nativeOwnerDeferred, nativeOwnerReleased, nativeOwnerUnavailable } = props.tab
  const cold = !nativeOwnerUnavailable && (nativeOwnerDeferred === true || nativeOwnerReleased === true)
  const entry = useDeferredSurface('browser', consumed || !cold, loadBrowserPane)
  useLayoutEffect(() => {
    if (entry) desktopPresentationCommitted()
  }, [entry])

  if (entry?.status === 'loaded') return <entry.Component {...props} />
  if (!consumed) return null
  const notice = <SurfaceState data-browser-module-pending="" role={entry?.status === 'failed' ? 'alert' : 'status'}
      title={entry?.status === 'failed' ? 'Could not open browser controls' : 'Opening browser controls'}
      description={entry?.status === 'failed' ? presentError(entry.error) : undefined}
      actions={entry?.status === 'failed' ? <Button type="button" onClick={entry.retry}>Try Again</Button> : undefined} />
  const forSurface = (surface: typeof props.regionSplitSurface) => surface === 'survey' && !entry
    ? <SurveyOpeningPage opening={props.tab} modulePending /> : notice
  return <>
    {props.visible ? forSurface(props.primaryStage?.target.surface ?? props.regionSplitSurface) : null}
    {props.presentations?.map(presentation => {
      if (!presentation.visible || props.visible && presentation.occurrence.presentationId === props.primaryStage?.occurrence.presentationId) return null
      const pending = forSurface(presentation.target.surface)
      return <StableWorkbenchView key={presentation.occurrence.presentationId}
        kind="region" homeId={`${presentation.stageHostId}:parked`} targetId={presentation.stageHostId}
        reference={presentation.occurrence.location} active={presentation.active} visible
        retainedRegionId={presentation.occurrence.location.regionId}>
        {props.renderPresentationFrame?.(pending, presentation.target) ?? pending}
      </StableWorkbenchView>
    })}
  </>
}
