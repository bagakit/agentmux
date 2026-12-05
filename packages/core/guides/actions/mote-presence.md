# Mote presence

<!-- amux:content -->
## Inspect an original presence and heartbeat arrangement

Use `space inspect --space SPACE_ID --presentation`. In
`result.catalog.motePresentation`, select the entry matching that `spaceId`.
Build `target` from its `spaceId` and `content` as
`{spaceId,zoneId:content.zoneId,expectedResource:{hostId:content.hostId,workspaceId:content.workspaceId,workspacePath:content.workspacePath}}`.
If content is missing, keep the target unknown. Never substitute cwd, focus or
a guessed home path. A Quick read failure leaves confirmed content usable.

<!-- amux:generated command:space.mote.preferences.read -->

Read `{kind:"quick",target,includeChoices:false}` for the saved preferences and
maintenance. Here `choices:null` means discovery was skipped. Request
`"executors"` or `"locations"` separately when needed. Unrequested fields stay
null. A source issue leaves that choice list unconfirmed and preserves readable
settings. Only changed choices need fresh validation by their original owner.

`defaults.presence` is a policy. Check `maintenance.status` and inspect
`maintenance.schedule.loopId` as `scheduleId` when present. A saved preference
alone cannot prove an arrangement, online Run, recovery, delivered input or
work outcome. Preserve the original role, Session and operation on failure.
Never create a replacement or replay an unconfirmed heartbeat. For linked work,
other current-Main schedules and heartbeat reports use [Team](mote-team.md "amux:ref code").

<!-- amux:generated command:schedule.inspect -->

## Change standing maintenance as a person or device

Only the original authenticated person or device can change the Main binding,
presence, managed schedule or adopted heartbeat guidance. An Agent may inspect
the arrangement. A heartbeat grants no external messaging permission.

<!-- amux:generated command:space.mote.preferences.save -->
<!-- amux:generated command:schedule.update -->

Preserve the complete baseline, settings and operation ID. Set `values.presence`
to `{enabled,intervalMs}` with whole minutes in milliseconds, minimum 60000.
The default is enabled at 1800000 (30 minutes). Read current save help for
destination requirements and explicit guidance adoption. Check the File and
maintenance receipts separately. Adoption affects unclaimed future occurrences
and preserves pending or unknown inputs.

For an interval edit, use `amux schedule update --scope future --data -` with
`{scheduleId,expectedRevision,operationId,everyMs}`. An interval changes a series
and requires explicit `future` or `all`. Keep the original claim, deadline and any pause.
Pause, resume or cancel that schedule explicitly. Inspect an unknown result
by its original operation.
