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
Confirm this Mote and the original conversation with whoami and [mote](../guides/modules/mote.md "amux:ref"). Review the source now for decisions, corrections, tested methods and open commitments. Check current progress with its owner.
Read [knowledge-consolidate](../guides/actions/knowledge-consolidate.md "amux:ref") once. Compare against MEMORY.md and relevant originals. Within existing permissions, update only supported changes via Files and verify them. Keep the source intact. Separate handoff tasks from lasting knowledge. Preserve later corrections in the destination.
Report what changed and where, or why nothing changed. Explain any gaps and continue the supported original work.
~~~
