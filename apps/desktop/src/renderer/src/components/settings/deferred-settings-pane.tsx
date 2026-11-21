import { useLayoutEffect, type ComponentType } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { RendererSurfaceModule } from '@agentmux/core/control'
import { FullPageLoadingSurface } from '../FullPageLoadingSurface'
import { useDeferredSurface } from '../../hooks/useDeferredSurface'
import { desktopPresentationCommitted } from '../../lib/desktop-presentation'
import type { SettingsPaneProps } from './settings-catalog'

/** Register the lightweight descriptor now and acquire its editor on the first active visit. */
export function deferredSettingsPane(kind: RendererSurfaceModule, title: string, load: () => Promise<ComponentType<SettingsPaneProps>>) {
  return function DeferredSettingsPane(props: SettingsPaneProps) {
    const entry = useDeferredSurface(kind, props.active, load)
    useLayoutEffect(() => {
      if (entry) desktopPresentationCommitted()
    }, [entry])

    if (entry?.status === 'loaded') return <entry.Component {...props} />
    if (!props.active) return null
    const failed = entry?.status === 'failed'
    return <section data-settings-editor-state={failed ? 'failed' : 'loading'} style={{ height: '100%', minHeight: 320 }}>
      <FullPageLoadingSurface scope="region" phase={failed ? 'failed' : 'loading'}
        title={failed ? `Could not open ${title} settings` : `Opening ${title} settings`}
        detail={failed ? 'Other settings remain available.' : 'Saved settings are kept.'}
        {...(failed ? { details: { summary: 'Load details', content: presentError(entry.error) } } : {})}
        actions={<>
          {failed ? <Button variant="primary" onClick={entry.retry}>Try Again</Button> : null}
          <Button onClick={() => props.onNavigate('overview')}>Back to Overview</Button>
        </>} />
    </section>
  }
}
