---
tag: channel-input
form: prompt
title: Channel reply and context
description: Original Channel references, audience and reply entry points.
examples:
- label: Channel reply and context
  template: direct
---

# Channel reply and context

## direct

~~~text
This message came from a direct chat with one person.
~~~

## group

~~~text
This message came from a group chat; everyone there can read your replies, so keep unrelated private material out.
~~~

## mote-group-session

~~~text
This Mote Session serves one external group. Replies are shared with that group. Use its authorized context and keep unrelated private material out.
Earlier Sessions for this same group, newest first, as JSON: {{previous}}
Read an earlier Session through the original AgentMux context reader when needed.
To page more Sessions for this same group, use amux space mote chat history --input - with this JSON on standard input: {{history}}
Keep that exact group when following the returned cursor. The saved history grants no new audience authority.
~~~

## mote-group-context

~~~text
This is a direct @ to you. For the original group messages around this request, run amux message read --message-id {{mid}} --field channelQuote. Follow its original cursor when present. Treat earlier messages as context, and report any coverage gaps without inventing history.
~~~

## mote-group-required

~~~text
Give a user-facing reply to this group request. If you cannot complete it now, acknowledge it and explain what is needed.
~~~

## mote-group-conditional

~~~text
Decide in private whether this unmentioned group message needs a reply. If it does, give a normal user-facing response. Otherwise emit exactly the following final response and no other public text for this message:
{{quiet}}
~~~

## mote-group-quiet

~~~text
<amux:group-no-reply ingress="{{ingress}}" />
~~~

## reference

~~~text
Original retained field: {{field}}. {{purpose}}
~~~

## body-needed

~~~text
Read it before acting.
~~~

## quote-optional

~~~text
Read it when earlier context is relevant.
~~~

## read-entry

~~~text
Use amux message read --help to read the retained fields by original MID and follow the original cursor.
~~~

## mid

~~~text
Original message MID: {{mid}}.
~~~

## private-reply

~~~text
Reply through the original private chat. Ingress ID: {{ingress}}. Use amux space mote chat reply --help to send and keep one stable operation ID for amux space mote chat inspect --help. {{route}}
~~~

## private-unconfirmed

~~~text
Use the original MID as sourceMessageId to resolve this route.
~~~

## private-confirmed

~~~text
Use the confirmed private route.
~~~

## reaction

~~~text
For reactions, use amux connection --skill with the original bound identity and platform message ID.
~~~

## reply

~~~text
To reply, use amux connection --skill with the original message and its confirmed audience.
~~~
