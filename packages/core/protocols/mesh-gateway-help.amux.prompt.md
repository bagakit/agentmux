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
Help me connect this Mac to the selected AgentMux Mesh gateway. Use [mesh](../guides/modules/mesh.md "amux:ref"). Use the recorded failure code, exact network and public identities, and explain which facts you can verify.

Original Mesh connection context:
{{context}}

Start on the Mac experiencing the failure. With Desktop open, read amux mesh diagnose there, or ask its operator to use Copy local diagnostics in Mesh or Node. Match the dialing Runtime and peer in this context to the original and separate identities in that report. If you are on a different Mac, request that report from the affected Mac. Check the original identity, service, selected Node, network revision, endpoint and saved device binding separately. Report the first observed failure, its time and code, and any remaining unknowns.

Read mesh inspect --help and use --peer at the exact dialing Core if more detail is needed. An HTTP 403 identifies a rejected upgrade at the dial address. Use the time, peer and endpoint to request gateway-side evidence only when needed.

On the authorized gateway operator route, use settings mesh inspect --help and settings mesh configure --help. Confirm the gateway identity, decode the original public device code, and check the exact member and neighbor. If the existing user authorization covers the configuration change, use the original owner's saved revision and one stable operation ID. Preserve unrelated configuration, keys, and sessions. If access or an approval is missing, give the person the specific next action.

Report the actual configuration receipt and live authentication separately. Keep unknown results and original operation IDs for inspection. Use the existing CLI and owner permissions for any change.
~~~
