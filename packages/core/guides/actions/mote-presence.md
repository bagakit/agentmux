# Mote presence

<!-- amux:content -->
## Inspect an original presence and heartbeat arrangement

For linked work or current-Main schedules and their arrangements.ownerHostId,
read [mote-team](mote-team.md "amux:ref"). Use this procedure for the original presence settings.

<!-- amux:generated command:space.mote.preferences.read -->
<!-- amux:generated command:space.mote.preferences.save -->

Discover this exact Mote with `space inspect --space SPACE_ID --presentation`. Its
`motePresentation.content` provides `zoneId`, `hostId`, `workspaceId` and `workspacePath`;
construct `target` as `{spaceId,zoneId:content.zoneId,expectedResource:{hostId:content.hostId,
workspaceId:content.workspaceId,workspacePath:content.workspacePath}}`. Preserve missing content
as unknown; do not substitute execution cwd, physical home paths or current focus.
Use `includeChoices:false` for original settings only; `choices:null` means discovery was not
requested. Use `includeChoices:'executors'` or `'locations'` for independent source reads; unrequested
source fields remain null. A ready read's source-specific issue does not revoke its saved settings.
A changed choice is validated by its original owner; unchanged preferences need no display occurrence.

Read saved quick settings with the exact target and `kind: "quick"`. Preserve the original
source, baseline and operation. The default presence policy is enabled with `intervalMs`
1800000 (30 minutes); that policy alone does not prove an Agent is online or a heartbeat
is arranged. Quick read returns `defaults.presence`; save `values.presence: { enabled, intervalMs }`
through the same preferences owner with its original baseline. Intervals are whole minutes
expressed in milliseconds, at least 60000. A saved File receipt, actual maintenance/schedule, recovery, input delivery
and work outcome are separate facts.

<!-- amux:generated command:schedule.inspect -->
<!-- amux:generated command:schedule.update -->

The maintenance result names its exact original schedule; inspect that `scheduleId`.
An explicit period edit supplies the original scheduleId, expectedRevision, operationId
and everyMs to schedule update. It must not replace an original occurrence claim or
deadline. Pause, resume or cancel the original schedule explicitly; an ordinary interval
edit does not undo the person's pause. Read current help before an operation and retain
its original receipt.

Heartbeats are internal checks of current goals, threads, decisions and unfinished
commitments, with the identity and task consistency principles above. They are not quiet
human follow-ups or permission for external messages. If the Host is unavailable or an
outcome is unknown, retain the original role, Session and operation; never create another
Agent or replay an unknown heartbeat. Check the original arrangement and capabilities
before claiming later autonomous work.
