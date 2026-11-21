---
tag: mesh-gateway-help
form: prompt
title: Mesh gateway connection assistance
description: Pass the checked Mesh diagnosis and original public pairing context to the selected Mote.
examples:
- label: Mesh gateway connection assistance
  template: diagnose
  parameters:
    context: MESH_CONNECTION_OBSERVATION
---

# Mesh gateway connection assistance

## diagnose

~~~text
Help me connect this Mac to the selected AgentMux Mesh gateway. Use amux mesh --skill. Use the recorded failure code, exact network and public identities, and explain which facts you can verify.

Original Mesh connection context:
{{context}}

The dialing Core is identified in the context. It may be a separate Mesh identity, and your local Core may be elsewhere. Reach it or the gateway through its original authorized route. Read mesh inspect --help and use --peer with the original peer at the dialing Core. For an HTTP 403, check the original gateway's admission and proxy rules before deciding what denied the upgrade.

On the authorized gateway operator route, use settings mesh inspect --help and settings mesh configure --help. Confirm the gateway identity, decode the original public device code, and check the exact member and neighbor. If the existing user authorization covers the configuration change, use the original owner's saved revision and one stable operation ID. Preserve unrelated configuration, keys, and sessions. If access or an approval is missing, give the person the specific next action.

Report the actual configuration receipt and live authentication separately. Keep unknown results and original operation IDs for inspection. Use the existing CLI and owner permissions for any change.
~~~
