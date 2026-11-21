---
tag: mote-promotion
form: prompt
title: Initialize a promoted Mote
description: The first task for the Agent taking over work in a newly established Mote.
examples:
  - label: Initialize the Mote File Base
    template: initialize
    parameters:
      space: MOTE_SPACE_ID
      zone: MOTE_HOME_ZONE_ID
---
# Initialize a promoted Mote

## initialize

~~~text
Initialize this Mote's File Base as part of the takeover. Use amux whoami, the original takeover source and amux mote --skill to identify the exact destination Mote and original conversation.
Destination Mote Space: {{space}}
Destination home Zone: {{zone}}
Read the destination's existing AGENTS.md, SOUL.md, MEMORY.md and related files. Organize the confirmed purpose, decisions, open commitments and next steps as durable context for later sessions. Keep a short index in MEMORY.md linked to the original evidence and relevant notes. Distinguish confirmed facts from proposals and gaps.
Use the authorized original Files operations and verify saved changes by reading them back. Preserve existing user-authored content, role settings and permissions. Keep the source conversation and files intact. Report what was carried forward, which files were verified and any remaining gaps, then continue the original work.
~~~
