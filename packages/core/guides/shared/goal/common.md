# common

<!-- amux:content -->
The original Goal owner holds criteria, execution bindings, progress and reports.
Core supplies authenticated Session, Run, input and delivery facts. ctxmux owns process state.
Keep the same Goal, version, operation, Host, Session, Run and message/thread after uncertain
results. Inspect those originals before another write. Preserve healthy Agents and their input.

The authenticated Supervisor can confirm the exact proposal with `goal confirm`.
Confirmation records its author and does not grant execution permission. A person
accepts the exact current report. A person can explicitly hand off verification and
finish to the exact original Mote Agent, which uses `goal accept --finish --handoff OP`
for a fully verified result. `goal accept` without `--finish` accepts without closing the Goal.
`goal accept --finish --work-round N --operation-id OP` uses the `workRound`
returned by `goal inspect`. It also ends this Goal's scheduled follow-up and preserves gaps,
execution history and the original Agents. Read the original closure in `goal inspect`
when its receipt is uncertain. Idle, exit, delivery, `worker_done` and a
Done status alone do not establish acceptance.
