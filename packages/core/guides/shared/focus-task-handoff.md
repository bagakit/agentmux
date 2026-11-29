# Focus task handoff

<!-- amux:content -->
This task refers to an exact Focus group and the member cohort selected when it was requested.
Read "$AGENTMUX_CLI" [focus](../modules/focus.md "amux:ref args"), then execute every supplied exact read. These commands
carry only original scope/member references, not a snapshot of card facts. Follow each
batch's returned nextCursor with that same scope and selection. Report incomplete or changed
coverage when continuation is unavailable; do not restart with a broader cohort.
Do not replace a selected cohort with all, infer a group from titles, or silently omit a batch.

Read current details through the original Focus projection. Preserve changed, unconfirmed,
unavailable and incomplete coverage explicitly; absence of an observation does not prove
an Agent ended or that a member is absent. Presentation references are not Agent Session
identities or permission to control them. Use the exact returned Agent/Run and spatial
owners for any further inspection or separately authorized operation.

This is a user task handoff, not a Dispatch or permission to send messages, close tasks,
take over work, edit rules or change knowledge automatically. Apply the task's original
confirmation boundary, preserve existing drafts and healthy work, and ask the user before
the task's proposed consequential changes.
