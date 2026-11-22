# toolkit stop

<!-- amux:content -->
For a saved tool, `--input` can pin `{executionId}`. Use the ID returned by
`inspect` for the active admission or null to require no active execution.
Without input, the service captures the main admission. An explicit ID can
also select an active display evaluation.

`amux toolkit stop performance` requests Stop for the current Performance
observation and closes its readers. The Performance form takes
no execution ID. The response can report unconfirmed cleanup. To release only
your subscription, close your `watch` reader.

## Pending TUI launch

When `inspect` reports `pendingLaunch: "dispatched"` with no Run, the original
local user may pass `{executionId,cancelPendingLaunch:true}`. Core requests
retirement of that creation key from the same persistent Runtime. If the
Runtime already retained the Run, Toolkit reconnects it. After an unknown
reply, inspect that execution. `retirement-unconfirmed` indicates an
unconfirmed retirement or save.

If inspection reports `retirement-unavailable`, the local user may pass
`{executionId,releasePendingLaunch:true}` to retain that execution as unknown
under `releasedLaunch` and free the tool for a later manual Run. The original
Runtime reported no Run for the creation key and retirement remains unconfirmed.
The creation may still appear later. Read its status with
`amux --help terminal creation inspect`.

Use one action per request. Both require the exact execution ID and the original
local user on the Unix socket with no Agent credentials or route delegation.
Both preserve the original failure and any late Run. Neither starts a process
or stops a late Run. A settled launch without a Run waits for a separate manual
invocation, including after restart.
