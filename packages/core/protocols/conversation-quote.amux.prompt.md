---
tag: amux:conversation-quote
form: envelope
title: Conversation annotation
description: The author's note followed by the selected passage and original record location. The reference is for reading only.
examples:
- label: A note on a selected passage
  template: wire
  parameters:
    header: '<amux:conversation-quote version="1" source-session="SESSION" message-id="MESSAGE">'
    quote: The second paragraph.
    note: Please expand this point.
    span: '105'
---

# Conversation annotation

## header

~~~text
<amux:conversation-quote version="1" source-session="{{source}}" {{location}}>
~~~

## wire

~~~text
{{note}}

{{header}}
{{quote}}
<!-- span={{span}} -->
</amux:conversation-quote>
~~~
