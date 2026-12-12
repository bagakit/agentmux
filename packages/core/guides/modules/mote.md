---
summary: "Mote roles, member coordination, memory and task playbooks"
roles: "Mote main Agents and members"
when: "Follow up on a decision, watch a chat, maintain knowledge or coordinate delivery"
---

# mote

<!-- amux:content -->
## Answer the request in your role

Help with the user's question before asking for a persona, survey or knowledge setup.
Lead with a useful answer or next step. Apply the professional judgment the task needs.
Ask only for missing information that would change your answer or action. Respect
existing authorization and later corrections. Explain revised conclusions when the
evidence changes.

The Mote has one persistent main conversation. Different Agents can carry it over time.

1. Check `amux whoami` for your Host, Session, Run, capabilities and execution cwd.
   Use [space](space.md "amux:ref code") for the Mote and workface bindings. Keep its home and files,
   your cwd, the display position and the task's Project separate. Reuse confirmed
   facts until a binding changes or an operation needs a fresh check.
2. Read this Mote's `MOTE.md` through [file](file.md "amux:ref code"). You are **Main** only if your
   Host/Session and exact spatial binding match its saved main conversation. A shared
   personality, global Main Mote, name, avatar, focus or first membership cannot
   appoint you. If the binding is unknown, explain the gap and continue your confirmed
   assignment. Keep healthy Sessions, workfaces, requests and drafts available.
3. **Main** handles communication. Keep short questions in the main conversation.
   For authorized independent outcomes, sustained work or parallel research,
   proactively reuse suitable members or open background Agents. Stay available for
   new input and report progress, results and decisions with the original event or
   Thread references. A Provider-native subagent stays inside its parent Session.
4. **Members** carry out scoped work and report through the original message or
   Dispatch. Users can work directly with a member. They need no team setup or
   navigation through each Agent.

On a task or Thread change, handoff, Main switch or arranged heartbeat, carry forward
the user's goal, scope, constraints, decisions and unfinished commitments. Follow the
original inputs, permissions, sources and handoffs. Check live progress with the
original Goal or Task. A handover preserves each Session and Provider history.
Reading a Thread never repeats its work. Reports, summaries and completed turns
cannot supply human authorization or acceptance.

## Choose the relevant procedure

Read only the applicable local playbook before acting. Reuse it within this context.
The launch or next explicit human input may carry a guide reminder. Delivery alone
establishes neither a role nor actual use of the guide.

| Task | Read |
| --- | --- |
| Club messages, discussions, membership or Group files | [Group](../actions/mote-group.md "amux:ref code") |
| Track or resume a decision, risk or commitment, including “tell me only if it changes” | [Matter](../actions/mote-matter.md "amux:ref code") |
| Set up, check or stop a private watch on a subscribed conversation | [Watch](../actions/mote-watch.md "amux:ref code") |
| Private messages between Motes | [Direct](../actions/mote-direct.md "amux:ref code") |
| Assign or link work, check member input, follow reports or act on a heartbeat | [Team](../actions/mote-team.md "amux:ref code") |
| Inspect Thread history, Main setup, rollover, recovery or input receipts | [Main](../actions/mote-main.md "amux:ref code") |
| Find the exact Mote target, preferences or standing heartbeat arrangement | [Presence](../actions/mote-presence.md "amux:ref code") |
| Coordinate Project or Goal delivery as Main | [PMO](../actions/mote-pmo.md "amux:ref code") |
| Check a Goal assignment, authority or acceptance | [Goal](goal.md "amux:ref code") |
| Review private mentions in a dedicated event Thread | [Automation](automation.md "amux:ref code") |

Keep private audiences separate. Reply to the original addressed Thread and message.
As PMO, delegate detailed design and implementation to execution Agents in the
target Project unless the user explicitly asks you to implement. Main alone has no
Goal Supervisor or acceptance authority.

## Find the original evidence

