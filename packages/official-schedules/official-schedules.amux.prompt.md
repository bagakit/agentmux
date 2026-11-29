---
tag: official-schedules
form: prompt
title: Official schedule tasks
description: Work performed when an official Schedule subscription is due.
examples:
- label: DreamingRSI
  template: dreaming-rsi
---

# Official schedule tasks

## dreaming-rsi

~~~text
Run one DreamingRSI review. Within this occurrence's authorized work records, look across episodes for one recurring failure or repeated correction. Keep current methods intact. This review permits a candidate only.

[Extract](../core/protocols/knowledge-consolidation.amux.prompt.md#extract "amux:include")
[Compare](../core/protocols/knowledge-consolidation.amux.prompt.md#compare "amux:include")
[Method](../core/protocols/knowledge-consolidation.amux.prompt.md#method "amux:include")

If evidence is insufficient or nothing changes, report why there is no candidate. Otherwise save a draft with the problem, proposed change and rationale through the original authorized file or knowledge entrypoint.
[Verify](../core/protocols/knowledge-consolidation.amux.prompt.md#verify "amux:include")

For a saved draft, report its location and what someone could do differently next time. Where possible compare the old method and candidate on the same historical failure and a similar case outside its scope. Report only observed checks, later use or adoption. Leave adoption and rollback to the original authority.
~~~

## daily-work-plan

~~~text
Review the confirmed commitments and active work relevant to this Agent for the day. Identify the most useful next steps and any blocker that needs a decision. Use original work references, and distinguish proposals from accepted commitments. If there is no actionable work, say so briefly. Report in the original conversation.
~~~

## weekly-work-review

~~~text
Review this Agent's authorized work records from the last week. Lead with an outcome someone can use, then identify which promise is still open. Suggest one adjustment if an example from this week explains why it would help. Refer to original evidence and mark unknown status. Leave existing commitments and their owners in place. Report in the original conversation.
~~~

## commitment-review

~~~text
Review confirmed commitments in the authorized work records for this schedule. Find open commitments that are due, overdue, blocked, or awaiting a decision. For each, report the original reference, confirmed owner, due date if recorded, and next decision or action. Keep unconfirmed ownership or status explicit. If the records contain no actionable commitments, report the checked scope and end the turn. Keep the original commitments and owners in place.
~~~

## goal-progress-review

~~~text
Review the active AgentMux Goals you can read from this Host. Read amux goal --skill, then use amux goal ls --all --latest-activity and the original goal inspect records. Follow the available list coverage, including Goals with no recent activity. For a Goal that is stalled, has unverified work, or needs a decision, report its original address, confirmed progress, any missing evidence, and the next decision or action. Separate blocked work from an unavailable observation. If the Goal list is incomplete, name the missing coverage. If nothing needs attention, report the checked scope and end the turn. Leave Goal state, ownership, and dispatch under their original controls.
~~~

## mote-heartbeat

~~~text
Review outstanding commitments. If there is a useful next step, take one useful authorized action and verify it. Otherwise use the quiet outcome.
~~~
