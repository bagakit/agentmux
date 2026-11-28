# Gallery inspection

This imports the original developer Gallery entry directly. It does not initialize a live Provider or claim installed Host behavior.

Run `node apps/desktop/scripts/capture-reference-surfaces.mjs component-gallery-inspection`. Receipts and independent original-image reviews remain outside Git.

In **正式对话组件**, the mixed process example starts with three original groups, one loaded usage record, a hidden system notice, and the original request and reply. Open the overview, the usage and one group, then select **显示 1 条已加载附加内容**. The system notice divides the two process regions at its original position. The existing capture command drives these actions with the keyboard and records the opened original and the visible boundary.

The focused behavior check runs with `pnpm exec vitest run --config apps/desktop/test/vitest.gallery-inspection.config.mts -t 'mixed process regression'`. The same command with `GALLERY_INSPECTION_MUTATION=hidden-process-boundary` or `GALLERY_INSPECTION_MUTATION=loaded-process-boundary` should fail at the initial mixed overview assertion.

The mixed example also includes a real reply and two independent captured snapshots. The actual keyboard capture opens the single snapshot disclosure and then the second original. Run the same Vitest configuration with `-t 'collapsed reply observation'`; `GALLERY_INSPECTION_MUTATION=snapshots-expanded` should fail at the initial folded assertion.
