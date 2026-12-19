# agent-open

<!-- amux:content -->
## Choose the destination and verify the result

1. Inspect Project resources with `app snapshot` and display locations with `space inspect`.
   Read [space](../modules/space.md "amux:ref code") before choosing a split or a new Tab.
   Select the exact Executor with `settings executors ls` or the target Host's
   `settings executors discover --host HOST`. Before a prompt-bearing creation,
   read `agent input epoch --host HOST` at the input owner. Keep its `--input-epoch`
   and `--input-runtime` when supplied. Never substitute a new epoch on retry.
2. For a new Tab in an existing Zone, use
   `agent open --zone ZONE --new-tab --executor EXECUTOR --prompt TASK --operation-id OP`.
   Only ordinary creation can add a Zone. Select a directory or worktree with the
   new Zone flags in `amux --help agent open`. Use `--branch` for an existing branch
   or `--new-branch` to create one. Where several Workspaces could supply the
   Project, inspect them and select one with `--source-workspace`.
3. Retain the operation ID, `result.agent.agentSessionId`, Run and `result.to`.
   Even on failure, check `resource`, `agent`, `to`, `issues` and `save` separately.
   Keep created worktrees and healthy Sessions. After a lost reply, read
   `space inspect --operation-id OP` before any further action. Never repeat
   an uncertain creation or first input.
4. A confirmed initial prompt proves delivery only. Use `agent inspect` and
   `agent output` to follow progress. For further communication read
   [message](../modules/message.md "amux:ref code").

Opening defaults to the background. `space mv` preserves execution cwd, Host, Session
and Run. Use `space focus` or `goal focus` to navigate to an object and
[app](../modules/app.md "amux:ref code") to select a Surface or reveal an Agent in Focus.
Verify selection, presentation and eligible input separately. A failed observation
or handshake never authorizes Stop. Cancelling a read releases only that reader.

## Fork or derive from one Agent

On a Source that reports `contracts.localDerivation:1` in `agent open describe`,
use `agent open --fork-from SID --fork-source FILE|-` with an existing local
Zone and an exact new Tab or split destination. Keep the original Session, Run
and native conversation locator from that Session. The source JSON contains
`{agentSessionId,expectedRun,expectedNativeHandle}`. The existing Agent stays
available, and the child keeps its original execution directory even when
placed in another local Zone. `--prompt` supplies an optional first instruction.
Check the original operation with `space inspect --operation-id ID`. The
opening receipt and `agent inspect` expose the confirmed direct parent.

A managed Agent can derive only from itself. Use `agent open --derive ACTION
--from-session SID` with an explicit destination. Check the saved action with
`settings derived-actions inspect ACTION`. It must accept one Agent. For a new
Agent, `inputConditions` must allow one conversation reference. Omitted conditions
allow references. Choose an allowed Executor unless a default is saved. For Pass
on experience use `agent learning prepare --input FILE|-`.

## Take over a task

Submitting a Takeover requires the original person or device. A managed Agent can
discover candidates with its own credential. To hand work to an existing Session,
see [the Agent guide](../modules/agent.md "amux:ref code") and
`amux --help agent takeover deliver`. Opening a view with `--session` does not
deliver a task.

Before a new Takeover check `contracts.takeover:1` on the Source with
`agent open describe --runtime RUNTIME`. Missing qualification leaves the new
action unconfirmed and preserves existing work and original requests.
Desktop Derive settings only preselect choices. If execution is remote, confirm
the original `--agent-host` and `--agent-runtime` in the new Core's namespace.

Use `agent open --executor EXECUTOR --takeover-source FILE|-` with an explicit
`--operation-id` and an existing background destination. Use the source JSON in
`amux --help --full agent open`. Preserve its original organization. Use the exact managed SID or the saved native locator
and Executor for native-only history. Retain `expectedRuntimeId` whenever the
source route or execution Region supplies it. Never invent a SID or assume local.
Core verifies the source, generates context and creates a separate Agent.
The source stays open by default.

To close the source after handoff, include its exact `expectedRun` and a separate
`closeOperationId` in the original source JSON. To transfer eligible Automation for an
original managed Agent, supply a separate `automationOperationId`. Keep every operation
ID and the complete request. When both are requested, transfer confirms before Stop.

