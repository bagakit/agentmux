---
summary: "Saved scripts, persistent TUI tools, display evaluation and metrics"
roles: "Authorized local tool operators"
when: "Inspect, install, edit, run or stop a saved tool"
---

# toolkit

<!-- amux:content -->
The Toolkit owner holds saved definitions, exact admissions and results. Reading this
module, inspect/script/ls and passive watch do not execute scripts. All custom Script, TUI and package tools have autoStart, default true. Creating or activating
an enabled tool with autoStart selected runs it once; each Host startup reconnects its healthy
original Run or, after a confirmed terminal outcome, admits one new execution. Set autoStart:false
through toolkit create/update JSON to keep manual execution. Source edits affect the next execution. Distinguish configuration, action
execution, display evaluation, TUI Run binding and each retained invocation before acting.
Unknown creation or Run state retains its original identity; never automatically replay it.
Local package file changes are read on the next explicit execution or source inspection.

For a TUI with `pendingLaunch: "dispatched"`, the user on the original local Host may pass
`{"executionId":"EXACT_ID","cancelPendingLaunch":true}` to `amux toolkit stop TOOL --input FILE`.
Core asks the same persistent Runtime to close that original creation key. If the Runtime has
already retained the original Run, Toolkit reconnects it. Inspect the same Tool after an unknown
reply. `retirement-unconfirmed` tracks an authorized operation whose receipt or save is pending.

If inspection reports `retirement-unavailable`, the original Runtime observed no Run for that exact key.
Older Agent records may prevent Core from proving retirement is safe, or the original retirement
may still lack a Native outcome. The local user may pass
`{"executionId":"EXACT_ID","releasePendingLaunch":true}` instead. This saves the original
execution as unknown in `releasedLaunch` and makes a separate manual Run available. Its original
creation remains inspectable through `terminal creation inspect`. The original may still appear
later. Both operations preserve the original failure. Neither runs the command or stops a Run.
After either action settles without a Run, Toolkit waits for a new manual Run, including after restart.
Use `cancelPendingLaunch` or `releasePendingLaunch` separately. Both require the exact execution ID and
the original local user on the Unix socket without Agent credentials or route delegation.

For the fixed read-only Performance tool, an unknown creation with no confirmed Run can
start a separate observation through explicit `amux toolkit run performance --input FILE` containing
`{invocationId,expectedExecutionId}`. Use the current unknown execution as the expectation
and a new invocation identity; keep that same invocation after an unknown reply. The owner
atomically retains the original admission and failure before dispatching the new creation.
Ordinary opening, watch and run without that input never replace the unknown. Inspect the
original with `amux toolkit inspect performance --execution-id ID`; `--failure-evidence` explicitly reads
retained private failure material. A known original Run keeps its existing reconciliation
path. New data does not prove the old creation failed or never ran.

Finite scripts may publish one `ToolkitResultDocument` through the original
`@agentmux/core/toolkit-result-channel` capability, ending a single JSON line with LF and EOF.
The public `@agentmux/core/toolkit-result-document` parser accepts optional
`capsules: [{label, capsuleId}]` (at most 16 distinct fixed-width object IDs) inside the same
document budget. Publish the ID returned by `capsule.create`, never a localhost URL or a
script-declared execution identity. The enclosing authenticated execution supplies the real
tool/configuration/execution provenance. Capsule references grant no authority; explicit
Open uses the original Capsule owner and Copy uses its `amux://capsule/<ID>` object link.
Reading or copying a result never reruns the tool. Keep uncertain original opens and query
their retained operation instead of opening a replacement.

The same finite-script document can include one optional `statusMetric`, for example
`{"label":"Quota remaining","value":42,"unit":"%"}`. Its value is a finite number or null
for unavailable. The label is at most 24 characters and the optional unit at most 12.
Inspect and watch return the original reading under its confirmed execution. Enable
`showStatusMetric` in the Toolkit Library or with
`toolkit update ID --input FILE` using
`{"changes":{"showStatusMetric":true},"expected":{"showStatusMetric":false}}`.
The status bar uses passive observation. A result without this field remains valid.

Use `settings inspect toolkit.performance` to discover the host metric toggles and
`toolkit.performance.networkInterface` for the chosen network link.
Read `toolkit.mobileConnection.showActiveDevices` and `toolkit.agentObservation.enabled`
with `settings inspect`. Change either with `settings set KEY true|false`.
The Phone connection count comes from `device ls`. Agent observation uses
`agent history --source native` for the selected Session's completed-turn output rate,
with its native elapsed turn duration.

A Custom TUI can wrap the same Capsule management CLI. Keep it a client: the tool's
`toolId`, `executionId` and terminal Run differ from Capsule's independent service Run.
Closing or stopping the tool does not stop that service. Core owns the service's saved
run intent and keepalive; a shell loop or a second HTTP owner in the tool does not.

For a one-shot status query, save an ordinary disabled Custom TUI with this shape, replacing
the workspace, installed CLI executable and endpoint with exact discovered values:

```json
{
  "name": "Capsule status",
  "icon": "terminal",
  "enabled": false,
  "statusBar": "icon",
  "mode": "tui",
  "workspacePath": "/absolute/tool/workspace",
  "script": "exec \"$1\" --endpoint \"$2\" capsule runtime inspect",
  "args": ["/absolute/installed/amux", "unix:/absolute/core/control.sock"]
}
```

Use `amux toolkit create <TOOL_ID> --input FILE` for that saved definition, then explicitly
enable it when the saved command should run under the original Toolkit authorization.
The example queries once and exits, retaining its terminal result; it does not install a
built-in tool or an interactive menu.
`capsule runtime inspect` needs no input. Explicit runtime start accepts
`{operationId,expectedRevision}` and stop also binds `expectedRun:{runId}|null`;
pass that JSON through `--input FILE|-` and read the actual leaf help before a mutation.
Preserve the original management operation after unknown results; inspect the runtime and
match its `operationId`. An absent or different operation does not confirm the original
action. Do not create a replacement Run. A remote endpoint is the original execution environment:
its loopback address is not a browser URL on this computer and grants no network access.

Read amux toolkit --help for the configuration/execution journey and the exact action's help
before running or changing a tool. Preserve the original operation after unknown results.
