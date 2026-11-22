# toolkit run

<!-- amux:content -->
For a saved tool, the service captures the current definition and execution
baseline. Explicit `--input` can pin
`{invocationId,expectedRevision,expectedLatestExecutionId}`. Use a null
`expectedLatestExecutionId` when no earlier execution is present. Source edits
apply to the next execution.

Enabled custom tools with `autoStart:true` load once at creation, activation
and Host startup. Each load reconnects the original healthy Run or starts after
a confirmed prior terminal outcome. An exit does not start a loop. Set
`autoStart:false` to run manually.

## TUI

An empty or whitespace-only `script` opens the Host's default interactive shell
with the saved arguments. A command uses `shell -lc` with a fixed script name
and passes arguments as positional parameters. The admission retains the
prepared shell and environment. TUI definitions accept empty actions and no
display program. Local packages use JavaScript.

Opening and closing the terminal view only change observation. Disabling a
TUI prevents future loads and admissions. The running TUI remains available to
`stop`. Host shutdown releases observation. After a confirmed exit, read the
original terminal and receipt until a later admission reclaims the ended Run.
Use terminal commands for bytes and input on the exact Run.

## Unknown execution

Inspect the original admission. To explicitly continue an original request
without a Run ID, submit `run` or `action` with that request's original
invocation ID and complete captured parameters. The operation reuses its
creation key. The original Runtime decides whether it can return a retained
Run or start that creation. Inspect and watch never resubmit it. For pending TUI retirement, see
`amux --help toolkit stop`.

## Performance

`amux toolkit run performance` keeps a manual observation active until it stops
or ends. If an unknown creation has no confirmed Run, explicit
`--input` with `{invocationId,expectedExecutionId}` can create a separate
observation. Use the current unknown execution ID as the expectation and a new
invocation ID. Reuse that invocation ID after an unknown reply. The service
retains the original admission and failure before dispatch. Inspect the old
execution with `--execution-id`. For an already confirmed Run, recovery stays
with that Run. A later successful observation leaves the old outcome unknown.
