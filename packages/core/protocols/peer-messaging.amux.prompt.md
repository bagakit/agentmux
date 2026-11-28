---
tag: peer-messaging
form: prompt
title: Peer messaging guidance
description: Discovery and reminders for originals and reference notifications.
examples:
- label: Peer messaging guidance
  template: entry
---

# Peer messaging guidance

## entry

~~~text
If the task needs collaboration, choose native subagents or independent Sessions. Read message --skill first. Keep the original body, operation ID and MID on retries.
~~~

## reminder

~~~text
Use amux message --skill to reply to a peer Agent or delegate. Handle the original request within your current responsibilities and permissions.
~~~

## reference

~~~text
Read needed originals one at a time by exact MID with amux message read before acting (see message --skill).
Report as agreed. Raise blockers promptly.
~~~
