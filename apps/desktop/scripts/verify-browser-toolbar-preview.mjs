import { randomUUID } from 'node:crypto'
import { verifyRendererSourceMutations } from './lib/verify-renderer-source-mutations.mjs'

const pane = 'apps/desktop/src/renderer/src/components/BrowserPane.tsx'
const preferences = 'apps/desktop/src/renderer/src/components/BrowserToolbarPreferences.tsx'
const panel = 'apps/desktop/src/renderer/src/components/BrowserToolsPanel.tsx'

await verifyRendererSourceMutations({
  name: `browser-toolbar-preview-${randomUUID()}`,
  tests: ['apps/desktop/test/browser-toolbar-preview.test.tsx'],
  sources: [pane, preferences, panel],
  mutations: [
    {
      label: 'saved-toolbar-only', file: pane,
      before: 'const toolbar = visible && managementOpen ? toolbarPreview ?? savedToolbar : savedToolbar',
      after: 'const toolbar = savedToolbar'
    },
    {
      label: 'escape-leaves-preview', file: preferences,
      before: "event.key === 'Escape'",
      after: "event.key === 'F9'"
    },
    {
      label: 'checkbox-writes-preference', file: preferences,
      before: 'onChange={(event) => draft.setField(item, event.target.checked)}',
      after: 'onChange={(event) => { draft.setField(item, event.target.checked); void onSave({ ...toolbar, [item]: event.target.checked }, toolbar) }}'
    },
    {
      label: 'clipped-save-error', file: preferences,
      before: 'if (delta) rail.scrollTop += delta',
      after: 'void delta'
    }
  ]
})
