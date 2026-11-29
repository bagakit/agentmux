# goal create

<!-- amux:content -->
Project identity must come from app snapshot, never a Space or Workspace ID.
The original Goal owner records routing risk (low/medium/high/unknown), confirmation
(automatic/user/pending), wikiVersion, the verified caller and its actual recording time.
Defaults risk=unknown and confirmation=pending do not authorize a write. Carry the scoped
authorization actually given; never invent user confirmation or an automatic policy.
These fields are routing provenance. Proposal confirmation and result acceptance
use their own commands.
Project is optional: omit --project to keep the Goal unassigned. An explicit unknown Project is refused.
Pass a stable `--operation-id` and use the Goal ID and link returned by the original
owner. After an uncertain save, use `goal inspect --creation-operation OP`.
If the original owner confirms absence, explicitly retry the same creation operation.
Use `--content-refs JSON` on create or update to record exact
`{hostId,workspaceId,zoneId}` content sources. To append sources to an existing
Goal, use `goal update --expected-updated-at MS` from the original read. Read that
Goal again after a conflict or uncertain update.
Read the saved Goal using its returned link and `goal inspect --link URL`. For subsequent
edits and plans use [goal](../modules/goal.md "amux:ref args code"). To request a dedicated discussion, read `goal discuss --help`.
