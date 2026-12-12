import { HumanContextLauncher } from './human-context/HumanContextLauncher'
import { HostBadge } from './HostBadge'
import { hostIdentityProjection } from '../lib/region-execution-host'
import { type CSSProperties, createContext, useContext, useEffect, useRef, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useAppStore } from '../store'
import { SurfaceWindowMenu } from './KnowledgeSurfaceWindow'
import { isWorkbenchSurfaceDetached } from '../lib/workbench-window-registry'
import { presentKnowledgeSurface } from '../lib/knowledge-surface-navigation'
import { FocusNavigationButton } from './FocusNavigationButton'
import { SettingsNavigation } from './SettingsNavigation'
import { FocusNavigationPreview } from './FocusNavigationPreview'
import { SURFACE_NAVIGATION_PLUGINS } from './SurfaceNavigation'
import { desktopSurface } from '../lib/desktop-focus-navigation'
import { trustedRendererEventTimestamp } from '../lib/renderer-event-clock'
import { surfaceSwitchObservation } from '../lib/surface-switch-observation'
import { OVERLAY_LAYER_BANDS, WindowOverlayPortal } from './WindowOverlayHost'
import { useWorkbenchDocument } from '../lib/workbench-document'
import { usePathDisplay } from '../hooks/usePathDisplay'

const ThemeLayoutSidebarProjectsIcon = semanticIconComponent('layout.sidebar-projects')
const ThemeObjectLauncherIcon = semanticIconComponent('object.launcher')
const ThemeObjectSettingsIcon = semanticIconComponent('object.settings')


// 顶行 chrome 的单一实现：Board/欢迎页 topbar 与 workbench 顶行（root tabbar / chromeline）
// 共用同一套组件，消除双路径漂移。组件直接从 store 读取，不做 prop drilling。

// A compact window changes presentation only; the original wide-window preferences stay durable.
export function useWindowSidebarLayout(compact: boolean, narrowWindow = compact) {
  const preferredProjects = useAppStore(state => state.projectRailOpen)
  const preferredTools = useAppStore(state => state.toolsOpen)
  const toggleProjects = useAppStore(state => state.toggleProjectRail)
  const toggleTools = useAppStore(state => state.toggleTools)
  const [compactChoice, setCompactChoice] = useState<'projects' | 'tools' | null | undefined>(undefined)
  const choice = compactChoice === undefined ? preferredTools ? 'tools' : preferredProjects ? 'projects' : null : compactChoice
  const projectRailOpen = compact ? choice === 'projects' : preferredProjects
  const toolsOpen = compact ? choice === 'tools' : preferredTools
  return { projectRailOpen, toolsOpen,
    toggleProjectRail: () => compact ? setCompactChoice(projectRailOpen ? null : 'projects') : toggleProjects(),
    toggleTools: () => compact ? setCompactChoice(toolsOpen ? null : 'tools') : toggleTools(),
    revealTools: () => {
      // The action can return to a workspace from Settings on another surface.
      if (narrowWindow) setCompactChoice('tools')
      else if (!useAppStore.getState().toolsOpen) toggleTools()
    } }
}
export const WindowSidebarLayoutContext = createContext<(Partial<ReturnType<typeof useWindowSidebarLayout>> & {
  chromeInFrame?: boolean
  spaceToolsAvailable?: boolean
}) | null>(null)

function useSurfaceIdentity() {
  const config = useAppStore((state) => state.config)
  const activeWorkspaceId = useAppStore((state) => state.activeWorkspaceId)
  const mainSurface = useAppStore((state) => state.mainSurface)
  const workspace = config?.workspaces.find((item) => item.id === activeWorkspaceId)
  return { mainSurface, workspace }
}

