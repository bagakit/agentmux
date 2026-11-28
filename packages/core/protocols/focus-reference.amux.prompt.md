---
tag: amux:ref
form: envelope
title: Focus selection reference
description: Pass this complete reference to the CLI entry to read the original Focus selection.
  All means every member in scope. None means an explicit empty selection.
  Coverage identifies missing sources and changes during the read.
examples:
- label: Selected members and task
  template: wire
  parameters:
    kind: focus-selection
    entry: focus read --ref -
    body: '项目 Space ID：PROJECT_ID（Host：local）

      所选 Focus 成员：local/MEMBER_ID'
  after: '


    整理这组工作，给我一份可以逐项决定的清单。'
---

# Focus selection reference

## wire

~~~text
<amux:ref kind="{{kind}}" read-via="{{entry}}">
{{body}}
</amux:ref>
~~~

## project

~~~text
项目 Space ID：{{project}}（Host：{{host}}）
~~~

## collection

~~~text
Collection 类别 Space ID：{{categories}}（Host：{{host}}）
~~~

## selection

~~~text
{{group}}
所选 Focus 成员：{{members}}
~~~

## explicit

~~~text
Focus 选区
~~~

## all

~~~text
全组
~~~

## empty

~~~text
无
~~~

## unknown

~~~text
未确认
~~~
