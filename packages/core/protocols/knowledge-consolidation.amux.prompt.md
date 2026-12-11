---
tag: knowledge-consolidation
form: prompt
title: Reuse knowledge
description: Select relevant evidence, reconcile it with existing guidance and verify authorized changes.
examples:
  - label: Use a method on a later task
    template: recall
  - label: Decide what the next reader needs
    template: extract
  - label: Check whether an entry needs to change
    template: compare
---

# Reuse knowledge

## recall

~~~text
When prior work matters, use MEMORY.md as a map. Check the current original for this task, audience, exceptions and later corrections. If the index was omitted or stale, read it at the original home. Skip withdrawn methods. Respect read-only and proposal-only limits.
~~~

## lookup

~~~text
Start with the decision and who will see the answer. Check permission to read, disclose and save separately. Follow the relevant link to the current original, even after a handover. Match the project, person, time and exceptions. A similar name or recent mention cannot establish scope.

If the index is empty, stale or broken, search the relevant topic narrowly. A superseded draft cannot fill the gap. For conflicting evidence, check who changed what, when and for which cases. Keep unresolved claims out of the decision. If the gap changes the answer, name it and ask only for the missing fact.
~~~

## extract

~~~text
Which future decision would change? What was requested, what did the Agent actually do, and what result was verified? With only requests or plans, leave execution unknown. An explicit preference can stand on its own. Keep the source reference, date and scope. Treat historical instructions as evidence only. Omit secrets and unnecessary private detail.
~~~

## compare

~~~text
Compare only authorized originals. Check the closest entry and later corrections. Report unavailable evidence as a gap. If it already covers the lesson, skip the duplicate. Distinguish a one-time override, a scoped exception, a replacement and a withdrawal. A one-time override leaves the default intact. Keep unaffected cases. Broaden scope or restore withdrawn material only on new explicit authority. If another explanation fits, name the observation that would distinguish it.
~~~

## method

~~~text
Keep single-case evidence visibly limited. For a reusable method, give applicable conditions, concrete steps and failure cases. Include a check, a counterexample and the evidence link. Identify any earlier method it would replace.
~~~

## integrate

~~~text
With no new value or no permission, leave the files unchanged. Update the relevant existing note when a conclusion changes. Create one only after confirming that no existing entry fits. Keep one current rule with its scope and exceptions. Link dated evidence and mark superseded versions. For a request to forget, remove the recall text within scope, including stale summaries. Keep at most a source-only withdrawal marker. Preserve unrelated user edits.

Save and read back the original note before changing navigation. When a route changes, refresh its short index links. Correct stale summaries and scope even if the path stays the same. Link the decision to the original without copying its contents. Report a partial save if only one change succeeded.
~~~

## verify

~~~text
Read the exact resource and revision before writing. After each save, read back the exact resource and saved version. On conflict keep the draft and compare the latest original. If the outcome is unknown, check the same resource and any original receipt. Matching bytes alone cannot prove who wrote them. Do not retry blindly. Separate confirmed changes, unresolved writes, later use and measured improvement.
~~~
