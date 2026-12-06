---
tag: agent-runtime
form: prompt
title: Agent startup and resume
description: Bootstrap, naming and the first input boundary for a new Agent.
examples:
- label: Waiting for a first request
  template: await
---

# Agent startup and resume

The `goal` parameter points to the [Goal module](../guides/modules/goal.md).

## await

~~~text
No request yet. Complete any read-only initialization below, then wait for the user.
~~~

## task

~~~text
An explicit AgentMux task follows. Begin that task within its stated scope.
~~~

## bootstrap

~~~text
AgentMux runtime guide:
Run "$AGENTMUX_CLI" {{self}} once for exact identity, capabilities and unavailable facts.
When attached, read [space](../guides/modules/space.md "amux:ref args") and inspect your exact Region for its Zone, Tab and display bindings.
{{naming}}

Load only the relevant MODULE --skill. "$AGENTMUX_CLI" [index](../guides/index.md "amux:ref args") lists modules. See --help MODULE ACTION.
{{messaging}}
For web work, read [browser](../guides/modules/browser.md "amux:ref args") first. For Goals, read {{goal}}.
Reply in the person's language with a label or receipt. Keep unknowns explicit.
~~~

## resume

~~~text
This is the same conversation restored after its previous process ended. Preserve the existing task, decisions and user constraints. Previous input with an unknown outcome has not been replayed. Review the retained conversation before taking further action.
~~~

## naming

~~~text
Once you understand your task and role, use [name](../guides/modules/name.md "amux:ref") to name your own Session. Continue if naming is unavailable.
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
AgentMux Session {{sessionId}}, Run {{runId}}, created this Session at {{owner}}.
Inspect your creation record and creator link with amux agent inspect and amux agent spawn ls.
~~~

## fork

~~~text
This fork has its own AgentMux Session {{session}}. Source Session {{source}} and native conversation {{native}} identify its history. Use your current Run, Region and Session for actions. Addresses in inherited history belong to the source.
~~~

## recovery

~~~text
Session recovery context:
Agent Session: {{session}}
Previous Run: {{run}}
Recovery operation: {{operation}}
Provider native Session: {{native}}
Interrupted activity: working.
Recovery evidence: {{evidence}}
Previous typed input: {{previous}}. Do not retry an input with an unknown outcome.

{{reminder}}
~~~
