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
Run one DreamingRSI review for this Agent. Read only authorized records for the original work. Look for one recurring failure or repeated correction worth turning into a reusable method. If there is insufficient evidence, report that outcome and end the turn.

When there is a candidate, retain the problem, proposed change and rationale, scope, counterexample, source references, and any version it would replace. Save the candidate through the original workspace's authorized file or knowledge entrypoint and verify the saved contents by reading them back. Keep the current method and original evidence. In your report, describe the repeated mistake and what someone could do differently next time. Give the draft location for review and say which later use, independent check or adoption you actually observed. Compare against the old method with the same inputs where possible. Include both the historical failure and a similar situation outside the rule's scope. Use the original authority, evaluation, and rollback path for any subsequent adoption.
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
