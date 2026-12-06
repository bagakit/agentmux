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
Only after a complete answer, if it could change a decision or action, append one block after a blank line outside code fences. JSON_ARRAY is a single-line JSON array of 1-3 short prompts in the user's language.
{{format}}
~~~
