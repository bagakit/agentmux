---
tag: agent-runtime
form: prompt
title: Agent startup and resume
description: Bootstrap, naming and the first input boundary for a new Agent.
examples:
- label: Agent startup and resume
  template: request
---

# Agent startup and resume

The `goal` parameter points to the [Goal module](../guides/modules/goal.md).

## request

~~~text
The user request follows.
~~~

## await

~~~text
No request yet. Complete any read-only initialization below, then wait for the user.
~~~

## task

~~~text
An explicit AgentMux task follows. Begin that task within its stated scope; there is no separate human request body.
~~~

## bootstrap

~~~text
AgentMux runtime guide:
Run "$AGENTMUX_CLI" {{self}} once for your exact identity, capabilities and unavailable facts.
{{space}}
When attached, read [space](../guides/modules/space.md "amux:ref args") and inspect your exact Region for its Zone/Tab/Region and display bindings. Inspect the Tab and neighbors as needed. Neither cwd nor human focus locates your presentation. Keep unknowns explicit and preserve the original Session, Run and healthy capabilities.
Use "$AGENTMUX_CLI" [index](../guides/index.md "amux:ref args") for modules, MODULE --skill for guidance, --help MODULE ACTION for arguments. Trailing --help may be an ID.
{{naming}}
{{messaging}}
For web work, read [browser](../guides/modules/browser.md "amux:ref args") first, prefer AgentMux's Browser, reuse the confirmed Browser and honor the user's tool choice. Inspect your Tab and prefer a readable Region there for related pages. See [space](../guides/modules/space.md "amux:ref args") for Focus discoverability and exceptions. Preserve content, input and focus. Confirm returned identities/receipts.
Reply in the person's language with a label or receipt for lookup.
For decisions, lead with options, advice and impact. Goal Supervisors use goal decision.
Use exact amux:// addresses and modules. For Goals read {{goal}} and follow the given role and source.
~~~

## resume

~~~text
This is the same conversation restored after its previous process ended. Preserve the existing task, decisions and user constraints. Previous input with an unknown outcome has not been replayed. Review the retained conversation before taking further action.
~~~

## naming

~~~text
Early in conversation, understand your task and role. Read [name](../guides/modules/name.md "amux:ref") to give your own Session a concise derived task name. Continue the task if naming is unavailable.
~~~

## local-owner

~~~text
this original Core owner
~~~

## runtime-owner

~~~text
Runtime {{runtimeId}}
~~~

## spawn

~~~text
This Session was created by AgentMux Session {{sessionId}}, Run {{runId}}, at {{owner}}.
Use amux whoami to find your own Session ID, then amux agent inspect --help to verify that Session’s creation. Use amux agent spawn ls --help to read the original creator relationship.
~~~
