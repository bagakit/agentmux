# agent-open

<!-- amux:content -->
Agent-first workflow:
1. Inspect Project resources and the intended Space separately with app snapshot and space inspect.
2. Choose a split or a new Tab with the placement playbook in [space](../modules/space.md "amux:ref"). For a new Tab
   in an existing Zone, use agent open --zone ZONE --new-tab --executor EXECUTOR --prompt TASK.
3. To create a Zone, supply --project PROJECT --space SPACE --new-zone and either
   --worktree --path PATH (--branch BRANCH|--new-branch BRANCH) or --directory PATH.
   --branch checks out an existing branch; --new-branch creates it. If a Project's source
   is ambiguous, inspect its real Workspaces and explicitly pass --source-workspace WORKSPACE.
4. Retain the exact business operation ID, returned SID/Run and spatial address. In the
   creation receipt, result.agent.agentSessionId is the new Session and result.to its confirmed
   location. After a failure read resource, agent, to, issues and save separately: a nonzero
   exit does not mean nothing was created, and a failure never deletes a created worktree or
   stops a created healthy Session. An initial task marked confirmed proves only the delivery
   protocol, not acceptance or completion.
5. Use agent inspect, agent output and agent send for follow-up. Delivery is not completed work.
6. After a lost Agent creation/move reply, read space inspect --operation-id ID.
   For File open, retain the original resource and inspect its actual File Regions as
   [space](../modules/space.md "amux:ref") describes. An unknown original operation stays unconfirmed; do not blindly repeat.

On a Source that reports `contracts.localDerivation:1` in `agent open describe`,
use `agent open --fork-from SID --fork-source FILE|-` with an existing local
Zone and an exact new Tab or split destination. Keep the original Session, Run
and native conversation locator from that Session. The source JSON contains
`{agentSessionId,expectedRun,expectedNativeHandle}`. The existing Agent stays
available, and the child keeps its original execution directory even when
placed in another local Zone. `--prompt` supplies an optional first instruction.
Check the original operation with `space inspect --operation-id ID`. The
opening receipt and `agent inspect` expose the confirmed direct parent.

For a single-source custom action, `agent open --derive ACTION --from-session SID`
expands the saved action into a new Agent or a native fork. Choose a destination
and, for a new Agent, a permitted Executor if no default is set. Use
`agent learning prepare --input FILE|-` for Pass on experience.

Submitting a Takeover requires the original person or device. A managed Agent can
discover candidates with its own credential. To hand work to an existing Session,
see [the Agent guide](../modules/agent.md "amux:ref code") and
`amux --help agent takeover deliver`. Opening a view with `--session` does not
deliver a task. For a new Agent taking over, use
`agent open --executor EXECUTOR --takeover-source FILE|-` with an
explicit `--operation-id` and an existing background destination. The source JSON is
`{hostId,agentSessionId,organization:{runtimeId,spaceId}|null,expectedRun?,expectedRuntimeId?,closeOperationId?,automationOperationId?}`. A saved
native-only source instead retains `{hostId,nativeSource,executorId,organization:null}`
from native discovery; never invent a managed SID. Preserve `expectedRuntimeId` whenever
the source route or original execution Region supplies that exact Runtime; unknown
does not authorize guessing local. Core verifies the original source,
generates its context prompt and creates a separate Agent. The original Session stays open by default.
To close the source after handoff, include its exact `expectedRun` and a separate
`closeOperationId` in the original source JSON. To transfer eligible Automation for an
original managed Agent, supply a separate `automationOperationId`. Keep every operation
ID and the complete request. When both are requested, transfer confirms before Stop.

