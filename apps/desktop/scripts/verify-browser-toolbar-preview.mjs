import { randomUUID } from 'node:crypto'
import { verifyRendererSourceMutations } from './lib/verify-renderer-source-mutations.mjs'

const pane = 'apps/desktop/src/renderer/src/components/BrowserPane.tsx'
const preferences = 'apps/desktop/src/renderer/src/components/BrowserToolbarPreferences.tsx'
const panel = 'apps/desktop/src/renderer/src/components/BrowserToolsPanel.tsx'
const draft = 'apps/desktop/src/renderer/src/components/settings/use-setting-draft.ts'

await verifyRendererSourceMutations({
  name: `browser-toolbar-preview-${randomUUID()}`,
  tests: ['apps/desktop/test/browser-toolbar-preview.test.tsx'],
  sources: [pane, preferences, panel, draft],
  mutations: [
    {
      label: 'saved-toolbar-only', file: pane,
      before: 'browserToolbarValue(savedToolbar, toolbarEdit.record)',
      after: 'savedToolbar'
    },
    {
      label: 'stale-in-flight-controls', file: preferences,
      before: 'const displayed = browserToolbarValue(toolbar, draft)',
      after: 'const displayed = draft.value'
    },
    {
      label: 'redundant-draft-update', file: draft,
      before: 'if (draft.saving || !keys.some(key => needsRefresh(draft, key))) return',
      after: 'if (draft.saving) return'
    },
    {
      label: 'workspace-drops-editor', file: panel,
      before: '{toolbar && (toolbarEdit',
      after: '{workspace && toolbar && (toolbarEdit'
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
