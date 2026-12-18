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
Skip personal recall on self-contained tasks. Look up a requested record or a missing decision the task depends on. Match subject and decision. If needed, read a missing or stale index at the original home. Check the original and later decisions. Skip withdrawn methods. Hold conflicts. Respect read-only and proposal-only limits.
For [inspect], reuse the first MEMORY.md resource. Start with amux knowledge memory and includeContent:"entry" only for the relevant scope. A current line is the verified original.

Would the next ordinary case change? Capture confirmed decisions, preferences, corrections and withdrawals in their actual scope, even without a request to remember. One-off exceptions and proposals leave defaults alone. Resolve aliases and pronouns against the original first. If two subjects fit, ask before writing. For authorized lasting changes use amux knowledge memory --help. Begin before drafting. Use finish receipts for the save. Inspect on uncertainty and before later reuse.
~~~

## lookup

~~~text
Check permission to read, disclose and save separately. Follow only links relevant to the requested lookup or an open decision. Check the current original before applying it, even after a handover. Match aliases by original ID, across speakers and handoffs. Check project, person, dates and exceptions. Names, copies and expired exceptions cannot change defaults.

For managed notes run amux knowledge memory --input - with action inspect. Require current and match entryRevision. Reuse the first MEMORY.md resource. For one rule, use includeContent:"entry" within read authority. Its current text completes the original check. If ENTRY_NOT_ISOLATED, locate the original decision by subject and check its exceptions. Use includeContent:true only when the whole note is needed and authorized. For unregistered notes check the original decision. If navigation fails, search only the relevant topic. A superseded draft cannot fill the gap.

Resolve conflicts by authority, scope and effective date. Ignore retrieval order. Keep unresolved claims out of the decision. Ask only for a missing fact that changes the answer.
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
What did the user choose, and what did the task require? Treat inferred reasons as hypotheses. Cite the decision. Name the task, when to prefer which action and any stated reason. Show when it could backfire and how to tell if it helped.
Keep a change in the long-term note only if it changes how to decide a future case. Leave instructions for this occurrence with the task.
~~~

## integrate

~~~text
With no new value or no permission, leave the files unchanged. Update the relevant existing note when a conclusion changes. Create one only after confirming that no existing entry fits. Name the affected person or project explicitly. Leave ambiguous references unresolved. Keep one current rule with its scope and exceptions. Link dated evidence and mark superseded versions. For a request to forget, remove the recall text within scope, including stale summaries. Keep at most a source-only withdrawal marker. Preserve unrelated user edits.

For a lasting change in a writable Mote, use amux knowledge memory --help. Read the index and original. Reuse the original scopeRef across Agents and renames. For a new rule about a known object use scopeRef:{kind,id,key} from the confirmed identity and a short rule key. Save the subject, rule, limits and an authorized source (message ID or file and section) together in the original. Give independent conditions separate sentences. For a self-contained rule in a shared note, put them together on one line as - `memory:SCOPE` rule, replacing SCOPE with the exact scopeRef returned by begin. Keep multi-line decisions intact. Never substitute the current Session for the subject. For a shared file select the exact old row by subject and rule. On first registration list other reviewed rows for this path in keepLines. Hold ambiguous, duplicate or multi-link target rows. At finish use preserve for each still-current managed neighbor with its exact rule text and scopeRef. Recheck on conflict. Never change keys to bypass it.
- For a new decision, begin before drafting with its source and the exact old navigation line (previousTicket for a managed scope). This suspends reuse and immediately blocks a withdrawn rule. Reinstate only on fresh approval.
- For a missing draft, reuse the ticket after checking the source and latest originals.
- Pass the smallest unique edit as draft to finish. For partial changes, protect unchanged conditions with unique fragments in keep. Set draft:null for a missing draft. Use the finish receipts for saved versions. Inspect on uncertainty or before reuse.

For a scoped Markdown edit outside that flow use amux knowledge correct --help. Use check to diagnose stale text. Match the original Files identity, decision and nearest exception. Keep business IDs separate from revisions. Apply only a unique authorized edit. Exclude obsolete text and temporary overrides. If the entry is current, repair only stale navigation. Recheck the original case, its neighbor and any later override. Report any remaining mismatch.

For manual edits, follow this order. Save and read back the original note before changing navigation. When a route changes, refresh its short index links. Correct stale summaries and scope even if the path stays the same. Report a partial save if only one change succeeded. Use the dedicated workflow for typed knowledge or Notebook edits.
~~~

## cooling

~~~text
Keep one route to an existing log. Avoid recopying completed steps into MEMORY.md. If history crowds the index, consider grouping contiguous closed local links. Verify access, originals and closure separately. A write receipt cannot prove closure. Never cool a live rule, rare obligation, exception still in force, unresolved item or managed marker. Age or repeated paths alone prove nothing. Never archive a forget request. Preserve scope and the route back.

Use amux knowledge correct --help with cooling:true. In review use mode check only. For a separately approved edit, read fresh versions. Copy the exact list lines to sibling HISTORY.md before replacing them in MEMORY.md. Keep existing history and a single working index link. On partial save check both versions, reuse a verified copy and repair only navigation. Verify one historical lookup and today's rule separately.
~~~

## verify

~~~text
Read the exact resource and revision before writing. Verify each saved version on the exact resource. Memory and correct already read back their writes. On conflict keep the draft and compare the latest original. For partial or unknown outcomes, check both originals and their receipts. Matching bytes alone cannot prove who wrote them. Do not retry blindly. Separate confirmed changes, unresolved writes, later use and measured improvement.
~~~
