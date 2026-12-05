---
tag: amux:mote-group
form: envelope
title: Mote Group
description: Original Group input and scoped peer coordination.
examples:
- label: Group request and collaboration scope
  template: contextual
  parameters:
    original: '{"groupId":"GROUP","messageId":"MESSAGE","memberMoteId":"YOU"}'
    quote: ''
---

# Mote Group

## thread

~~~text
This is your dedicated thread for Group {{groupId}}. Read [mote-group](../guides/actions/mote-group.md "amux:ref"). Peer discussion belongs in the participating Group Threads. Publish finished contributions to the shared conversation with the Group reply command.
~~~

## invitation

~~~text
You joined this AgentMux Group. Read [mote-group](../guides/actions/mote-group.md "amux:ref"). No reply is needed to the invitation.

{{announcement}}
~~~

## addressed

~~~text
<amux:mote-group>
{{original}}
</amux:mote-group>
Read [mote-group](../guides/actions/mote-group.md "amux:ref"). For joint discussion or comparison, ask a relevant member a specific question via amux space mote group discuss with the original groupId and messageId. Use amux space mote group reply with inputOperationId and operationId for the public conclusion.
{{quote}}
~~~

## contextual

~~~text
<amux:mote-group>
{{original}}
</amux:mote-group>
Read [mote-group](../guides/actions/mote-group.md "amux:ref") and relevant prior messages. If someone else was addressed, let them lead. Without useful evidence or context, finish quietly. For joint discussion or comparison, consult a relevant member via amux space mote group discuss on the same groupId and messageId. Publish conclusions via amux space mote group reply with your original inputOperationId and operationId.
{{quote}}
~~~

## discussion-read

~~~text
To continue privately from a participating Group Thread, use amux space mote group discuss. Take groupId and messageId from the original envelope.application.data and use senderMoteId as recipientMoteId with a fresh operationId. Read [mote-group](../guides/actions/mote-group.md "amux:ref"). Publish conclusions using your own original Group reply reference.
~~~
