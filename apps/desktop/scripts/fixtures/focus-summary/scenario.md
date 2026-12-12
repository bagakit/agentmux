# Focus card scan and motion

[Focus card behavior](../../../../../docs/design/behavior/focus-context.md#卡片内容预览与-agent-操作) and [Focus presentation](../../../../../docs/design/presentation/focus-context.md#卡片预览与状态) define the expected scan and recovery path.

Bundle `entry.mjs` with the Desktop Renderer and its styles. Launch `main.cjs` in private Electron with the compiled HTML, private user-data root and screenshot output directory. The scene uses the actual Focus surface, store, card, placement, preview and theme with typed preview data. It retains an old excerpt on an interrupted card, differentiates a running Agent with activity unknown, shows a known Working card, and exercises long titles and a remote card with a Goal link.

The capture checks the original card and keyboard preview in both themes and widths. It records the running writing-pen and preview entrance frames, verifies that the hidden surface stops the pen, and emulates reduced motion. Selecting the original card keeps the Session, Run and draft references and records zero control calls. The capture does not prove native execution, semantic resume or installation.

`node apps/desktop/scripts/verify-focus-summary.mjs` separately checks the real card consumers and makes removal of the timestamp, explanation rule, retained excerpt or original selection fail in tests.

Run `node apps/desktop/scripts/fixtures/focus-summary/capture-titles.mjs <output-directory>` to check mixed short and long task names in visible and offscreen cards. The private Electron window captures the narrow and wide rows, the keyboard preview and a narrow pending question. Measured title lines and summary positions are in `actual.json`.

Add `--working-icon-style` after the output directory to measure style recalculation in Electron. Keep eight working cards visible and increase the retained set from eight to 650. Compare the elements Chromium restyles when a sibling overlay appears and disappears and when an idle reader mounts and unmounts. Both operations should cost the same at either size. The trace counts elements, not input latency.
