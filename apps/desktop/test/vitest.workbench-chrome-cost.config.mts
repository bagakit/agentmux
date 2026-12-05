import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import base from './vitest.mote-context.config.mts'

const chromeGate = 'surfaceVisible && !conversationChrome && <TopRowLeadingChrome />'
const surfaceEntries = { Focus: 'GlobalFocusSurface', Recall: 'GlobalRecallSurface', Survey: 'GlobalSurveySurface', Goals: 'GlobalBoardSurface' } as const
const goalsLoader = "const loadGoals = () => import('./components/GlobalBoardSurface').then(module => module.GlobalBoardSurface)"
const mutations = {
  'eager-restored-portals': ['/components/WorkspaceWorkbench.tsx', 'if (!useRetainedView(requested)) return null', 'useRetainedView(true)'],
  'retain-hidden-tab-menu': ['/components/WorkspaceWorkbench.tsx', 'const bindingMenuOpen = visible && menuRequested\n  if (!visible && menuRequested) setBindingMenuOpen(false)', 'const bindingMenuOpen = menuRequested'],
  'retain-conversation-tab-menu': ['/components/WorkspaceWorkbench.tsx', '<WorkbenchTabNavigation visible={surfaceVisible && !conversationChrome}', '<WorkbenchTabNavigation visible={surfaceVisible}'],
  'focus-hidden-tab': ['/components/WorkbenchTabContextMenu.tsx', 'if (props.hidden) keyboardTrigger.current = null', ''],
  'consume-next-tab-focus': ['/components/WorkbenchTabContextMenu.tsx', 'if (opening.current !== keyboardTrigger.current) return', ''],
  'uncontrolled-tab-menu': ['/components/WorkspaceWorkbench.tsx', 'open={bindingMenuOpen}', ''],
  'eager-tab-menu': ['/components/WorkbenchTabContextMenu.tsx', '<TabMenuContent menu={props} keyboardTrigger={keyboardTrigger} />', '{TabMenuContent({ menu: props, keyboardTrigger })}'],
  'wrong-tab-destination': ['/components/WorkbenchTabContextMenu.tsx', 'moveSessionView.onSelect(target.workspaceId)', 'moveSessionView.onSelect(sessionMove.currentWorkspaceId)'],
  'hidden-tab-tooltip': ['/components/WorkspaceWorkbench.tsx', '!visible || bindingMenuOpen || rename !== null || isDragging', 'bindingMenuOpen || rename !== null || isDragging'],
  'rescan-spatial-directory': ['/lib/space-agent-control.ts', 'if (known) return known', 'if (false && known) return known'],
  'scan-spatial-replacement': ['/lib/space-agent-control.ts', 'const owner = sessionPresentationReplacementOwner(previous, sessions)', 'const owner = undefined'],
  'ignore-spatial-execution-host': ['/lib/space-agent-control.ts', 'left.control.hostId !== right.control.hostId', 'false'],
  parked: ['/components/WorkspaceWorkbench.tsx', chromeGate, '!conversationChrome && <TopRowLeadingChrome />'],
  conversation: ['/components/WorkspaceWorkbench.tsx', chromeGate, 'surfaceVisible && <TopRowLeadingChrome />'],
  'wide-layout-inputs': ['/hooks/useWorkbenchObjectLayout.ts', 'scratchTopicSnapshots: state.scratchTopicSnapshots,',
    'scratchTopicSnapshots: state.scratchTopicSnapshots, selectedDemandId: state.selectedDemandId, spatialRequests: state.spatialRequests, mainSurface: state.mainSurface, activeWorkspaceId: state.activeWorkspaceId,'],
  'global-layout-choice': ['/hooks/useWorkbenchObjectLayout.ts', 'choice?.workspaceId === workspaceId ? choice : null', 'choice'],
  'eager-goals': ['/App.tsx', goalsLoader, "import { GlobalBoardSurface } from './components/GlobalBoardSurface'\nconst loadGoals = () => Promise.resolve(GlobalBoardSurface)"],
  'eager-browser-pane': ['/components/BrowserRegionContent.tsx', "useDeferredSurface('browser', consumed || !cold, loadBrowserPane)", "useDeferredSurface('browser', true, loadBrowserPane)"],
  'unobserved-module-load': ['/hooks/useDeferredSurface.ts', 'const finish = rendererPerformance.beginSurfaceModule(kind)', 'const finish = () => {}'],
  'late-settings-focus': ['/components/SettingsPanel.tsx', 'focusDetailTitle && !preserveInput && (!destination || laterEditorFocus.current !== destination)', 'focusDetailTitle && !preserveInput'],
  'confirm-shell': ['/lib/desktop-presentation.ts', "surface !== 'space' ? mountedSurface : regionId", "surface !== 'space' ? main : regionId"]
} as const
const mutation = process.env.AGENTMUX_WORKBENCH_CHROME_MUTANT as keyof typeof mutations | undefined
if (mutation) assert(Object.hasOwn(mutations, mutation), 'Known Workbench chrome mutation')

