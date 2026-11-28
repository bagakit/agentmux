import { useContext, type ReactNode } from 'react'
import type { WorkspaceRecord } from '../../../shared/contracts'
import { useSidebarResize } from '../hooks/useSidebarResize'
import { useSpaceContentPresentation } from '../lib/space-content-presentation'
import { getRenderedToolDockWidth, getToolDockMinimumWidth, TOOL_DOCK_DEFAULT_WIDTH, TOOL_DOCK_MAX_WIDTH } from '../lib/surface-tool-dock'
import { useAppStore } from '../store'
import { SurfaceToolDock } from './SurfaceToolDock'
import { WindowSidebarLayoutContext } from './TopRowChrome'

export function SpaceWorkbenchShell({ workspace, workbench, active, compact, windowWidth, children }: {
  workspace: WorkspaceRecord | undefined
  workbench: boolean
  active: boolean
  compact: boolean
  windowWidth: number
  children(isResizing: boolean): ReactNode
}) {
  const sidebars = useContext(WindowSidebarLayoutContext)
  const width = useAppStore(state => state.toolDockWidth)
  const setWidth = useAppStore(state => state.setToolDockWidth)
  const expanded = useSpaceContentPresentation()?.expanded === true
  const available = workbench && Boolean(workspace)
  const sidebarOpen = available && sidebars?.toolsOpen === true && sidebars.spaceToolsAvailable !== false
  const visible = available && (sidebarOpen || expanded)
  const resizable = active && sidebarOpen && !expanded
  const chromeOutsideDock = sidebars?.projectRailOpen !== false || sidebars.chromeInFrame === true
  const minWidth = getToolDockMinimumWidth(chromeOutsideDock)
  const maxWidth = compact ? Math.max(minWidth, Math.min(TOOL_DOCK_MAX_WIDTH, windowWidth - 320)) : TOOL_DOCK_MAX_WIDTH
  const renderedWidth = Math.min(maxWidth, getRenderedToolDockWidth(width, chromeOutsideDock))
  const { containerRef, isResizing, onResizeStart, onResizeReset } = useSidebarResize<HTMLDivElement>({
    isOpen: sidebarOpen, resizable, width, defaultWidth: TOOL_DOCK_DEFAULT_WIDTH, minWidth, maxWidth, deltaSign: 1, setWidth
  })

  return <div className="workbench-shell">
    <div ref={containerRef} hidden={!visible} inert={!visible || undefined}
      className={`surface-tool-dock ${isResizing ? 'surface-tool-dock--resizing' : ''}`} data-surface-tool-dock
      data-content-expanded={expanded} data-tools-collapsed={!sidebarOpen}>
      <SurfaceToolDock workspace={workspace} visible={active && visible} />
      <div className="surface-tool-width-handle" hidden={!resizable} role="separator" aria-label="Resize surface tools"
        title="Drag to resize · Double-click or Enter to reset" aria-orientation="vertical"
        aria-valuemin={minWidth} aria-valuemax={maxWidth} aria-valuenow={renderedWidth} tabIndex={0}
        onMouseDown={onResizeStart} onDoubleClick={onResizeReset}
        onKeyDown={event => {
          if (event.key === 'Enter') { onResizeReset(event); return }
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
          event.preventDefault()
          setWidth(Math.min(maxWidth, Math.max(minWidth, renderedWidth + (event.key === 'ArrowRight' ? 16 : -16))))
        }} />
    </div>
    {children(isResizing)}
  </div>
}
