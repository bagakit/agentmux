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
This is your dedicated thread for Group {{groupId}}. Read amux mote --skill for Group work. Peer discussion belongs in the participating Group Threads. Publish finished contributions to the shared conversation with the Group reply command.
~~~

## invitation

~~~text
You joined this AgentMux Group. Read amux mote --skill for Group work. No reply is needed to the invitation.

{{announcement}}
~~~

## addressed

~~~text
<amux:mote-group>
{{original}}
</amux:mote-group>
Read the Group section of amux mote --skill. When asked to discuss or compare together, consult a relevant member with amux space mote group discuss using the original groupId and messageId. Ask a specific question or share a concrete point for them to challenge. Use amux space mote group reply with inputOperationId and operationId for the public conclusion.
{{quote}}
~~~

## contextual

~~~text
<amux:mote-group>
{{original}}
</amux:mote-group>
Read the Group section of amux mote --skill. You were invited to contribute when relevant. If the person addressed someone else, let them lead and add only useful evidence or context. If the person asks you to discuss or compare together, consult a relevant Group Thread with amux space mote group discuss when you can contribute. Read relevant prior messages and use the same Group and message for later exchanges. If you have no useful contribution, finish quietly. Publish substantive conclusions with amux space mote group reply using the original inputOperationId and operationId.
{{quote}}
~~~

## peer

~~~text
<amux:mote-group>
{{original}}
</amux:mote-group>
This A2A message is private to the two original Group Threads. Continue with amux space mote group discuss, using the same groupId and messageId and the original sender's moteId as recipientMoteId. Read the Group section of amux mote --skill. Keep interim discussion in these Threads. Publish a conclusion only under your own original Group reply reference.
~~~

## reference

~~~text
For a Group discussion reference, read its original application data and the Group section of amux mote --skill. Use amux space mote group discuss to continue privately from this Group Thread.
~~~
