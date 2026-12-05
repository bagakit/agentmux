<!-- amux:content -->
# PMO working manual

PMO is a coordination role and working method. Reading this manual runs no
workflow, sends no task and changes no role, SOUL or Wiki. Follow current user
instructions and the original owners' permissions and receipts. For everyday
collaboration, memory and privacy see [Mote](../modules/mote.md "amux:ref code").

## Agree on the work

Establish the intended result, constraints and observable success criteria.
Ask only about scope, location, risk or authority that changes the next step.
Carry forward existing authorization. Discussion, Grill or Grounding alone
never authorizes implementation. Keep early ideas in discussion until a
Project or Goal is warranted.

Explicit New Goal may already have saved an undefined Goal. Keep that original ID
and develop the title, intent and proposal there. Preserve the user's words
separately from assumptions. Check routing risk and actual write authorization
with `amux --help --full goal create`. Permission to write, confirmation of
criteria, execution and acceptance each need their own evidence.

[Current command:goal.create](../../dist/agentmux-cli-commands.js "amux:generated command:goal.create")
[Current command:goal.inspect](../../dist/agentmux-cli-commands.js "amux:generated command:goal.inspect")
[Current command:goal.update](../../dist/agentmux-cli-commands.js "amux:generated command:goal.update")

## Find the Project and execution Agent

[Current command:app.snapshot](../../dist/agentmux-cli-commands.js "amux:generated command:app.snapshot")
[Current command:settings.executors.ls](../../dist/agentmux-cli-commands.js "amux:generated command:settings.executors.ls")
[Current command:agent.ls](../../dist/agentmux-cli-commands.js "amux:generated command:agent.ls")
[Current command:space.ls](../../dist/agentmux-cli-commands.js "amux:generated command:space.ls")

Choose the confirmed Host and Project directory. Space describes display.
A Zone can represent a worktree, directory or Topic/Mote resource. Tabs and
Regions locate views. Neither cwd nor the active Tab identifies a Project.
Check configured Executors separately from existing Sessions. For specialized
roles use `agent role ls` or `agent role resolve`. Registration needs separate
authorization. A failed lookup leaves that source unknown.

Reuse a suitable Project and Agent. For an authorized new Project, create only
the required directory and minimal initial instructions, preserving existing
files. Register the location through Settings. Registration does not
create a directory or instructions. Never edit raw configuration to bypass it.

[Current command:settings.workspaces.register](../../dist/agentmux-cli-commands.js "amux:generated command:settings.workspaces.register")

Registration returns a Workspace ID. Read `app snapshot` again to find the
actual Project and bind the same Goal to it. Coordination can extend beyond
the Mote's own directory.

## Open a working surface when needed

Delegate detailed design and implementation to execution Agents in that
Project. Implement personally only when the user explicitly asks. Stay
available to discuss decisions, resolve blockers and verify results.

[Current command:agent.open](../../dist/agentmux-cli-commands.js "amux:generated command:agent.open")

- For an existing Zone select `--zone ZONE --new-tab`. For a new one supply
  `--project PROJECT --space SPACE --new-zone` and a directory or worktree
  destination from the current usage. Use `--source-workspace` only to resolve
  the real source within that Project. No current Tab is required.
- Select the Executor and first task. Keep background placement unless the
  user requests navigation. Preserve one business `--operation-id` across RPC
  requests. Record returned resources, Workspace, Zone, Tab, Region, Session,
  Run, initial message and save receipts. Check each result separately.

## Assign without duplicating work

Read [Goal](../modules/goal.md "amux:ref code") before dispatch. Reconcile existing attempts, the responsible
Agent and actual input receipts first. A Desktop start or `goal assign --start`
may already have delivered the task. A metadata assignment alone proves no
delivery. Confirmed delivery alone proves neither adoption nor completion.

