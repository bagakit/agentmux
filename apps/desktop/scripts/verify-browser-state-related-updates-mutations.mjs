import { verifyRendererSourceMutations } from './lib/verify-renderer-source-mutations.mjs'

// Original Store and reducer exercise related surfaces in the same workbench.
// This proves projection identity scope, not GUI scheduling, Core health or asymptotic scanning cost.
await verifyRendererSourceMutations({
  "name": "browser-state-related-updates-source-mutations",
  "tests": [
    "apps/desktop/test/browser-state-related-updates.test.ts",
    "apps/desktop/test/renderer-state-owners.test.ts"
  ],
  "sources": [
    "apps/desktop/src/renderer/src/lib/browser-state.ts",
    "apps/desktop/src/renderer/src/store.ts",
    "apps/desktop/src/renderer/src/lib/workbench-tabs.ts",
    "apps/desktop/src/renderer/src/lib/display-name.ts",
    "apps/desktop/src/shared/contracts.ts",
    "apps/host/src/mote-topic-model.ts",
    "packages/layout/src/workbench-layout.ts",
    "packages/layout/src/workbench-view-layout.ts",
    "packages/layout/src/split-tree.ts",
    "packages/layout/src/split-direction.ts",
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