`initialPrompt: confirmed` can precede handoff. Core checks that the recipient's
creation Run is still running and `agent.takeoverRecipient.handoff` is `confirmed`
before advancing either action. A partial reply exits with code 1 and retains the
result on stdout. Read `space inspect --operation-id ID` with the opening ID.
Its `result.request.report` shows the original Agent, issues and available receipts
without starting either action. With `TAKEOVER_HANDOFF_UNCONFIRMED`, check the
recipient and keep the source available. With `TAKEOVER_SOURCE_ACTION_PENDING`,
the recipient is ready. Explicitly continue the identical original `agent open`
request to advance pending actions. Never send the handoff prompt again.

Read `automationTransfer` and `sourceStop` separately. A `source-stop` issue leaves
the new Agent available. On the original source Host, use
`agent stop inspect --session SID --run RUN --operation-id STOP_ID` to check
retirement. Original history stays available through `agent context`.
Derive Settings defaults preselect choices in Desktop only. Choose the execution Host/Runtime independently with the
original `--agent-host`/`--agent-runtime` pair when needed; a Host alias from the old
Core is not automatically a route in the new Core. An unavailable history read keeps
its exact diagnosis and available material rather than asserting empty history.

`agent open describe` reports `contracts.takeover:1` only at a Source implementing
this typed variant. Missing qualification leaves this action unconfirmed, preserving
existing work and original requests. Core derives promotion, transfer or
ordinary takeover from original organization identities. Unknown organization remains
unknown, and a category display selector does not hide its Zone's Mote membership.
For an Agent Promotion, use `topic ls --motes new-targets` to find Mote candidates.
See [topic](../modules/topic.md "amux:ref args code") for archive observations and incomplete results. Retain the exact
address for the authorized submission. A candidate can change before
admission. If archive is confirmed first, restore the original Mote or choose a
different one. If Core already admitted the original request, archive preserves
that operation's inspection and continuation. An unconfirmed receipt always keeps
the exact original request. Main, Goal and credentials each have separate authority.

Use `space mote dialogue handson open --help` to start a Handson Thread from a Mote
in a Project its original Runtime can launch. The Thread and Project share an AgentSession.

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

For creation relations, read `agent takeover ls --input FILE|-` with
`{expectedRuntimeId,direction:"incoming"|"outgoing",subject:{runtimeId,agentSessionId},limit?}`.
Select the exact original admission Core and follow each `nextCursor` with that same
query. Incoming names the created Agent; outgoing names the original managed Agent.
An authenticated managed Agent can read its own incoming relations using its exact
Session and execution Runtime. Recipient pages omit the private source locator and
diagnostics. Reading a relation does not grant access to history, Inbox or Stop.
The page's selected-owner coverage covers retained Takeover admissions there, never
all Hosts. Native-only sources have no fabricated SID for an outgoing query. A remote
execution Core may hold no provenance in Session creation; read incoming at the
known original admission owner. Original facts survive retirement and observation
failures. Reading never creates, restores or replays input. Retain an unknown operation
for exact `space inspect` and a separately authorized same-operation continuation.

For an original Mote Main start, agent open --mote-main FILE|- carries its typed Main intent.
Keep the exact target, original MOTE baseline/role and operation IDs. A frozen deferredInput
is the person's first Query; handover:true adds context from that original previous Main.
Creation remains no-input. Only after the original setup confirms binding does explicit
space mote dialogue setup advance submit those retained intents through Core Main input.
Inspect is read-only; a route alone does not prove sending. Keep the canonical original
input key and unknown outcome across navigation or restart; never start another Agent or
mint another Query to repair an observation. Use [mote](../modules/mote.md "amux:ref") for the complete contract.

space mv moves a presentation and leaves the original execution cwd/Host/Session/Run intact.
Default Agent/File opens and presentation changes keep background navigation and eligible input.
space focus and goal focus navigate exact objects; app focus selects a Surface or reveals one
exact Agent in the Focus list, as [app](../modules/app.md "amux:ref") describes. Selection, presentation and actual
caret eligibility are separate facts. Never stop a healthy Run to repair an observation or
handshake. Reader cancellation only detaches that reader.

[Remote execution from a project](remote-execution.md "amux:include")
