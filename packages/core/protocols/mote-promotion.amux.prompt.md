---
tag: mote-promotion
form: prompt
title: Bring original work into a Mote
description: Preserve useful knowledge when taking over work in an existing or new Mote.
examples:
  - label: Continue in an existing Mote
    template: integrate
    parameters:
      space: MOTE_SPACE_ID
      zone: DESTINATION_ZONE_ID
  - label: Initialize the Mote File Base
    template: initialize
    parameters:
      space: MOTE_SPACE_ID
      zone: MOTE_HOME_ZONE_ID
---
# Bring original work into a Mote

## integrate

~~~text
Continue in this Mote as a work Thread. Keep its Main, identity and settings intact.
Destination Mote Space: {{space}}
Destination Zone: {{zone}}
Confirm the File Base through the destination Mote Space. The work Zone can be an associated directory.

[Carry forward](mote-promotion.amux.prompt.md#handoff "amux:include")
~~~

## initialize

~~~text
Initialize this Mote's File Base as part of the takeover. Establish its confirmed purpose and useful file entry points without replacing existing user content or role settings.
Destination Mote Space: {{space}}
Destination home Zone: {{zone}}

[Carry forward](mote-promotion.amux.prompt.md#handoff "amux:include")
~~~

## handoff

~~~text
Use your whoami result, the original takeover source and amux mote --skill to confirm this destination and original conversation. Review that work now for decisions, corrections, tested methods, open commitments and next steps. Read the destination's AGENTS.md, SOUL.md, MEMORY.md and relevant originals. Keep the source intact and check live progress with its owner.

[Extract](knowledge-consolidation.amux.prompt.md#extract "amux:include")
[Compare](knowledge-consolidation.amux.prompt.md#compare "amux:include")
[Method](knowledge-consolidation.amux.prompt.md#method "amux:include")
[Integrate](knowledge-consolidation.amux.prompt.md#integrate "amux:include")
[Verify](knowledge-consolidation.amux.prompt.md#verify "amux:include")

Use amux file --skill for authorized edits. Say what was carried forward and where, or why nothing changed. Report any gaps and continue the supported original work.
~~~
