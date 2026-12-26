import { shareModuleLoad } from '../connection/module-download'
import { createPortal } from 'react-dom'
import { NoticeDiagnostics } from '@agentmux/client-ui/components/Notice'
import { MobileHeaderMenu } from './MobileHeaderMenu'
import { Component, Suspense, useEffect, useState, type ComponentType, type ReactNode } from 'react'

import { useModuleRecovery } from '../connection/load-mobile-modules'
import { MobileNotice } from '../notices/MobileNotice'
import { useMobileWebReloadAction } from '../mobile-web/use-mobile-web-reload-action'

type LoadBoundaryProps = { target?: HTMLElement | null; active: boolean; label: string; onReturn(): void; children: ReactNode }
class LoadBoundary extends Component<LoadBoundaryProps, { failure: string | null }> {
  state = { failure: null as string | null }
  static getDerivedStateFromError(error: unknown) {
    return { failure: error instanceof Error ? error.message : String(error) }
  }
  render() {
    if (this.state.failure === null) return this.props.children
    const failure = <LoadFailure active={this.props.active} label={this.props.label} failure={this.state.failure} onReturn={this.props.onReturn} />
    return this.props.target ? createPortal(failure, this.props.target) : failure
  }
}

export function LoadFailure({ active, label, failure, onReturn, onRetry }: { active: boolean; label: string; failure: string; onReturn(): void; onRetry?: () => void }) {
  const { busy, issue, reload, cancel } = useMobileWebReloadAction(active)
  useModuleRecovery(active && !busy && !!onRetry, () => onRetry?.())
  return <section className="mobile-deferred-surface" role="status">
    <p>{label}暂时无法打开。可保全当前内容后重新打开网页。</p>
    {onRetry && <button type="button" className="mobile-text-button" disabled={busy} onClick={onRetry}>重试加载</button>}
    <button type="button" className="mobile-text-button" disabled={busy} onClick={() => { void reload() }}>{busy ? '正在保全…' : '保全并重新打开网页'}</button>
    <button type="button" className="mobile-text-button" onClick={() => { cancel(); onReturn() }}>返回</button>
    <NoticeDiagnostics summary="加载详情" text={failure} identity={label} copyLabel={`复制${label}加载诊断`} />
    {issue && <MobileNotice identity={[issue.message, issue.attempt]}>{issue.message}</MobileNotice>}
  </section>
}

/** Prepare a panel on first use, then retain its original mounted instance while hidden. */
/** `menu`: a top-level directory keeps the shell's menu in its header while its chunk loads. */
export function deferMobileSurface<P extends object>(label: string, load: () => Promise<{ default: ComponentType<P> }>, { menu = false }: { menu?: boolean } = {}) {
  let prepared: ComponentType<P> | undefined
  const prepare = shareModuleLoad(async () => {
    const module = await load()
    prepared = module.default
    return module
  })
  function DeferredMobileSurface({ loadWhen, onLoadReturn, loadingReturn = true, loadingLabel = label, fallbackTarget, ...props }: P & { loadWhen: boolean; onLoadReturn(): void; loadingReturn?: boolean; loadingLabel?: string; fallbackTarget?: HTMLElement | null }) {
    // A completed preload can mount synchronously inside the reload transaction.
    // Keep a failed import out of React.lazy's permanent rejection cache.
    const [Surface, setSurface] = useState(() => prepared)
    const [failure, setFailure] = useState<string | null>(null)
    const [visited, setVisited] = useState(loadWhen)
    if (loadWhen && !visited) setVisited(true)
    useEffect(() => {
      if (!visited || Surface || failure !== null) return
      let current = true
      void prepare().then(module => {
        if (current) setSurface(() => module.default)
      }, error => {
        if (current) setFailure(error instanceof Error ? error.message : String(error))
      })
      return () => { current = false }
    }, [visited, Surface, failure])
    if (!visited && !loadWhen) return null
    if (failure !== null) {
      const recovery = <LoadFailure active={loadWhen} label={label} failure={failure} onReturn={onLoadReturn} onRetry={() => setFailure(null)} />
      return fallbackTarget ? createPortal(recovery, fallbackTarget) : recovery
    }
    const loading = <section className="mobile-deferred-surface" role="status" aria-busy="true" aria-label={`正在加载 ${loadingLabel}`}>
        {menu && <header className="mobile-page-header mobile-deferred-header"><MobileHeaderMenu /><h1>{loadingLabel}</h1></header>}
        <span className="mobile-loading-label">正在加载 {loadingLabel}…</span>
        <div className="mobile-loading-skeleton" aria-hidden="true"><span /><span /><span /></div>
        {loadingReturn && <button type="button" className="mobile-text-button" onClick={onLoadReturn}>返回</button>}
      </section>
    if (!Surface) return fallbackTarget ? createPortal(loading, fallbackTarget) : loading
    return <LoadBoundary target={fallbackTarget ?? null} active={loadWhen} label={label} onReturn={onLoadReturn}>
      <Suspense fallback={fallbackTarget ? createPortal(loading, fallbackTarget) : loading}><Surface {...props as P} /></Suspense>
    </LoadBoundary>
  }
  return Object.assign(DeferredMobileSurface, { prepare })
}
