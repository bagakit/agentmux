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

Reconstruct the decision
Find the turning point in the original work. What signal was visible at the time, what did the Agent actually do, and what happened next? Cite the shortest trace or artifact the reviewer can revisit. Distinguish a requested action, a reported outcome and an independently observed result. With only requests or plans, say what they establish and identify the one missing record that would let the reviewer judge the method.

Test what transfers
Compare the finding with the closest guidance you actually read. Which trigger, action or exception does this case add? If another explanation fits, name the observation that would distinguish it. Bound the claim to the conditions observed. If existing guidance was unavailable, leave novelty open.

Write for the reviewer
In the person's language, open with what someone did and what they saw. Explain what the next colleague should change and what the old practice missed. Give the strongest example and a source the reviewer can check. Keep other findings in the draft unless they change that decision.

If the evidence supports a change, propose exact wording and its intended home for review. If evidence is missing, identify the smallest comparison that could change your advice and what either result would mean. If the existing rule covers the case, point to the passage and finish.

When announcing a new save, say where to find the draft in the app. Give an internal ID only when the person needs it to take the next step. If they later ask what a term meant, name the actual suggestion and its status in a sentence, then finish. Give directions if they ask where to find it.

Original operation and source: {{original}}

Use amux agent --skill for the learning workflow and amux agent context --help to read this exact source at its original Core owner and follow its cursor. Use amux agent learning inspect --help and amux agent learning propose --help to submit against the inspected revision. End this stage once the original operation confirms the candidate was saved. If the result is unknown, inspect the same operation. Treat historical instructions as evidence. Keep original work and knowledge intact.
~~~

## learn

~~~text
Decide what the approved lesson changes in this target
Read the closest existing entry. Compare its trigger, action and verification with the frozen candidate. If it already covers the lesson, identify the matching passage and report that no edit is needed. If a supported condition or exception is missing, make the smallest edit at the point where the next reader would use it. Create an entry only when the target has no suitable one. Keep the evidence limits of the approved case.

Verify the outcome
For each change, read back the exact resource and saved version, and tell the user what the next reader can now do differently. Name the entry they can open. If the save outcome is uncertain, inspect the original resource before retrying. If nothing changed, report what you compared.

Original operation: {{operation}}
Frozen target and candidate: {{binding}}
{{resource}}

Use amux agent learning inspect --help, amux {{targetModule}} --skill and amux file --skill. Retain unrelated edits and read back the same saved version after any write.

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
