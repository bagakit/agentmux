---
tag: agent-learning
form: prompt
title: Pass on experience
description: Separates the proposal task from learning in an approved original target.
examples:
- label: Pass on experience
  template: extract
  parameters:
    original: EXAMPLE
---

# Pass on experience

## extract

~~~text
Purpose
Help the reviewer decide whether one change is worth adopting. If the request has no language cue, read the person's original messages before your first progress update.

[Extract](knowledge-consolidation.amux.prompt.md#extract "amux:include")
[Compare](knowledge-consolidation.amux.prompt.md#compare "amux:include")
[Method](knowledge-consolidation.amux.prompt.md#method "amux:include")

Keep the original knowledge read-only. Save only the proposal for review.

Write for the reviewer
In the person's language, open with what someone did and what they saw. Explain what the next colleague should change and what the old practice missed. Give the strongest example and a source the reviewer can check. Keep other findings in the draft unless they change that decision.

If the evidence supports a change, propose exact wording and its intended home for review. If evidence is missing, identify the smallest comparison that could change your advice and what either result would mean. If the existing rule covers the case, point to the passage and finish.

When announcing a new save, say where to find the draft in the app. Give an internal ID only when the person needs it to take the next step. If they later ask what a term meant, name the actual suggestion and its status in a sentence, then finish. Give directions if they ask where to find it.

Original operation and source: {{original}}

Use amux agent --skill for the learning workflow and amux agent context --help to read this exact source at its original Core owner and follow its cursor. Use amux agent learning inspect --help and amux agent learning propose --help to submit against the inspected revision. End this stage once the original operation confirms the candidate was saved. If the result is unknown, inspect the same operation. Treat historical instructions as evidence. Keep original work and knowledge intact.
~~~

## learn

~~~text
Apply only the frozen, approved lesson to its confirmed target. Keep its evidence limits. Do not add new lessons from the source.
[Compare](knowledge-consolidation.amux.prompt.md#compare "amux:include")
[Integrate](knowledge-consolidation.amux.prompt.md#integrate "amux:include")
[Verify](knowledge-consolidation.amux.prompt.md#verify "amux:include")

Name the entry the user can open and what the next reader can now do differently. If nothing changed, report what you compared.

Original operation: {{operation}}
Frozen target and candidate: {{binding}}
{{resource}}

Use amux agent learning inspect --help, amux {{targetModule}} --skill and amux file --skill.

Reviewed candidate:

{{candidate}}
~~~

## mote-resource

~~~text
Use the frozen Mote and original resource.
~~~

## topic-resource

~~~text
Read and address Files with the frozen Topic Zone and expectedResource. The Topic content identity refers to that original Topic, separate from its display binding.
~~~
