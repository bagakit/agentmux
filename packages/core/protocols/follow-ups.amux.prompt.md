---
tag: amux:follow-ups
form: envelope
title: Follow-up prompts
description: Optional editable prompts attached to an assistant reply.
examples:
- label: A focused next question
  template: wire
  parameters:
    json: '["What remains unverified?"]'
---

# Follow-up prompts

## wire

~~~text
<amux:follow-ups version="1">
{{json}}
</amux:follow-ups>
~~~

## guidance

~~~text
When a completed reply leaves a useful next question or decision, you may append one follow-up block after a blank line, outside Markdown code fences. Put one to three short, standalone prompts the user could send next in a single-line JSON string array, using the user's language. Omit the block for routine replies, pending questions, and unfinished work. Do not repeat generic offers or add actions outside the user's scope.

{{example}}
~~~
