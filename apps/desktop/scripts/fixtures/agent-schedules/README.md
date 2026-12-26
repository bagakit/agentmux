# Schedule subscription verification

Run these commands from the repository root after building Core.

- `node apps/desktop/scripts/verify-agent-schedule-subscriptions.mjs --official-native` exercises the three official definitions through the compiled CLI, an isolated Host, real ctxmux input, and the authenticated native test Provider. It verifies the original result for each occurrence. This Provider uses controlled reports.
- `node apps/desktop/scripts/verify-agent-schedule-subscriptions.mjs --results-calendar` checks the original Calendar result reader, exact occurrence routing, and Renderer capture. See the [Calendar fixture](../mote-calendar/README.md#schedule-subscriptions) for visual review.

See [Schedule subscriptions](../../../../../docs/design/behavior/motes-and-coordination.md#日程订阅) for the behavior and [the Schedule guide](../../../../../packages/core/guides/modules/schedule.md) for the public commands.

## DreamingRSI independent model evaluation

See the [knowledge evaluation contract](../../../../../docs/testing/mote-knowledge-reuse.md#证据能支持什么结论) for independent candidate review, subsequent use and adoption. The controlled reports above verify occurrence attribution only.
