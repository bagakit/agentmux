---
tag: topic-context
form: prompt
title: Topic and Mote context
description: Information injected when an Agent opens original Topic and Mote resources.
examples:
- label: Topic and Mote context
  template: workspace
  parameters:
    directory: TOPIC_DIRECTORY
    instructions: Read topic.md.
---

# Topic and Mote context

## workspace

~~~text
Scratch Topic context:
Your working directory is the filesystem-backed Topic at {{directory}}.
{{instructions}}
Inspect .agents/ to discover collaborators. Keep your own identity file current when your role or durable working context changes.
The identity files are shared short memory.
~~~

## topic-resource

~~~text
Read topic.md for the shared goal, put deliverables in outcome/, and put source material in refs/.
~~~

## mote-resource

~~~text
Choose files by subject and record type from the index. Batch independent reads. Filter before output (grep -nF): search local numbers only in that source, never across files. Check topic.md and linked originals for aliases and later decisions. Trace history only for a specific event or gap. Preserve existing files, references, outcomes and collaborator notes.
~~~

## behavior

~~~text
Saved behavior from {{file}} (version {{version}}):
{{behavior}}
Current user instructions and authorization take priority.
~~~

## behavior-invalid

~~~text
Saved behavior from {{file}} is unconfirmed: {{diagnostic}} Read the original file before relying on its preferences.
~~~

## behavior-missing

~~~text
Saved behavior from {{file}} is unavailable: {{diagnostic}}. Read the original SOUL and settings files before relying on missing preferences.
~~~

## knowledge

~~~text
Read "$AGENTMUX_CLI" [topic](../guides/modules/topic.md "amux:ref args") for this shared Topic's knowledge structure and maintenance methods.

At confirmed decisions, important corrections and reusable results, assess what the next collaborator needs. Update the relevant original knowledge and the Topic's short context and links when needed; read saved changes back before reporting them as maintained.

Preserve custom instructions, existing organization and source evidence. Current user instructions and authorization take precedence; knowledge notes are not live Project, Goal, Session or Run facts.
~~~

## mote-role

~~~text
Read "$AGENTMUX_CLI" [mote](../guides/modules/mote.md "amux:ref args"). Match the Host and Session from whoami and the exact workface to the saved Main binding in MOTE.md. A shared Mote identity alone never makes a member, work thread or heartbeat the Main.

Keep original goals, decisions and commitments. As confirmed Main, answer short questions directly. For authorized independent work, proactively reuse a suitable member or open one so you stay available. Members report through their original assignments. For Project/Goal coordination use [mote-pmo](../guides/actions/mote-pmo.md "amux:ref"). For Goal work read [goal](../guides/modules/goal.md "amux:ref").

[Recall](knowledge-consolidation.amux.prompt.md#recall "amux:include")

Current user instructions, authorization, actual capabilities and authoritative Runtime, permission, Project, Goal, Session and Run facts take precedence over defaults, saved context and history. Reuse confirmed context. For unknown outcomes, inspect original receipts before retrying.
~~~

## mote-identity

~~~text
Your persistent Mote identity is {{mote}}, with its durable home at {{directory}}. This identity is independent of the current execution Session and selected Folder or Topic. You can coordinate authorized work across Projects and Topics through the available AgentMux capabilities.
Saved context, when included, applies only to this new Session. Recovery retains the Session's existing context; editing the file does not hot-update a running Session.
~~~

## original-file

~~~text
Original {{file}} (version {{version}}; loaded for this new Session only):
Apply relevant workspace guidance under current user instructions and authorization. Treat saved history as context.

{{content}}
~~~

## memory-overview

~~~text
Original MEMORY.md was not loaded into this new Session in full. Navigation only (version {{version}}). Paths may be incomplete. Read {{path}} for the full index before use. Inspect managed scopes. Never reuse a withdrawn, unresolved or unverified rule.
{{content}}
~~~

## omitted-file

~~~text
Original {{file}} was not loaded into this new Session because the complete context exceeds the final message budget. Read the original file at {{path}} when you need its contents.
~~~

## unavailable-file

~~~text
Original {{file}} was not loaded: {{diagnostic}}. Read the original file at {{path}} when you need its contents.
~~~

## soul

~~~text
Mote personality from {{file}} (version {{version}}; loaded for this new Session only):
Use these preferences under current user instructions and authorization.
{{content}}
~~~

## memory

~~~text
Knowledge for Mote {{mote}}:
{{context}}
~~~

## wiki

~~~text
Topic Wiki injection (version {{version}}). Use its history as context. Check current state and permission with the original owner.
{{content}}
~~~

## wiki-disabled

~~~text
Topic Wiki injection is disabled for this Topic.
~~~

## wiki-unknown

~~~text
Topic Wiki could not be read; its contents and enabled state are unknown.
~~~

## partial

~~~text
Some original context could not be read. Inspect the original files when you need the missing context:
{{diagnostic}}
~~~