export function TopRowLeadingChrome() {
  const preferredProjects = useAppStore((state) => state.projectRailOpen)
  const preferredTools = useAppStore((state) => state.toolsOpen)
  const sidebars = useContext(WindowSidebarLayoutContext)
  const projectRailOpen = sidebars?.projectRailOpen ?? preferredProjects
  const toolsOpen = sidebars?.toolsOpen ?? preferredTools
  const { mainSurface, workspace } = useSurfaceIdentity()
  const focusView = useAppStore(state => state.focusView)
  const focusMap = mainSurface === 'agents' && focusView === 'map'
  const toolDockOwnsChrome = !projectRailOpen
    && toolsOpen
    && sidebars?.spaceToolsAvailable !== false
    && mainSurface === 'workbench' && Boolean(workspace)
  const chromeOwnedOutsideMain = !focusMap && (projectRailOpen || toolDockOwnsChrome || sidebars?.chromeInFrame === true)
  const globalSurfaceNeedsTrafficLightInset = focusMap || (mainSurface === 'agents' || mainSurface === 'board' || mainSurface === 'survey' || mainSurface === 'recall') && chromeOwnedOutsideMain
  return (
    <div
      className={`top-row-leading-chrome ${chromeOwnedOutsideMain ? '' : 'top-row-leading-chrome--compact'}${globalSurfaceNeedsTrafficLightInset ? ' top-row-leading-chrome--global-inset' : ''}`}
    >
      {focusMap || chromeOwnedOutsideMain ? null : <SidebarToggleChrome />}
      <TopBreadcrumb />
    </div>
  )
}

export function SidebarToggleChrome() {
  return (
    <div className="sidebar-toggle-chrome" role="group" aria-label="Window sidebars">
      <ProjectRailToggle />
      <ToolsToggle />
    </div>
  )
}

function ProjectRailToggle() {
  const mainSurface = useAppStore(state => state.mainSurface)
  const focusView = useAppStore(state => state.focusView)
  const preferredProjects = useAppStore((state) => state.projectRailOpen)
  const originalToggle = useAppStore((state) => state.toggleProjectRail)
  const sidebars = useContext(WindowSidebarLayoutContext)
  const projectRailOpen = sidebars?.projectRailOpen ?? preferredProjects
  const toggleProjectRail = sidebars?.toggleProjectRail ?? originalToggle
  if (mainSurface === 'agents' && focusView === 'map') return null
  const label = `${projectRailOpen ? 'Hide' : 'Show'} projects sidebar`
  return (
    <button
      className={`icon-button sidebar-toggle-button ${projectRailOpen ? 'sidebar-toggle-button--active' : ''}`}
      aria-label={label}
      aria-expanded={projectRailOpen}
      title={label}
      data-project-rail-toggle
      onClick={toggleProjectRail}
    >
      <ThemeLayoutSidebarProjectsIcon size={15} />
    </button>
  )
}

export function ToolsToggle() {
  const mainSurface = useAppStore((state) => state.mainSurface)
  const preferredTools = useAppStore((state) => state.toolsOpen)
  const originalToggle = useAppStore((state) => state.toggleTools)
  const sidebars = useContext(WindowSidebarLayoutContext)
  const toolsOpen = sidebars?.toolsOpen ?? preferredTools
  const toggleTools = sidebars?.toggleTools ?? originalToggle
  const config = useAppStore((state) => state.config)
  const activeWorkspaceId = useAppStore((state) => state.activeWorkspaceId)
  // Only Workbench owns this dock; other surfaces keep its preference for the return.
  if (mainSurface !== 'workbench' || sidebars?.spaceToolsAvailable === false) return null
  const toolsAvailable = mainSurface === 'workbench' && Boolean(config?.workspaces.find((item) => item.id === activeWorkspaceId))
  const scope = 'Space'
  return (
    <button
      className={`icon-button sidebar-toggle-button ${toolsOpen ? 'sidebar-toggle-button--active' : ''}`}
      aria-label={`${toolsOpen ? 'Hide' : 'Show'} ${scope} tools`}
      title={`${toolsOpen ? 'Hide' : 'Show'} ${scope} tools`}
      aria-pressed={toolsOpen}
      data-surface-tools-toggle
      disabled={!toolsAvailable}
      onClick={toggleTools}
    >
      <ThemeObjectLauncherIcon size={15} />
    </button>
  )
}

