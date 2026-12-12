import { verifyRendererSourceMutations } from './lib/verify-renderer-source-mutations.mjs'

// Original Store and reducer exercise related surfaces in the same workbench.
// This proves projection identity scope, not GUI scheduling, Core health or asymptotic scanning cost.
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
      "before": "    if (regions === tab.regions) continue\n    if (tabs === state.tabs) tabs = { ...tabs }",
      "after": "    if (regions === tab.regions) regions = { ...regions }\n    if (tabs === state.tabs) tabs = { ...tabs }"
    }
  ]
})
