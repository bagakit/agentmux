import { defineConfig } from 'vitest/config'
import { aliases, installedDependency, root } from '../scripts/fixtures/settings-resource-library/environment.mjs'

const mutation = process.env.AGENTMUX_WORKBENCH_DIAGNOSTICS_MUTANT
const edits: Record<string, [string, string, string]> = {
  'drop-mesh-entry': ['ClusterNodeSettingsPane.tsx', "onStorageRecovery={() => onNavigate('diagnostics-recovery', nodeTab(request?.field) === 'mesh-configuration' ? request?.field : 'mesh-configuration')}", 'onStorageRecovery={() => {}}'],
  'skip-adoption': ['WorkbenchRecoverySettingsPane.tsx', 'await retryOriginalWorkbenchStorage()', 'void 0'],
  'skip-preview-item': ['WorkbenchRecoverySettingsPane.tsx', "result?.state === 'prepared' && result.item?.state === 'missing' && !result.issue", "result?.state === 'prepared' && !result.issue"],
}
if (mutation && !edits[mutation]) throw Error('Unknown Workbench diagnostics mutation')

export default defineConfig({
  root,
  define: { __AGENTMUX_WEB_PREVIEW__: 'true' },
  resolve: { alias: aliases },
  plugins: [{ name: 'workbench-diagnostics-loaded-component', enforce: 'pre', resolveId: installedDependency,
    transform(source, id) {
      const edit = mutation ? edits[mutation] : undefined
      if (!edit || !id.endsWith('/settings/' + edit[0])) return
      if (source.split(edit[1]).length !== 2) throw Error('Expected one mutation in the loaded component')
      return { code: source.replace(edit[1], edit[2]), map: null }
    }
  }],
  test: { include: ['apps/desktop/test/workbench-diagnostics.test.tsx'], environment: 'happy-dom', passWithNoTests: false }
})
