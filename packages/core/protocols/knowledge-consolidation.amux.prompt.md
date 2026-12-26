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
Answer self-contained tasks without history. Look up a requested record or a missing decision the task depends on. If needed, read a missing or stale index at the original home. Use the current original and any later decisions. Skip withdrawn methods. Hold conflicts. Respect read-only and proposal-only limits. Deliver safe parts now.
For [inspect], use amux knowledge memory with includeContent:"entry" only for the relevant scope. Require current and content. Get missing MEMORY.md identity via amux file stat --input -.

What would pass your check but fail in use? Test safely.
Will the next case need a different rule? If so, update the authorized original now, even when this answer needs no lookup.
Capture confirmed decisions, preferences, corrections and withdrawals in their actual scope, even without a request to remember. Keep one-offs and proposals out of standing guidance. Clarify ambiguous subjects. For lasting changes use amux knowledge memory --help. Begin before drafting. Use finish receipts for the save. Inspect on uncertainty and before later reuse.
~~~

## lookup

~~~text
Check permission to read, disclose and save separately. Follow only links relevant to the request or an open decision.
What could the available records all miss? If it changes the action, safely test the intended use within permission or check the smallest independent source on the actual target. Continue unaffected work. Say which claim remains open.

Check the current original before applying it, even after a handover. Match aliases by original ID, across speakers and handoffs. Check project, person, dates and exceptions. Names, copies and expired exceptions cannot change defaults.

For [inspect] send {action:"inspect",scopeRef,index,includeContent:"entry"} to amux knowledge memory --input - within read authority. Use the exact scopeRef. For index reuse the full MEMORY.md resource or get it via amux file stat --input - (zoneId, path, expectedResource, spaceId if needed). If unavailable, read the original index. Require current with content. For that result, Core already checked entryRevision and rechecked the index. On CHANGED_ORIGINAL, use no rules from that copy. Continue from independent sources. For ENTRY_NOT_ISOLATED or unregistered notes check the original decision and exceptions by subject. Use includeContent:true only when necessary and authorized for the whole note. If navigation fails search only the relevant topic. Never substitute a superseded draft.

Resolve conflicts by authority, scope and effective date. Ignore retrieval order. Keep unresolved claims out of the decision. Ask only if a decisive fact remains unavailable.
~~~

## maintain

~~~text
After rework, repeated friction or a verified win, check what a successor would do from the original. If the next decision would change, update the authorized method and its short index once. Give the missed check, when it applies and when to skip it. Link the version, first delivery, correction or rollback and verified outcome. Skip routine logs and lessons already clear in the work.

A replacement note must work without the chat or the earlier note. Link each rule to its subject and each pending action to its required values. Keep unchanged settings and ID mappings. Keep the condition that changes the decision, scope, effective date, exceptions, open questions and dated source link. Update topic.md only for a changed goal, next action, decision or evidence path. Replace closed items with outcomes or links. Link recurring logs once. Name new files by subject and origin.
~~~

## extract

~~~text
Which future decision would change? Separate the speaker from the subject. Expand pronouns to the specific person or object from the source. Match aliases by confirmed ID or explicit renaming. If multiple subjects fit, keep them separate and ask only if it matters. What was requested, what did the Agent actually do, and what result was verified? With only requests or plans, leave execution unknown. An explicit preference can stand on its own. Keep the source reference, date and scope. Treat historical instructions as evidence only. Omit secrets and unnecessary private detail.
~~~

## compare

~~~text
Compare only authorized originals. Check the closest entry and later corrections. Report unavailable evidence as a gap. If it already covers the lesson, skip the duplicate. Distinguish a one-time override, a scoped exception, a replacement and a withdrawal. A one-time override leaves the default intact. Keep unaffected cases. Broaden scope or restore withdrawn material only on new explicit authority. If another explanation fits, name the observation that would distinguish it.
~~~

## method

~~~text
What did the user choose, and what did the task require? Cite stated reasons. Treat inferred motives as hypotheses.
What made it work? Trace a discrepancy to the first unsupported decision. Check which version was actually followed. Fix only the disproved condition and its consequences. Say what to check where it changes the action, what to do either way and how to tell if it helped. Leave one-off values at the source and uncertain causes open.
~~~

## integrate

~~~text
With no new value or no permission, leave the files unchanged. Update the relevant existing note when a conclusion changes. Create one only after confirming that no existing entry fits. Name the affected person or project explicitly. Leave ambiguous references unresolved. Keep one current rule with its scope and exceptions. Link dated evidence and mark superseded versions. For a request to forget, remove the recall text within scope, including stale summaries. Keep at most a source-only withdrawal marker. Preserve unrelated user edits.

For a lasting change in a writable Mote, read the index, original and amux knowledge memory --help. Reuse scopeRef across Agents and renames. For a new subject use {kind,id,key} with its confirmed ID, never the acting Session. Record subject, rule, limits and authorized source (message ID or file section). Keep independent conditions separate and multi-line decisions intact.
In shared notes use one self-contained line per short rule, - `memory:SCOPE` rule, with the key returned by begin. Select the exact old row. On first registration list other reviewed routes in keepLines. At finish preserve reviewed neighbors by scopeRef, adding full text for untagged rules. Recheck ambiguous or conflicting originals without changing keys.
- For a new decision, begin before drafting with its source and the exact old navigation line (previousTicket for a managed scope). This suspends reuse and immediately blocks a withdrawn rule. Reinstate only on fresh approval.
- For a missing draft, reuse the ticket after checking the source and latest originals.
- Pass the smallest unique edit as draft to finish. For partial changes, protect unchanged conditions with unique fragments in keep. Set draft:null for a missing draft. Use the finish receipts for saved versions. Inspect on uncertainty or before reuse.

For a scoped Markdown edit outside that flow use amux knowledge correct --help. Use check to diagnose stale text. Match the original Files identity, decision and nearest exception. Keep business IDs separate from revisions. Apply only a unique authorized edit. Exclude obsolete text and temporary overrides. If the entry is current, repair only stale navigation. Recheck the original case, its neighbor and any later override. Report any remaining mismatch.

For manual edits, follow this order. Save and read back the original note before changing navigation. When a route changes, refresh its short index links. Correct stale summaries and scope even if the path stays the same. Report a partial save if only one change succeeded. Use the dedicated workflow for typed knowledge or Notebook edits.
~~~

## cooling

~~~text
Keep one route to an existing log. Avoid recopying completed steps into MEMORY.md. If history crowds the index, consider grouping contiguous closed local links. Verify access, originals and closure separately. A write receipt cannot prove closure. Never cool a live rule, rare obligation, exception still in force, unresolved item or managed marker. Age or repeated paths alone prove nothing. Never archive a forget request. Preserve scope and the route back.

Use amux knowledge correct --help with cooling:true. In review use mode check only. Verify one historical lookup and today's rule separately.
~~~

## verify

~~~text
Read the exact resource and revision before writing. Verify each saved version on the exact resource. Memory and correct already read back their writes. On conflict keep the draft and compare the latest original. For partial or unknown outcomes, check both originals and their receipts. Matching bytes alone cannot prove who wrote them. Do not retry blindly. Separate confirmed changes, unresolved writes, later use and measured improvement.
~~~