// 身份归属（Identity Ownership）：面包屑只画「主区工作上下文」，且不与左侧
// Projects 列表重复——项目名已在 sidebar 高亮，workbench 顶行因此只画 branch
// （sidebar 不显示 branch，是唯一未重复的 within-project 上下文）。绝对路径只进
// title tooltip，永不平铺。host-pill 仅在非 local 时出现。
export function TopBreadcrumb() {
  const { mainSurface, workspace } = useSurfaceIdentity()
  const hosts = useAppStore(state => state.config?.hosts)
  const displayPath = usePathDisplay()
  const hostId = workspace?.hostId
  if (mainSurface === 'agents') {
    return <div className="breadcrumbs"><strong>Focus</strong></div>
  }
  if (mainSurface === 'recall') return <div className="breadcrumbs"><strong>Recall</strong></div>
  if (mainSurface === 'survey') {
    return <div className="breadcrumbs"><strong>Survey</strong></div>
  }
  if (mainSurface === 'board') {
    return <div className="breadcrumbs"><strong>Goals</strong></div>
  }
  // workbench 顶行不画项目名（已在左侧 Projects 列表高亮，画了就是重复）。
  // 只在有 branch（sidebar 未展示的 within-project 上下文）或非 local host 时
  // 才渲染，否则整条面包屑连同占位一起消失，Tab 直接贴着 ToolsToggle。
  const branch = workspace?.branch
  const remoteHost = hostId && hostId !== 'local' ? hostId : null
  if (!branch && !remoteHost) return null
  return (
    <div className="breadcrumbs">
      {branch ? (
        <strong title={workspace ? displayPath(workspace.path, workspace.hostId) : undefined}>{branch}</strong>
      ) : null}
      {remoteHost ? (
        <HostBadge context="Host" className="host-pill" host={hostIdentityProjection(remoteHost, hosts?.find(host => host.id === remoteHost))} />
      ) : null}
    </div>
  )
}

