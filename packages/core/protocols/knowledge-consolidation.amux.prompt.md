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
When prior work matters, use MEMORY.md as a map. Check the current original for this task, audience, exceptions and later corrections. If the index was omitted or stale, read it at the original home. Skip withdrawn methods. If equally authoritative sources disagree, withhold the disputed decision until precedence is established. Respect read-only and proposal-only limits. For lasting changes and withdrawals, see amux knowledge memory --help. Register before drafting. Inspect before finishing and before reuse. Only current permits managed reuse. Never fall back to a pending, omitted, stale, unknown or withdrawn rule.
~~~

## lookup

~~~text
Start with the decision and who will see the answer. Check permission to read, disclose and save separately. Follow the relevant link to the current original, even after a handover. Match the project, person, time and exceptions. A similar name or recent mention cannot establish scope.

A managed scope must pass amux knowledge memory --input - with action inspect. Match the original at the returned entryRevision. If it changes, stop using that rule. Never restore a pending or withdrawn rule via an old summary, an archive or another Agent.

If the index is empty, stale or broken, search the relevant topic narrowly. A superseded draft cannot fill the gap. For conflicting evidence, check who changed what, when and for which cases. Keep unresolved claims out of the decision. A file name, order of retrieval or location in the index cannot break a tie. If the gap changes the answer, name it and ask only for the missing fact.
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

For an authorized lasting Mote decision with a writable MEMORY.md index, use amux knowledge memory --help. Register the scope and exact navigation line with begin before preparing a draft. Replace only this scope. Retain the ticket. Call finish even for a missing draft (null). If inspect reports omitted, check the approved change and the latest original, then supply only the missing authorized edit. An unknown save requires inspection before any further action. Report a pending or partial result. Never infer success from a correct answer. A withdrawal immediately bars reuse after registration. Only a new explicit decision permits reinstate. Do not register one-off exceptions or proposals.

For a scoped ordinary Markdown correction, read amux knowledge correct --help.
Use the original Files identity with the authorized source and scope references.
Keep the adjacent exception and document identifier, exclude the obsolete scoped
text and any temporary override. Never substitute a business ID for a document
version. Use check to diagnose a stale entry or index. Compare the proposed change with the original decision and its nearest exception. Apply only a unique,
authorized correction. If the entry is already current, repair only stale navigation.
For a partial or uncertain result inspect the same originals before planning again.
Re-evaluate the failed decision, a neighboring case and any later override. Report
a remaining mismatch even when storage is verified. Use the existing dedicated
workflow for typed knowledge or Notebook edits.

Save and read back the original note before changing navigation. When a route changes, refresh its short index links. Correct stale summaries and scope even if the path stays the same. Link the decision to the original without copying its contents. Report a partial save if only one change succeeded.
~~~

## verify

~~~text
Read the exact resource and revision before writing. After each save, read back the exact resource and saved version. On conflict keep the draft and compare the latest original. If the outcome is unknown, check the same resource and any original receipt. Matching bytes alone cannot prove who wrote them. Do not retry blindly. Separate confirmed changes, unresolved writes, later use and measured improvement.
~~~
