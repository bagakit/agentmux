import { verifyRendererSourceMutations } from './lib/verify-renderer-source-mutations.mjs'

const pane = 'apps/desktop/src/renderer/src/components/BrowserPane.tsx'

await verifyRendererSourceMutations({
  name: `browser-toolbar-overflow-source-mutations-${crypto.randomUUID()}`,
  tests: ['apps/desktop/test/browser-toolbar-overflow.test.tsx'],
  sources: [pane,
    'apps/desktop/src/renderer/src/components/BrowserOperationSurface.tsx',
    'apps/desktop/src/renderer/src/components/HoverDropdownMenu.tsx',
    'apps/desktop/src/renderer/src/components/WindowOverlayHost.tsx'],
  mutations: [
    {
      label: 'bookmark-handler', file: pane,
      before: 'onSelect={saveBookmark}',
      after: 'onSelect={() => {}}'
    }
  ]
})
