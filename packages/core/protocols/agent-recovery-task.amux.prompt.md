---
tag: agent-recovery-task
form: prompt
title: Conversation recovery and analysis
description: Assist with original work or continue a chosen transcript prefix.
examples:
- label: Conversation recovery and analysis
  template: continue
  parameters:
    transcript: 'User: EXAMPLE'
---

# Conversation recovery and analysis

## continue

~~~text
Use this conversation history through the selected point to continue the authorized work in your new Session.

{{transcript}}
~~~

## analyze

~~~text
Explain what the original Agent actually delivered and how the person can check it. If work stopped, identify the unfinished step and what would let it continue. Finish after reporting your findings.
~~~

## original

~~~text
Original Agent Session reference: {{source}}

Use amux agent history with --host from hostId, --session from agentSessionId and --source from historySource above. See amux agent history --help for paging. Follow nextCursor at the same owner. Preserve provenance, unavailable sources and gaps. For a large fragment, use its documented continuation.

Tie each material finding to the person's original request and a source they can revisit. If an outcome is unknown, say what evidence is missing. This task ends with the analysis.

Observed recovery diagnostic: {{diagnostic}}
~~~
