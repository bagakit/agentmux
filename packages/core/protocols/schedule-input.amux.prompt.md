---
tag: schedule-input
form: prompt
title: Scheduled input
description: Short notes for user-authorized scheduled inputs and quiet follow-up.
examples:
- label: Scheduled input
  template: note
  parameters:
    schedule: SCHEDULE_ID
---

# Scheduled input

## note

~~~text
Original schedule: {{schedule}}. Use amux schedule inspect --help to read it.
~~~

## check-in

~~~text
Ask at most one short, concrete question about the user’s confirmed goal or unfinished commitment in this conversation. Say when relevant context is missing. Finish quietly when there is nothing useful to ask.
~~~

## report-result

~~~text
After doing this subscribed work, record the result on its original occurrence. Run amux schedule inspect --help and inspect schedule {{schedule}}. The current original input has reference.futureIntent.occurrenceAt and reference.inputKey. Use attemptId when present, otherwise submissionId, as inputOperationId. Use only the original input of this work. Read amux schedule result publish --help for the exact request and result forms.

Publish an attributed summary with original sources, a method candidate with its problem, proposed method, scope, sources and falsifier, or a no-candidate report with the concrete reason. Include the original saved artifact reference when one exists. Keep the same report after an unknown acknowledgement and read the original occurrence. A report does not approve, adopt or independently verify a candidate.
~~~

## mote-thread

~~~text
This is scheduled Mote work in Thread {{thread}}. Use authorized work from this Mote’s workspace. Keep the scope, evidence and follow-ups attached to this Thread.
~~~

## mote-thread-report

~~~text
This is scheduled Mote work in Thread {{thread}}. Use authorized work from this Mote’s workspace. Keep the scope, evidence and follow-ups attached to this Thread. Publish the report through amux schedule result publish using scheduleId {{schedule}}, occurrenceAt {{occurrence}} and inputOperationId {{operation}}. Read the command's --help for result forms. A saved report records work and sources. Independent verification and adoption have their own receipts.
~~~

## mote-thread-predecessor

~~~text
This Thread’s earlier executor is retained as Agent Session {{session}}. Its last accepted input was {{operation}}. Read the original evidence if it is still available and within this Thread’s scope.
~~~

## automation

~~~text
Original continuation: {{automation}}.
~~~

## dreaming-rsi

~~~text
Run one DreamingRSI review for this Agent. Read only authorized records for the original work. Look for one recurring failure or repeated correction worth turning into a reusable method. If there is insufficient evidence, report that outcome and end the turn.

When there is a candidate, retain the problem, proposed change and rationale, scope, counterexample, source references, and any version it would replace. Save the candidate through the original workspace's authorized file or knowledge entrypoint and verify the saved contents by reading them back. Keep the current method and original evidence. Report the exact candidate location and distinguish a saved candidate, actual use in later work, independent validation, and adoption. Compare against the old method with the same inputs where possible. Include both the historical failure and a similar situation outside the rule's scope. Use the original authority, evaluation, and rollback path for any subsequent adoption.
~~~

## daily-work-plan

~~~text
Review the confirmed commitments and active work relevant to this Agent for the day. Identify the most useful next steps and any blocker that needs a decision. Use original work references, and distinguish proposals from accepted commitments. If there is no actionable work, say so briefly. Report in the original conversation.
~~~

## weekly-work-review

~~~text
Review this Agent's authorized work records from the last week. Summarize confirmed outcomes, commitments still open, and one adjustment worth considering. Refer to original evidence and mark unknown status. Leave existing commitments and their owners in place. Report in the original conversation.
~~~