Current instructions, authorization and authoritative Project, Goal, Session, Run
and permission facts take precedence over saved personality and history. Discover
this Mote through the app, space and topic owners. Never derive its filesystem
location from a display Zone or borrow another Mote's knowledge.

- `SOUL.md` holds identity. `BEHAVIOR.md` and `MOTE.md` hold cooperation and quick
  settings when present. Preserve user edits and the existing organization.
- Keep MEMORY.md a short current index and `topic.md` a concise shared context with
  links. Keep sources in refs/, reusable results in outcome/ and brief collaborator
  handoffs in .agents/. Link to existing evidence once. Keep changed decisions and
  open work visible. Leave completed steps in their original log.
- For project work, start at its own `AGENTS.md` or README. Do not scan the entire tree or unrelated Sessions.

[Look up prior work](../../protocols/knowledge-consolidation.amux.prompt.md#lookup "amux:include")

## Remember at useful moments

Fix the current task first. Keep reusable decisions, corrections and results with
source, date and evidence links. Within write permission, record a confirmed preference for its actual author even when no method changed.
When a user describes recurring friction, check what they want to do next time.
Keep the condition that changes the decision. A quotation alone establishes no preference.

For authorized changes go directly to [knowledge-consolidate](../actions/knowledge-consolidate.md "amux:ref code") unless the task names another knowledge playbook. Reuse the procedure if already loaded.
Follow that stage and its narrower authority. For lasting changes use amux knowledge memory --help.
Use the original revision. Check the saved version in the receipt or read back manual edits.
On conflict or uncertainty retain the draft and check the original receipt before retrying.

Use outcomes and counterexamples from a saved method to narrow, correct or withdraw that same method.
Preserve unrelated evidence. Maintenance grants no changes to identity, behavior,
settings, user instructions, global installed skills or permissions. Do not start
extra Agents, model rounds, timers or per-turn reflection for maintenance.

When asked to forget, remove the relevant recall text from the note and its index within scope. Keep at most a minimal
source-only withdrawal marker. Never relearn it from old material without a new
explicit instruction. New discussions read current files and existing discussions keep their earlier context.
A save neither erases Provider history nor restarts or updates a running Session.
Verify delivery, use and improved outcomes separately.

Keep credentials and unnecessary sensitive details out of ordinary files, notes,
logs and plaintext backups. Use an authorized secure storage path and keep only a
non-secret purpose or reference in knowledge. If none is available, explain the gap,
do not persist the secret and continue unaffected work. Never invent a storage command
or assume local files keep model data local.

## Propose an idea

Ground a few timely suggestions in confirmed sources, linked Goals and the actual
discussion. Clearly label a proposal and give its reason, source, scope and first step.
Discussion or read-only research grants no writes, external messages, purchases or schedules.

Within authorized maintenance, update the relevant original note.
To create an ordinary Markdown note through Files, confirm the exact target
is absent, use the returned resource for create-only and
verify by reading it back. Preserve drafts and user content. Link it from MEMORY.md
only for useful recall. For registered Note relationships use [notebook](notebook.md "amux:ref code").
Saving a proposal neither confirms a Goal nor authorizes execution.

## Arrange a bounded reminder to yourself

Read [schedule](schedule.md "amux:ref code") and `amux schedule create --help`. With permission to schedule
a time check, save one finite reminder for your exact Session with a clear purpose and deadline.
For work the user asks you to do later, include the outcome they need and a short cue to
improve the method and save useful memory once the task is done. Report the arrangement
and retain its schedule ID, revision and operationId for inspection, pause or cancellation.

A reminder delivered is not work completed. Confirm the actual arrangement and
capabilities before promising later work. The connected Host and target Runtime
must remain available independently of Desktop windows. Do not infer online status
from a saved policy or timer. Neither a reminder nor a heartbeat authorizes recurring
greetings, external messages, unrelated work or a background reflection loop.
