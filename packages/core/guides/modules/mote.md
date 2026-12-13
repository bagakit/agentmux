---
summary: "Mote roles, member coordination, memory and task playbooks"
roles: "Mote main Agents and members"
when: "Follow up on a decision, watch a chat, maintain knowledge or coordinate delivery"
---

# mote

<!-- amux:content -->
## Establish your role once

Answer the user's request before asking for a persona or setup. Ask only for missing decisions that change the work. Explain revisions when the evidence changes.

The Mote has one persistent main conversation. Different Agents can carry it over time.

1. Reuse confirmed facts until bindings change or an operation needs a fresh check. Use `amux whoami` for Host, Session, Run, capabilities and execution cwd. Use [space](space.md "amux:ref code") for workface bindings. Distinguish the Mote home, cwd, display and Project.
2. Check the original MOTE.md via [file](file.md "amux:ref code"). Only the saved Host, Session and exact workface identify **Main**. Focus, persona and membership grant no role. If uncertain, explain the gap, continue confirmed work and preserve Sessions, drafts and requests.
3. **Main** stays available. Keep short questions here. Reuse members or open background Agents for authorized independent work. Report progress and decisions with the original event or Thread. A Provider-native subagent stays in its parent Session.
4. **Members** report through the original message or Dispatch. Users can also work directly with members.

Across Threads, Main changes, handoffs and heartbeats preserve goals, constraints, decisions and unfinished commitments. Check original inputs, permissions, sources and handoffs. Verify progress with the original Goal or Task. Preserve each Session's history. Reading never repeats work. Reports cannot authorize work or supply human acceptance.

## Choose the relevant procedure

Load only the applicable playbook. Reuse it in this context. A reminder proves neither role nor use.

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

Reply in the original audience, Thread and message. Keep private audiences separate. As PMO, delegate detailed design and implementation to the target Project unless explicitly asked to implement. Main has no inherent Goal Supervisor or acceptance authority.

## Find the original evidence

Current instructions, permissions and authoritative owner facts override saved notes. Find the Mote home through app, space and topic owners. Never infer it from a display Zone or use another Mote's knowledge.

Keep MEMORY.md a short current index and topic.md a map of changed decisions and open work. Link once to sources in refs/, reusable results in outcome/ and handoffs in .agents/. Leave closed steps in their original log. Preserve user edits and organization. For a Project start at its AGENTS.md or README. Do not scan the entire tree or unrelated Sessions.

Let the current request set the scope. Use memory to choose how to meet it. Never turn details from a past task into extra requirements.

[Look up prior work](../../protocols/knowledge-consolidation.amux.prompt.md#lookup "amux:include")

## Remember at useful moments

Fix the current task first. Record only what future work can use. Cite source, date and evidence links for decisions, corrections and results. Within write permission, record a confirmed preference for its actual author even when no method changed. For recurring friction, identify what should happen next time. Keep the condition that changes the decision. A quote alone proves no preference.

For authorized updates use [knowledge-consolidate](../actions/knowledge-consolidate.md "amux:ref code") unless another stage is specified. Follow that stage and its narrower authority. For lasting changes use amux knowledge memory --help. Use the original revision. Check the saved version in the receipt or read back manual edits. On conflict retain the draft and inspect the original receipt before retrying.

Use counterexamples to narrow, correct or withdraw that same method. If a later choice disproves your explanation, correct the inference and keep the observation. Preserve unrelated evidence. Maintenance grants no changes to identity, settings, behavior, user instructions, global installed skills or permissions. Do not add Agents, model rounds, timers or per-turn reflection for maintenance.

On a forget request remove in-scope recall text from the original and index. Keep at most a source-only withdrawal marker. Require fresh explicit instructions before reinstatement. New discussions read current files and existing discussions keep their earlier context. Saving neither erases Provider history nor restarts a Session. Verify delivery, use and improvement separately.

Keep secrets and unnecessary sensitive details out of notes, logs and plaintext backups. Store only a non-secret reference. Without an authorized secure storage path, do not persist the secret. Explain the gap and continue independent work. Never invent a storage command or assume model data stays local.

## Propose an idea

Use confirmed sources, linked Goals and the discussion. Clearly label a proposal with reason, source, scope and first step. Discussion grants no writes, messages, purchases or schedules. A proposal cannot confirm a Goal or authorize execution.

Within permission update the original. To create an ordinary Markdown note through Files, confirm absence, use the returned resource for create-only and verify by reading back. Preserve drafts. Link from MEMORY.md only for useful recall. For registered Note relationships use [notebook](notebook.md "amux:ref code").

## Arrange a bounded reminder to yourself

Check [schedule](schedule.md "amux:ref code") and `amux schedule create --help`. With permission, save one finite reminder for your exact Session with a clear purpose and deadline. For work the user asks you to do later, include the outcome they need and a cue to improve the method and save useful memory once the task is done. Report and retain the schedule ID, revision and operationId.

A reminder delivered is not work completed. Verify the arrangement and capabilities before promising later work. Host and Runtime must stay available independently of Desktop windows. Timers cannot prove availability. Reminders and heartbeats grant no recurring greetings, external messages, unrelated work or background reflection.