export default defineConfig({
  ...base, cacheDir: resolve(base.root!, '.tmp/workbench-chrome-cost-vitest'),
  plugins: [...(base.plugins ?? []), {
    name: 'observe-original-workbench-chrome', enforce: 'pre',
    transform(original, id) {
      if (!id.includes('/apps/desktop/src/renderer/src/')) return
      if (mutation && id.endsWith(mutations[mutation][0])) {
        const [, from, to] = mutations[mutation]
        assert.equal(original.split(from).length, 2, 'Unique original Workbench mutation anchor')
        process.stderr.write(`MUTATION_APPLIED=${mutation}\n`)
        original = original.replace(from, to)
        if (mutation !== 'eager-browser-pane' && !id.endsWith('/lib/space-agent-control.ts')) return { code: original, map: null }
      }
      if (id.endsWith('/lib/space-agent-control.ts')) {
        const read = 'const left = before.get(id), right = after.get(id)'
        assert.equal(original.split(read).length, 2, 'Observe the actual directory row comparison')
        return { code: original.replace(read, read + '\n    globalThis.__agentmuxSpatialRow?.(id)'), map: null }
      }
      if (id.endsWith('/components/BrowserRegionContent.tsx') || id.endsWith('/documentation/DocumentationOverlay.tsx')) {
        const browser = id.endsWith('/components/BrowserRegionContent.tsx')
        const before = browser ? "import('./BrowserPane')" : "import('./DocumentationContent')"
        assert.equal(original.split(before).length, 2, 'Unique leaf module loader')
        return { code: original.replace(before, `(globalThis as any).__agentmuxSurfaceLoad.load('${browser ? 'Browser' : 'Documentation'}', () => ${before})`), map: null }
      }
      if (id.endsWith('/settings/modules/remote-execution.tsx')) {
        const before = "import('../quick/ClusterQuickSettingsPane')"
        assert.equal(original.split(before).length, 2, 'Unique Quick pane loader')
        return { code: original.replace(before, `(globalThis as any).__agentmuxSurfaceLoad.load('Quick', () => ${before})`), map: null }
      }
      if (id.endsWith('/components/BrowserPane.tsx') || id.endsWith('/documentation/DocumentationContent.tsx')) {
        const surface = id.endsWith('/components/BrowserPane.tsx') ? 'Browser' : 'Documentation'
        return { code: original + `\n;(globalThis as any).__agentmuxSurfaceLoad?.evaluated.push('${surface}')\n`, map: null }
      }
      if (id.endsWith('/lib/desktop-focus-navigation.ts')) {
        const projector = 'export function workbenchObjectLayout(state: WorkbenchObjectLayoutFacts, workspaceId: string, layout = state.layouts[workspaceId]) {'
        assert.equal(original.split(projector).length, 2, 'Observe the actual Workbench layout projector')
        return { code: original.replace(projector, projector + '\n  globalThis.__agentmuxCountWorkbenchLayout?.(workspaceId)\n'), map: null }
      }
      for (const [surface, module] of Object.entries(surfaceEntries)) {
        if (id.endsWith(`/components/${module}.tsx`)) {
          return { code: original + `\n;(globalThis as any).__agentmuxSurfaceLoad?.evaluated.push('${surface}')\n`, map: null }
        }
      }
      if (id.endsWith('/App.tsx')) {
        const catalog = 'const catalog = workbenchSessionCatalog(useAppStore.getState(), surveyTopics)'
        assert.equal(original.split(catalog).length, 2, 'Observe the actual App directory projection')
        original = original.replace(catalog, catalog + '\n      globalThis.__agentmuxSpatialDirectory?.(catalog)')
        const code = Object.entries(surfaceEntries).reduce((current, [surface, module]) => {
          const before = `import('./components/${module}')`
          assert.equal(current.split(before).length, 2, `Unique original ${surface} loader`)
          return current.replace(before, `(globalThis as any).__agentmuxSurfaceLoad.load('${surface}', () => ${before})`)
        }, original)
        return { code, map: null }
      }
      if (!id.endsWith('/TopRowChrome.tsx')) return
      const selector = 'export function TopRowLeadingChrome() {\n  const preferredProjects = useAppStore((state) => state.projectRailOpen)'
      assert.equal(original.split(selector).length, 2, 'Observe the actual window chrome subscriber')
      return { code: original.replace(selector, `export function TopRowLeadingChrome() {
  const preferredProjects = useAppStore((state) => {
    globalThis.__agentmuxCountWorkbenchChromeRead?.()
    return state.projectRailOpen
  })`), map: null }
    }
  }],
  test: { ...base.test, include: ['apps/desktop/test/workbench-chrome-cost.test.tsx', 'apps/desktop/test/renderer-startup-graph.test.ts'], setupFiles: [],
    globalSetup: [], passWithNoTests: false, testTimeout: 30000 }
})