export function SurfaceSwitch({ settingsOpen = false, onCloseSettings }: {
  settingsOpen?: boolean
  onCloseSettings?: () => void
}) {
  const settings = useContext(SettingsNavigation)!
  const document = useWorkbenchDocument()
  const mainSurface = useAppStore((state) => state.mainSurface)
  const setMainSurface = useAppStore((state) => state.setMainSurface)
  const [tooltip, setTooltip] = useState<{ id: string; left: number; top: number } | null>(null)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pointerFocus = useRef<HTMLElement | null>(null)
  const cancelHover = () => {
    if (hoverTimer.current !== null) clearTimeout(hoverTimer.current)
    hoverTimer.current = null
  }
  useEffect(() => cancelHover, [])
  // Window-level host [data-overlay-host] adapter (WindowOverlayPortal wraps createPortal into host):
  const showTooltip = (id: string, target: HTMLElement) => {
    if (document.visibilityState === 'hidden') return
    const rect = target.getBoundingClientRect()
    setTooltip({ id, left: rect.left, top: rect.top - 8 })
  }
  const hideTooltip = (id: string) => {
    cancelHover()
    setTooltip((current) => current?.id === id ? null : current)
  }
  useEffect(() => {
    const dismiss = () => { cancelHover(); pointerFocus.current = null; setTooltip(null) }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismiss()
    }
    const onBlur = dismiss
    const onVisibility = () => { if (document.visibilityState === 'hidden') dismiss() }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', onBlur)
    }
  }, [document])
  const activePlugin = tooltip
    ? SURFACE_NAVIGATION_PLUGINS.find((plugin) => plugin.id === tooltip.id)
    : null
  const renderTooltip = (plugin: typeof SURFACE_NAVIGATION_PLUGINS[number]) => (
    <div
      id={`surface-navigation-tooltip-${plugin.id}`}
      className="surface-navigation__tooltip"
      role="tooltip"
      data-state="open"
      data-overlay-layer="tooltip"
      data-focus-tooltip={plugin.id === 'focus' ? 'true' : undefined}
      style={{ '--navigation-anchor': `${tooltip?.left ?? 0}px`, top: `${tooltip?.top ?? 0}px` } as CSSProperties}
    >
      {plugin.id === 'focus' ? <FocusNavigationPreview /> : <><strong>{plugin.label}</strong><small>{plugin.tooltip}</small></>}
    </div>
  )
  const renderPlugin = (plugin: typeof SURFACE_NAVIGATION_PLUGINS[number]) => {
    if (plugin.kind === 'launcher') {
      return (
        <WindowOverlayPortal key={plugin.id} layer={OVERLAY_LAYER_BANDS.windowChrome}>
        <div
          className="surface-navigation__slot surface-navigation__slot--launcher"
        >
          {plugin.render()}
        </div>
        </WindowOverlayPortal>
      )
    }
    const Icon = plugin.icon
    const selected = mainSurface === plugin.surface
    const NavigationButton = plugin.id === 'focus' ? FocusNavigationButton : 'button'
    const knowledgeSurface = plugin.id === 'survey' || plugin.id === 'recall' ? plugin.id : null
    const button = (
      <NavigationButton
        key={plugin.id}
        type="button"
        className={`surface-navigation__slot surface-navigation__slot--surface${selected ? ' selected' : ''}`}
        aria-label={plugin.ariaLabel}
        aria-current={selected ? 'page' : undefined}
        aria-describedby={tooltip?.id === plugin.id ? `surface-navigation-tooltip-${plugin.id}` : undefined}
        title={plugin.title}
        onMouseEnter={(event) => {
          cancelHover()
          const target = event.currentTarget
          hoverTimer.current = setTimeout(() => { hoverTimer.current = null; showTooltip(plugin.id, target) }, 150)
        }}
        onMouseLeave={(event) => { if (pointerFocus.current === event.currentTarget) pointerFocus.current = null; hideTooltip(plugin.id) }}
        onPointerDown={(event) => { pointerFocus.current = event.currentTarget; cancelHover() }}
        onPointerCancel={() => { pointerFocus.current = null; cancelHover() }}
        onFocus={(event) => {
          if (pointerFocus.current === event.currentTarget) { pointerFocus.current = null; return }
          cancelHover(); showTooltip(plugin.id, event.currentTarget)
        }}
        onBlur={(event) => { if (pointerFocus.current === event.currentTarget) pointerFocus.current = null; hideTooltip(plugin.id) }}
        onClick={(event) => {
          if (knowledgeSurface && isWorkbenchSurfaceDetached(knowledgeSurface)) {
            hideTooltip(plugin.id)
            void presentKnowledgeSurface(knowledgeSurface, setMainSurface, { inputPolicy: 'target', sourceDocument: event.currentTarget.ownerDocument })
            return
          }
          const start = performance.now()
          const observationId = surfaceSwitchObservation.begin(desktopSurface[useAppStore.getState().mainSurface], plugin.id,
            trustedRendererEventTimestamp(event.nativeEvent, window), start)
          let result: 'returned' | 'threw' = 'threw'
          try {
            pointerFocus.current = null; cancelHover(); setTooltip(null); onCloseSettings?.(); setMainSurface(plugin.surface)
            result = 'returned'
          } finally { surfaceSwitchObservation.actionEnded(observationId, result) }
        }}
      >
        <Icon className="surface-navigation__icon" size={14} animation={selected ? 'selection' : 'none'} aria-hidden="true" />
      </NavigationButton>
    )
    return knowledgeSurface ? <SurfaceWindowMenu key={plugin.id} surface={knowledgeSurface}>{button}</SurfaceWindowMenu> : button
  }
  return (
    <>
      {SURFACE_NAVIGATION_PLUGINS.filter((plugin) => plugin.kind === 'launcher').map(renderPlugin)}
      <nav className="surface-navigation" aria-label="Primary surfaces">
        <div className="surface-navigation__surfaces" role="group" aria-label="Work surfaces">
          {SURFACE_NAVIGATION_PLUGINS.filter((plugin) => plugin.kind === 'surface' && plugin.navigationContext === 'work').map(renderPlugin)}
        </div>
        <HumanContextLauncher />
        <div className="surface-navigation__utilities" role="group" aria-label="Survey and Recall">
          {SURFACE_NAVIGATION_PLUGINS.filter((plugin) => plugin.kind === 'surface' && plugin.navigationContext === 'survey').map(renderPlugin)}
        </div>
        <div className="surface-navigation__settings" role="group" aria-label="App settings">
          <button
            type="button"
            className="surface-navigation__slot"
            aria-label="Settings"
            title="Settings"
            aria-expanded={settingsOpen}
            data-settings-section="overview"
            onClick={() => settingsOpen ? onCloseSettings?.() : settings.open('overview')}
          >
            <ThemeObjectSettingsIcon className="surface-navigation__icon" size={14} aria-hidden="true" />
          </button>
        </div>
      </nav>
      {activePlugin && tooltip ? (
        <WindowOverlayPortal layer="tooltip">
          {renderTooltip(activePlugin)}
        </WindowOverlayPortal>
      ) : null}
    </>
  )
}
