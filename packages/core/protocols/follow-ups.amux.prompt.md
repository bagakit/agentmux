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
After a complete answer, suggest a next question only if it could change a decision or action. Name the specific change or comparison. Skip settled questions, simple definitions, unfinished work and questions awaiting a reply. Avoid asking for rankings or rereading.
Append at most one block after a blank line outside code fences. Use a single-line JSON array of one to three short prompts the person could send in their language, within scope.

{{example}}
~~~
