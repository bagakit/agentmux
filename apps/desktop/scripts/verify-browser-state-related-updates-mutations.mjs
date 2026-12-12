import { verifyRendererSourceMutations } from './lib/verify-renderer-source-mutations.mjs'

// Original Store and reducer exercise related surfaces in the same workbench.
// These also check warm Region reads and exact IPC clones, separately from GUI scheduling.
await verifyRendererSourceMutations({
  "name": "browser-state-related-updates-source-mutations",
  "owningConfig": "apps/desktop/test/vitest.mote-context.config.mts",
  "tests": [
    "apps/desktop/test/browser-state-related-updates.test.ts"
  ],
  "sources": [
    "vitest.config.ts",
    "apps/desktop/scripts/lib/fixture-values.mjs",
    "apps/desktop/src/renderer/src/lib/browser-state.ts",
    "apps/desktop/src/renderer/src/lib/workbench-persistence.ts",
    "apps/desktop/src/renderer/src/store.ts",
    "apps/desktop/src/renderer/src/lib/workbench-tabs.ts",
    "packages/client-ui/src/lib/display-name.ts",
    "apps/desktop/src/shared/contracts.ts",
    "apps/host/src/mote-topic-model.ts",
    "packages/core/src/spatial-layout/workbench-layout.ts",
    "packages/core/src/spatial-layout/workbench-view-layout.ts",
    "packages/core/src/spatial-layout/split-tree.ts",
    "packages/core/src/spatial-layout/split-direction.ts",
    "apps/desktop/scripts/lib/verify-renderer-source-mutations.mjs",
    "apps/desktop/scripts/verify-browser-state-related-updates-mutations.mjs"
  ],
  "mutations": [
    {
      "label": "reconstruct-unrelated-tabs",
      "file": "apps/desktop/src/renderer/src/lib/browser-state.ts",
      "before": "    if (tabs === state.tabs) tabs = { ...tabs }",
      "after": "    if (tabs === state.tabs) tabs = Object.fromEntries(Object.entries(tabs).map(([key, value]) => [key, { ...value, regions: { ...value.regions } }]))"
    },
    {
      "label": "scan-all-regions-on-page-update",
      "file": "apps/desktop/src/renderer/src/lib/browser-state.ts",
      "before": "  if (known) return known",
      "after": ""
    },
    {
      "label": "treat-cloned-control-as-a-change",
      "file": "apps/desktop/src/renderer/src/lib/browser-state.ts",
      "before": "!dequal(surface[key], browser[key])",
      "after": "!Object.is(surface[key], browser[key])"
    },
    {
      "label": "walk-task-history-before-live-changes",
      "file": "apps/desktop/src/renderer/src/lib/browser-state.ts",
      "before": "if (key === 'demonstration' || key === 'taskAssets') history.push(key)",
      "after": "if (key === 'demonstration') history.push(key)"
    }
  ]
})
