# Schedule subscription verification

Run these commands from the repository root after building Core.

- `node apps/desktop/scripts/verify-agent-schedule-subscriptions.mjs --official-native` exercises the three official definitions through the compiled CLI, an isolated Host, real ctxmux input, and the authenticated native test Provider. It verifies the original result for each occurrence. This Provider uses controlled reports.
- `node apps/desktop/scripts/verify-agent-schedule-subscriptions.mjs --results-calendar` checks the original Calendar result reader, exact occurrence routing, and Renderer capture. See the [Calendar fixture](../mote-calendar/README.md#schedule-subscriptions) for visual review.

See [Schedule subscriptions](../../../../../docs/design/behavior/motes-and-coordination.md#日程订阅) for the behavior and [the Schedule guide](../../../../../packages/core/guides/modules/schedule.md) for the public commands.

## DreamingRSI independent model evaluation

An authorized isolated model environment must produce the result of an actual DreamingRSI subscription. Retain the original occurrence, admitted input, reporting Agent and Run, candidate content digest, and source references. Freeze the candidate before evaluating it on separate work. Compare the original method and the candidate using the same work inputs, with a similar case outside the candidate's scope and a recorded evaluator. Keep the prior method and an exact rollback reference. The controlled native fixture supplies engine and attribution evidence. Candidate quality, actual later use, and adoption require their own evidence.
