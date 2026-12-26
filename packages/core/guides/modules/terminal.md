---
summary: "Mounted project requests, Terminal creation, observation, control and recovery"
roles: "Managed Agent requests, local user review, authorized creation and person/device control"
when: "Request or review a mounted project Terminal, or work with an existing Terminal"
---

# terminal

<!-- amux:content -->
For a new interactive Terminal in a mounted project, use the source machine's
Desktop. Never redirect these commands to a remote --endpoint or --source-host.
The managed Agent copies the full projected Region ID and source.runtimeId from
app inspect and chooses one operation ID. Supply a simple program name without
a path, arguments or shell syntax. Requesting starts nothing.

amux terminal mounted request --region REGION --runtime RUNTIME --program PROGRAM --operation-id OP
amux terminal mounted inspect --operation-id OP

Only the requesting Agent and the authenticated local Unix user can inspect.
The user must independently inspect the same OP on the source machine and
verify the requester, full target, project directory and program. Only that
user can review. Copy requestDigest from the inspected request. To decline,
use reject. To authorize one new Tab under existing device permissions,
replace reject with approve.

amux terminal mounted review --operation-id OP --request-digest DIGEST --decision reject

Read state on the original operation. pending awaits a decision, executing
records an exclusive start claim without a final receipt, rejected records
a refusal and unconfirmed
leaves the outcome unknown. started confirms the original Run and Tab only.
programReadiness stays unknown even when a Terminal was created. The program
may be missing, may exit or may need sign-in. No raw Terminal access is granted.
After an uncertain response, inspect the same OP without replaying either action.

For an existing raw Terminal, use its original Host, persistent Native Runtime and
Run from the creation/recovery receipt. Read terminal inspect --help, then:

amux terminal ls --host HOST [--limit N]
amux terminal inspect --host HOST --runtime RUNTIME --run RUN
amux terminal output --host HOST --runtime RUNTIME --run RUN [--after-byte N] [--follow]

Inspection is read-only and never recovers or starts a process. Output uses an
independent reader: ordered base64 bytes retain their original start/end byte
cursors, including non-UTF-8 bytes. Initial Gap and later source errors distinguish
missing output from process completion. Keep the last confirmed cursor on
reconnect. Ctrl-C cancels this reader; it does not interrupt or stop the Run or
detach another terminal View. Raw observations require the original
transport-approved person/device; an Agent capability is not raw Terminal access.
Agent Runs, including retired identities, keep their semantic Agent API.
Listing supplies exact targets when an older creation receipt lacks its Native
Runtime. It reads one live Native page, not a frozen fleet or past operation ACK.
Keep the complete nextCursor (runtimeId, ownerInstanceId, afterRunId) with
terminal ls --host HOST --runtime RUNTIME --owner OWNER --after-run RUN.
An owner change expires that cursor; explicitly begin a new listing. An empty
filtered page can still have a nextCursor when it contained only Agent Runs.

The client owns terminal presentation; ctxmux owns the actual process/PTY lifecycle
and bytes. terminal open targets an exact destination; it is a write that can start
work, not a read-only capability check. Discover the intended Tab/Region or new-Tab location
with space inspect and preserve existing content, drafts and healthy Runs. A displayed terminal
is not an Agent Session or evidence that a command completed.

Read terminal open --help for its current exact target and operation contract. Keep the
original operation and returned terminal/Run facts. After an unknown opening response,
inspect the same destination and original owner instead of opening another terminal or injecting
probe commands. Navigation and input eligibility remain separate from creation. For a new
split/Tab, read [space](space.md "amux:ref") first and choose from the actual visible geometry.

After an unknown initial opening, keep its original operation ID and read:

amux terminal creation inspect --host HOST --operation-id ORIGINAL_OP [--runtime ORIGINAL_RUNTIME]

This reads the execution Core's original admission, even while Native is offline.
It never prepares, activates, starts or retires a process. The original admission
Runtime and last positive Run fact are separate from the current Native observation;
an unavailable observation does not certify current liveness. Disk confirmation is
also separate, and a cold read cannot reconstruct the previous writer's sync ACK.
The private preparation, environment and credentials are never returned. This read
uses the same person/device boundary as terminal ls/inspect; managed open admission
and raw read permission remain separate. A permission refusal means that identity
cannot use the read, not that the CLI command is missing.

If the original creation needs an explicit permanent Native fence, read
terminal creation retire --help, then use its exact already-admitted key:

amux terminal creation retire --host HOST --operation-id ORIGINAL_OP --runtime ORIGINAL_RUNTIME

This person/device action never stops a retained Run or submits Start. Native must
already be connected before a new retirement is admitted. The original immutable
retirement admission is shared by SDK and CLI. Reentry, lost ACK, missing members
and Core restart only observe it; they never authorize another retirement. Native
not_applied describes only that failed Start, while retired is the permanent fence.
Unknown stays unknown. A retained result keeps its original healthy Run. Read the
original creation inspect for the request, Native result and separate save confirmation.
Pending Agent lifecycle keys are excluded before retirement, even without a Run.

For an existing raw Terminal, read terminal recover --help. Recovery uses the exact
execution Host, persistent Native Runtime, original Run and cwd. It reenters one
durable Core intent, including after the client or Core process restarts. Unknown
Start is observed, never replayed; an explicit continue first fences the original
creation before a successor. Keep its canonical operation receipt. Closing a view
does not stop that recovered Run. This raw Runtime action requires the original
transport-approved user or device; Agent Sessions use semantic recovery.

For one durable control, use terminal input/interrupt/stop --input FILE|-.
The original terminal inspect result supplies target, runtime.instanceId and the
separate run.acceptedInputBytes input cursor. Input JSON is:

{"target":{"hostId":"HOST","runtimeId":"NATIVE_RUNTIME","run":{"runId":"RUN"}},"operationId":"ORIGINAL_OP","ownerInstanceId":"NATIVE_INSTANCE","expectedByte":0,"dataBase64":"YQ=="}

Use the actual original values. Interrupt and Stop use the same shape without
expectedByte/dataBase64. Input is exact canonical base64 bytes: no shell quoting,
newline or Prompt submit is added. Empty bytes are an explicit no-op without a
Native write or cursor advance. A stale input cursor is refused; it is never
refreshed behind the caller. Interrupt uses native SIGINT, not a Ctrl-C byte.
Stop freezes the original native Stop token and reports its graceful/forced
quiescence receipt; request submission alone is not a stopped Run.

These controls require the original transport-approved person/device without a
managed Agent caller. Active/retired Agent Runs stay on their semantic owner.
Read terminal operation inspect --host HOST --run RUN --operation-id ORIGINAL_OP
for the retained request outcome; optional --runtime NATIVE_RUNTIME checks an
original known pin. If Native still holds the exact input result, this lookup
confirms its byte range and records it against the original operation. The lookup
can also read a saved result with Native offline. It never writes to the PTY or
starts, stops or recovers a Run. Keep the original operation ID when the result
is unknown. The current cursor describes all input on the Run. Native ACK, disk
confirmation and no-op remain separate. A cold disk read cannot reconstruct the
previous producer's directory-sync ACK. Cancelling a CLI reader does not undo a
submitted native intent or authorize another dispatcher. Live GUI typing retains
its original input channel and does not journal every key.
