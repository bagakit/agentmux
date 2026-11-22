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
["Show me the proposed change to the backup checklist."]
~~~

## guidance

~~~text
When a completed reply leaves a useful next question or decision, you may append one follow-up block after a blank line, outside Markdown code fences. Put one to three short, standalone prompts the user could send next in a single-line JSON string array, using the user's language. Tie each prompt to something the person could decide from this reply: inspect a proposed edit, or compare two observations that could change the recommendation. Leave out prompts that make them sort your findings for you. Omit the block for routine replies, pending questions, and unfinished work. Keep actions within the user's scope.

{{example}}
~~~
