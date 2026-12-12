import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { verifyRendererSourceMutations } from './lib/verify-renderer-source-mutations.mjs'

const root = resolve(import.meta.dirname, '../../..')
const candidate = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
const browser = 'apps/desktop/src/renderer/src/lib/browser-state.ts'
const workspace = 'apps/desktop/src/renderer/src/components/WorkspaceWorkbench.tsx'
const close = 'apps/desktop/src/renderer/src/lib/workbench-close-owner.ts'

await verifyRendererSourceMutations({
  name: 'browser-real-store-workspace-source-mutations',
  owningConfig: 'apps/desktop/test/vitest.mote-context.config.mts',
  tests: ['apps/desktop/test/browser-store-consumer-costs.test.tsx'],
  sources: [
    browser, workspace, close, 'apps/desktop/src/renderer/src/lib/workbench-persistence.ts',
    'vitest.config.ts',
    'apps/desktop/src/renderer/src/store.ts',
    'apps/desktop/src/renderer/src/lib/workbench-session-subscriptions.ts',
    'apps/desktop/scripts/lib/fixture-values.mjs',
    'apps/desktop/scripts/lib/verify-renderer-source-mutations.mjs',
    'apps/desktop/scripts/verify-browser-store-consumer-costs-mutations.mjs'
  ],
  phaseEnv: (label, evidence) => ({
    AGENTMUX_SOURCE_CANDIDATE_COMMIT: candidate,
    AGENTMUX_BROWSER_SOURCE_CONSUMER_REPORT: join(evidence, label + '-raw.json')
  }),
  mutations: [
    {
      label: 'whole-updated-old-reconstruction-causes-real-unrelated-renders',
      file: browser,
      before: '    if (tabs === state.tabs) tabs = { ...tabs }',
      after: '    if (tabs === state.tabs) tabs = Object.fromEntries(Object.entries(tabs).map(([key, value]) => [key, { ...value, regions: { ...value.regions } }]))'
    },
    {
      label: 'whole-workspace-old-global-subscriptions-restored',
      file: workspace,
      before: '  const tabs = useAppStore(useShallow((state) => projection && viewOwnership',
      after: '  useAppStore(state => state.tabs)\n  const tabs = useAppStore(useShallow((state) => projection && viewOwnership'
    },
    {
      label: 'close-action-global-session-view-facts-wrongly-scoped',
      file: close,
      before: 'const plan = planWorkbenchViewClose({ tabs: state.tabs, layouts: state.layouts, sessions,',
      after: 'const plan = planWorkbenchViewClose({ tabs: { [t.tabId]: tab }, layouts: state.layouts, sessions,'
    }
  ]
})