`initialPrompt: confirmed` can precede handoff. Core checks that the recipient's
creation Run is still running and `agent.takeoverRecipient.handoff` is `confirmed`
before advancing either action. Confirmation requires `launch-carried`,
`terminal-confirmed` or `native-admitted` in `agent.takeoverRecipient.initialInput`.
Input status alone cannot authorize source actions. A partial reply exits with code 1 and retains the
result on stdout. Read `space inspect --operation-id ID` with the opening ID.
Its `result.request.report` shows the original Agent, issues and available receipts
without starting either action. With `TAKEOVER_HANDOFF_UNCONFIRMED`, check the
recipient and keep the source available. With `TAKEOVER_SOURCE_ACTION_PENDING`,
the recipient is ready and a selected action still lacks its receipt.
Desktop automatically rechecks retained requests, including after reopening.
For other clients, use `amux agent takeover advance --input FILE|-` with JSON
`{expectedRuntimeId,request}`. Supply the original admission Runtime and the
complete unchanged public opening request, including its operation ID.
Core only advances the selected actions for that admission. It rechecks the
recipient before each step, reuses existing receipts and respects cancellation.
This command cannot create another Agent or send the handoff prompt again.

Read `automationTransfer` and `sourceStop` separately. A `source-stop` issue leaves
the new Agent available. On the original source Host, use
`agent stop inspect --session SID --run RUN --operation-id STOP_ID` to check
retirement. Original history stays available through `agent context`.
Keep any history diagnosis alongside the available material.

### Find a creation relationship

For creation relations, read `agent takeover ls --input FILE|-` with
`{expectedRuntimeId,direction:"incoming"|"outgoing",subject:{runtimeId,agentSessionId},limit?}`.
Select the exact original admission Core and follow each `nextCursor` with that same
query. Incoming names the created Agent; outgoing names the original managed Agent.
An authenticated managed Agent can read its own incoming relations using its exact
Session and execution Runtime. Recipient pages omit the private source locator and
diagnostics. Reading a relation does not grant access to history, Inbox or Stop.

Coverage is limited to retained admissions on that Core. Native-only sources
lack an outgoing SID. A remote execution Core may lack creation provenance.
Read incoming at the known admission owner. Relations survive retirement and
observation failures. Reading never creates, restores or replays input. Inspect
unknown outcomes before separately authorized same-operation continuation.

## Promote to a Mote or start Main

Core distinguishes promotion, transfer and ordinary Takeover by original organization.
Keep unknown organization explicit. Category display cannot hide Mote membership.

For an Agent Promotion, use `topic ls --motes new-targets` to find Mote candidates.
See [topic](../modules/topic.md "amux:ref args code") for archive observations and incomplete results. Retain the exact
address for the authorized submission. A candidate can change before
admission. If archive is confirmed first, restore the original Mote or choose a
different one. If Core already admitted the original request, archive preserves
that operation's inspection and continuation. An unconfirmed receipt always keeps
the exact original request. Main, Goal and credentials each have separate authority.

Consult `amux --help space mote dialogue handson open` to start a Handson Thread from a Mote
in a Project its original Runtime can launch. The Thread and Project share an AgentSession.

### Initial Main through Takeover

For the initial Main, start with a local Mote whose original home and Space binding
have been confirmed. Desktop's Promotion can prepare this Mote before submission.
`agent open` uses the prepared address. Combine `--takeover-source` and `--mote-main`
with its exact home and unbound MOTE baseline. The saved preparation retains the
Mote and original intent. An original Core admission is required for continuation
while new promotions are disabled.
The selected Executor starts the Agent and becomes the saved default when unset.
Core advances the original Main setup and includes File Base initialization in the
first Takeover task. Inspect the original space operation and Main setup after an
uncertain result. `bindingNext: advance` allows continuing the same operation
with its original inputs. `inspect` means the Files effect still needs checking.
`settings` leaves the created Agent available and directs a separate decision
to the current Mote settings. Inspection does not submit a File write.
The Main setup receipt marks the initial Takeover and keeps its frozen task and
context at the original owner. Cancel using the complete original request with
its Main intent. A confirmed cancellation prevents any Main binding not yet
dispatched and preserves the created Agent and any existing binding.

### Ordinary Main start

For an original Mote Main start, agent open --mote-main FILE|- carries its typed Main intent.
Keep the exact target, original MOTE baseline/role and operation IDs. A frozen deferredInput
is the person's first Query; handover:true adds context from that original previous Main.
Creation remains no-input. Only after the original setup confirms binding does explicit
space mote dialogue setup advance submit those retained intents through Core Main input.
Inspect is read-only; a route alone does not prove sending. Keep the canonical original
input key and unknown outcome across navigation or restart; never start another Agent or
mint another Query to repair an observation. Use [mote](../modules/mote.md "amux:ref") for the complete contract.

[Remote execution from a project](remote-execution.md "amux:include")
