---
tag: amux
form: envelope
title: AMUX message
description: Stable original messages, optional shared guidance, and an unchanged direct message body.
examples:
- label: Original message reference
  template: envelope
  parameters:
    items: '<msg a2a id="MID" from="SID" />'
- label: Human message header
  template: envelope
  parameters:
    items: '<msg h2a id="MID" />'
---

# AMUX message

## envelope

~~~text
<amux>
{{items}}
</amux>
~~~

## agent

~~~text
<msg a2a id="{{mid}}" from="{{sender}}" />
~~~

## human

~~~text
<msg h2a id="{{mid}}" />
~~~

## identified-envelope

~~~text
<amux input-ref="{{reference}}">
{{items}}
</amux>
~~~

## reminder

~~~text
<reminder>{{text}}</reminder>
~~~