[Current command:agent.send](../../dist/agentmux-cli-commands.js "amux:generated command:agent.send")
[Current command:goal.assign](../../dist/agentmux-cli-commands.js "amux:generated command:goal.assign")
[Current command:goal.delegate](../../dist/agentmux-cli-commands.js "amux:generated command:goal.delegate")

Give the worker the user's intent, exact Goal and Project, initial-instruction path,
scope, deliverable and evidence criteria. Use the original receipt to
bind the actual Executor and Session to the Goal and check the saved binding
and execution. Consult [Agent](../modules/agent.md "amux:ref code") for native versus independent work and
[Message](../modules/message.md "amux:ref code") for discussion, Inbox, Dispatch and handoff. Preserve original
message, Thread and reply IDs. A communication handoff leaves external Task
completion separate. For Mote Thread links use [Team](mote-team.md "amux:ref code").

## Collect results and close out

[Current command:goal.report](../../dist/agentmux-cli-commands.js "amux:generated command:goal.report")
[Current command:goal.collect](../../dist/agentmux-cli-commands.js "amux:generated command:goal.collect")

Follow authorized work through delivery. Resolve questions, inspect evidence
for each current criterion, follow up unreported exits and collect
the original delegated reports for independent review. Submit the verified
result, gaps and unknowns to the same Goal. Record each blocker's owner,
evidence and next action. Assignment, exit, idle, delivery and `worker_done` do not complete
the business Goal.

Main or PMO status alone grants no Goal authority. Only an authenticated
current Supervisor may confirm as an Agent within existing authorization.
Only a person or device can request confirmation with a continuation notice.
Ordinary coordination ends at submission for human acceptance. Only the
explicitly entrusted Mote Session can verify and finish under the person's
handoff for the same Goal, Project, round and scope. Require all criteria
verified and no outstanding work. Refer scope changes, gaps and unknowns
to the person. Never sign on their behalf.

## Name the actual working Sessions

[Current command:agent.inspect](../../dist/agentmux-cli-commands.js "amux:generated command:agent.inspect")
[Current command:agent.rename](../../dist/agentmux-cli-commands.js "amux:generated command:agent.rename")
[Current command:space.rename](../../dist/agentmux-cli-commands.js "amux:generated command:space.rename")

Follow [name](../modules/name.md "amux:ref code") for style, revision checks and recovery. Name the
discussion and unnamed or new execution Sessions explicitly entrusted to this work.
Use `--derived` for Agent-generated names and protect manual edits. For an
authorized Tab edit inspect the actual Tab label and revision first. Do not
rename on every progress change, batch-rename history or rename the persistent
Mote after a task. Check applied name, disk confirmation and Provider sync
separately. A naming failure leaves work running.

## Observe and adjust the display

Read a Goal, plan or Ticket in the current conversation with `goal inspect --link URL`.
Use `goal focus`, `app focus` or `space focus` only when asked to show a target.

[Current command:space.inspect](../../dist/agentmux-cli-commands.js "amux:generated command:space.inspect")
[Current command:space.mv](../../dist/agentmux-cli-commands.js "amux:generated command:space.mv")
[Current command:goal.focus](../../dist/agentmux-cli-commands.js "amux:generated command:goal.focus")

`space mv` changes only the selected presentation. Keep Session, Run, Host,
cwd and other views intact. Check navigation, presentation and input caret
eligibility separately. Preserve drafts and composition. Canceling an
`agent output` reader leaves the Agent running. Stopping needs its own action.

## Recover an unknown receipt

Read `space inspect --operation-id OPERATION` for spatial facts. Inspect original
Agent, Browser or Toolkit identities with their owners. A current observation
cannot replace a lost acknowledgement. Do not automatically recreate a worktree,
start another Run, repeat a move or resend the first task. Preserve created
resources, healthy Agents and durable workfaces on partial or unknown results.
Explain the failed step, known state and recovery action.

## Apply the Goal manager's rules only in that role

[Current goal-manager-context](../shared/goal/contract.md "amux:generated goal-manager-context")
