import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { verifyRendererSourceMutations } from './lib/verify-renderer-source-mutations.mjs'

const root = resolve(import.meta.dirname, '../../..')
const styleDirectory = 'apps/desktop/src/renderer/src/styles/'
const index = await readFile(resolve(root, styleDirectory, 'index.css'), 'utf8')
const imports = [...index.matchAll(/@import '\.\/([^']+)';/g)]
assert.ok(imports.length > 0, 'The actual stylesheet entry must load product styles')
const pane = 'apps/desktop/src/renderer/src/components/BrowserPane.tsx'
const css = styleDirectory + 'browser.css'

await verifyRendererSourceMutations({
  name: ("browser-toolbar-layout-mutations-" + (globalThis.crypto.randomUUID()) + "-" + (randomUUID().slice(0, 8)) + ""),
  tests: ['apps/desktop/test/browser-toolbar-layout.test.tsx'],
  sources: [pane, styleDirectory + 'index.css', ...imports.map(match => styleDirectory + match[1]),
    styleDirectory + 'browser-tools.css',
    'apps/desktop/src/renderer/src/components/BrowserOperationSurface.tsx',
    'apps/desktop/src/renderer/src/components/HoverDropdownMenu.tsx',
    'apps/desktop/src/renderer/src/components/WindowOverlayHost.tsx'],
  mutations: [
    { label: 'empty-demonstration-narrow-first-column', file: css,
      before: '.browser-demonstration__steps .browser-rsi-timeline__empty { display: block; }', after: '' },
    { label: 'narrow-trace-horizontal-again', file: css,
      before: '.browser-body { flex-direction: column; }', after: '.browser-body { flex-direction: row; }' },
    { label: 'narrow-trace-consumes-page', file: css,
      before: 'flex: 0 1 min(44%, 240px); max-height: 44%;', after: 'flex: 0 0 100%; max-height: 100%;' },
    { label: 'narrow-trace-half-width-again', file: css,
      before: 'max-height: 44%; width: 100%; border-left: 0;', after: 'max-height: 44%; width: 50%; border-left: 0;' },
    {
      label: 'operator-crowds-cue', file: css,
      before: '.browser-toolbar .browser-operation-status__state { flex: none; }',
      after: ''
    },
    {
      label: 'back-hidden-with-forward', file: css,
      before: '.browser-toolbar > .browser-toolbar__navigation + .browser-toolbar__navigation { display: none; }',
      after: '.browser-toolbar > .browser-toolbar__navigation { display: none; }'
    },
    {
      label: 'secondary-collapse', file: css,
      before: '.browser-toolbar > .browser-toolbar__secondary { display: none; }',
      after: '.browser-toolbar > .browser-toolbar__secondary { display: inline-flex; }'
    },
    {
      label: 'minimum-pane-reload-collapse', file: css,
      before: '.browser-toolbar > .browser-toolbar__reload { display: none; }',
      after: '.browser-toolbar > .browser-toolbar__reload { display: inline-flex; }'
    },
    {
      label: 'minimum-pane-trace-stage', file: css,
      before: 'flex: 0 0 min(clamp(248px, 26%, 340px), 50%);',
      after: 'flex: 0 0 clamp(248px, 26%, 340px);'
    },
    {
      label: 'trace-scrollbar-action-clearance', file: css,
      before: '.browser-trace-rail :is(.browser-rsi-timeline__header, .browser-rsi-replay__header, .browser-rsi-history__header) { padding-right: var(--sp-6); }',
      after: '.browser-trace-rail :is(.browser-rsi-timeline__header, .browser-rsi-replay__header, .browser-rsi-history__header) { padding-right: var(--sp-3); }'
    },
    {
      label: 'required-overflow', file: css,
      before: '.browser-toolbar > .browser-toolbar__more--optional { display: inline-flex; }',
      after: '.browser-toolbar > .browser-toolbar__more--optional { display: none; }'
    },
    {
      label: 'bookmark-handler', file: pane,
      before: 'onSelect={saveBookmark}',
      after: 'onSelect={() => {}}'
    }
  ]
})
