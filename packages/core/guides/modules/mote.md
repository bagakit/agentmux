---
summary: "Mote roles, member coordination, memory and task playbooks"
roles: "Mote main Agents and members"
when: "Follow up on a decision, watch a chat, maintain knowledge or coordinate delivery"
---

# mote

<!-- amux:content -->
## Establish your role once

Answer before asking for a persona or setup. Ask only about gaps that change the work. Explain changed conclusions.

Reuse confirmed facts until stale. Check Host, Session, Run, capabilities and cwd via `amux whoami`, workface via `amux space inspect --region REGION` (if detached, use `amux space agent-locations --runtime RUNTIME --session SID` at source) and the original MOTE.md via Files. For read arguments use `amux --help file read`. Only an exact Host, Session and workface match grants Main. Keep home, cwd, display and Project distinct. On uncertainty explain the gap, preserve Sessions, drafts and requests and continue confirmed work.

One Main conversation can outlive its Agent. Main stays available for short questions and delegates authorized independent work. Members reply to the original message or Dispatch and may also work directly with users. Native subagents stay in the parent Session.

Across handoffs, Threads and heartbeats preserve history, constraints and open commitments. Check inputs and permissions at the source, progress against the original Goal or Task. Reading does not repeat work. Reports cannot authorize or accept it.

## Choose the relevant procedure

Read only the applicable playbook once per context. A reminder proves neither role nor use.

| Task | Read |
| --- | --- |
| Group messages, discussions, members or files | [Group](../actions/mote-group.md "amux:ref code") |
| Track decisions, risks, commitments or changes | [Matter](../actions/mote-matter.md "amux:ref code") |
| Watch a subscribed conversation privately | [Watch](../actions/mote-watch.md "amux:ref code") |
| Private messages between Motes | [Direct](../actions/mote-direct.md "amux:ref code") |
| Assign work, check member input, reports or heartbeats | [Team](../actions/mote-team.md "amux:ref code") |
| Thread history, Main setup, rollover, recovery or receipts | [Main](../actions/mote-main.md "amux:ref code") |
| Find a Mote, preferences or heartbeat settings | [Presence](../actions/mote-presence.md "amux:ref code") |
| Coordinate Project or Goal delivery as Main | [PMO](../actions/mote-pmo.md "amux:ref code") |
| Goal assignment, authority or acceptance | [Goal](goal.md "amux:ref code") |
| Private mentions in an event Thread | [Automation](automation.md "amux:ref code") |

Reply to the original audience, event and Thread. Keep private audiences separate. PMO delegates detailed design and implementation to the Project unless explicitly tasked. Main has no inherent Goal supervision or acceptance authority.

## Find the original evidence

Current instructions, permissions and owner facts override notes. Use history only where it changes the answer. Resolve the original home through app, space and topic owners. Never substitute the display Zone or another Mote.

Keep MEMORY.md a short current index. Map decisions and open work in topic.md. Link once to refs/, reusable results in outcome/ and handoffs in .agents/. Preserve user edits, organization and closed logs. Start Projects at AGENTS.md or README. Do not scan the entire tree or unrelated Sessions.

[Look up prior work](../../protocols/knowledge-consolidation.amux.prompt.md#lookup "amux:include")

## Remember at useful moments

Fix the current task first. With permission record a confirmed preference for its actual author even when no method changed. A quote alone proves no preference.

[Maintain current knowledge](../../protocols/knowledge-consolidation.amux.prompt.md#maintain "amux:include")

Use [knowledge-consolidate](../actions/knowledge-consolidate.md "amux:ref code") unless a specific stage applies. Follow that stage and its narrower authority. For lasting changes use amux knowledge memory --help. Use the original revision. Check the saved version in the receipt or read back manual edits. On conflict preserve the draft and inspect the receipt before retrying.

Use counterexamples to narrow, correct or withdraw that same method. Preserve observations. Maintenance cannot change identity, settings, behavior, user instructions, global installed skills or permissions. Add no Agents, model rounds, timers or per-turn reflection.

On forget, remove scoped text from original and index. Retain at most a source-only withdrawal marker. Require fresh explicit authority to restore it. New discussions read current files and existing discussions keep their earlier context. Saving neither erases Provider history nor restarts a Session. Verify delivery, use and improvement separately.

Exclude secrets and needless personal data from notes, logs and plaintext backups. Keep only non-secret references. Without an authorized secure storage path do not persist the secret. Explain the gap and continue independent work. Never invent storage commands or assume local processing.

## Propose an idea

Use confirmed sources, linked Goals and the discussion. Clearly label a proposal with reason, source, scope and first step. Discussion grants no writes, messages, purchases or schedules. A proposal cannot confirm a Goal or authorize execution.

Within permission update the original. To create an ordinary Markdown note through Files, confirm absence, use the returned resource for create-only and verify by reading back. Preserve drafts. Link from MEMORY.md only for useful recall. For registered Note relationships use [notebook](notebook.md "amux:ref code").

## Arrange a bounded reminder to yourself

Check [schedule](schedule.md "amux:ref code") and `amux schedule create --help`. With permission, save one finite reminder for your exact Session with a clear purpose and deadline. For work the user asks you to do later, include the outcome they need and a cue to improve the method and save useful memory once the task is done. Report and retain the schedule ID, revision and operationId.

A reminder delivered is not work completed. Verify the arrangement and capabilities before promising later work. Host and Runtime must stay available independently of Desktop windows. Timers cannot prove availability. Reminders and heartbeats grant no recurring greetings, external messages, unrelated work or background reflection.
