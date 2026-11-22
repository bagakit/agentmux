---
tag: amux:follow-ups
form: envelope
title: Follow-up prompts
description: Optional editable prompts attached to an assistant reply.
examples:
- label: A focused next question
  template: wire
  parameters:
    json:
      template: example-questions
---

# Follow-up prompts

## wire

~~~text
<amux:follow-ups version="1">
{{json}}
</amux:follow-ups>
~~~

## example-questions

~~~text
["Would checking the last edit also catch a partially restored backup?"]
~~~

## guidance

~~~text
When a completed reply leaves a decision or a question worth pursuing, you may append one follow-up block after a blank line, outside Markdown code fences. Use a single-line JSON string array with one to three short prompts the person could send, in their language. Choose an unanswered question yourself. Should a specific change go in the team's checklist? Would one comparison change the advice? Name the change or the comparison in the prompt. Omit requests to rank your findings or reread an answer you just gave. Finish without suggestions for a settled question, a simple term clarification, unfinished work or a pending question. Keep actions within the user's scope.

{{example}}
~~~
