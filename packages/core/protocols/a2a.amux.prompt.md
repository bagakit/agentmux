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
- label: Human message
  template: human
  parameters:
    mid: 'MID'
    body: 'Original human message.'
- label: Human question answer
  template: human-answer
  parameters:
    mid: 'MID'
    answers: '<qa id="QID"><q>Which view should we check?</q><a>The narrow view.</a></qa>'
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
<amux><msg h2a id="{{mid}}">
{{body}}
</msg></amux>
~~~

## reminder

~~~text
<reminder>{{text}}</reminder>
~~~

## human-answer

~~~text
<amux><msg h2a id="{{mid}}" answer>
{{answers}}
</msg></amux>
~~~

## answer

~~~text
<qa id="{{questionId}}"><q>{{prompt}}</q><a>{{answer}}</a></qa>
~~~

## direct

~~~text
{{header}}

{{body}}
~~~
