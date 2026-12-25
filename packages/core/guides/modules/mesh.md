---
summary: Configure and inspect this Core’s authenticated Mesh network and select an original publisher’s ingress.
roles: Original user operators configure their Core; authenticated device readers retain their own endpoint permissions.
when: A machine connects outbound, a gateway propagates topology, or a complete original offer needs a confirmed network entry.
---
<!-- amux:content -->
A Mesh connects network peers and carries encrypted endpoint bytes. Its peer key and
physical path are separate from a Core Runtime, Node publication, device permission
and the signed `adoptedRoute` business delegation chain. A network hop does not
become a business signer, local user or managed Agent.

[inspect settings](../../dist/agentmux-cli-commands.js "amux:generated command:settings.mesh.inspect")
[configure settings](../../dist/agentmux-cli-commands.js "amux:generated command:settings.mesh.configure")
[diagnose this Mac](../../dist/agentmux-cli-commands.js "amux:generated command:mesh.diagnose")
[list Mesh domains](../../dist/agentmux-cli-commands.js "amux:generated command:mesh.networks")
[inspect network](../../dist/agentmux-cli-commands.js "amux:generated command:mesh.inspect")
[select ingress](../../dist/agentmux-cli-commands.js "amux:generated command:mesh.link")
[share a peer code](../../dist/agentmux-cli-commands.js "amux:generated command:mesh.code")
[read a peer code](../../dist/agentmux-cli-commands.js "amux:generated command:mesh.code.read")

## Check a local identity conflict

Use `amux mesh diagnose` on the original Desktop. Its `identityComparison` checks
validated peers in the original and separate profiles even when both services
are offline. `MESH_PEER_SHARED_BY_RUNTIMES` identifies distinct durable Runtimes
with the same peer. Preserve both profiles and use the original owner. Unknown
coverage cannot establish which Runtime should publish. A service may also
report authority history coverage. Only the original local user can inspect
full events with `amux storage authority history`.

## Independent Mesh domains

One original Core can participate in multiple Mesh domains. Use `amux mesh networks` on
its original operator transport to list the configured domains and each domain's current
application state. Use `--domain ID` with settings, topology, link and group commands to
select one exact domain. JSON-RPC uses the corresponding `domain` parameter.

To add a domain alongside a running one, start with `amux settings mesh inspect --domain ID`
for the new domain's revision and independent settings. Use the same domain in the save or
signed group application. Confirm the resulting route with `amux mesh inspect --domain ID`.
Each domain has its own peers, publisher grants and allowed device keys. A device's already
admitted Mesh connection scopes its inspection and link reads to that domain. An added
domain serving as a gateway needs its own `listen` binding and advertised ingress.

## Signed Mesh groups

[inspect a group](../../dist/agentmux-cli-commands.js "amux:generated command:mesh.group.inspect")
[create a group](../../dist/agentmux-cli-commands.js "amux:generated command:mesh.group.create")
[join a group](../../dist/agentmux-cli-commands.js "amux:generated command:mesh.group.join")
[approve an applicant](../../dist/agentmux-cli-commands.js "amux:generated command:mesh.group.approve")
[withdraw an applicant](../../dist/agentmux-cli-commands.js "amux:generated command:mesh.group.revoke")
[renew directory validity](../../dist/agentmux-cli-commands.js "amux:generated command:mesh.group.renew")
[open an original group endpoint](../../dist/agentmux-cli-commands.js "amux:generated command:mesh.group.link")

Create a signed group only on its intended management Core. Begin with `settings mesh inspect`.
Pass the returned settings revision, a new operation ID, gateway settings with an empty
member and peer list, and an explicit directory expiry in milliseconds to `mesh group create`.
The group ID is the configuration's network ID. Keep the management public key and the
invited entry's peer fingerprint and address together. When joining as a gateway, include the
management ingress in the invitation's `issuer` field so it can forward future applications.

On the joining Core, use its own settings revision, an original operation ID, and the invited
group ID with empty `members` and `peers`. A signed `pending` receipt confirms that the
management Core received the original application. On that Core, `mesh group inspect` lists
the pending peer and operation. Use exactly that pair in `mesh group approve`. The joining Core
keeps the original operation and checks for its result. Use the same operation if you need
to check from another invited entry. A signed `revoked` receipt carries no member directory.
Inspect the applied topology separately with `mesh inspect`.

To resolve a device, select its peer ID and signed publisher descriptor in `mesh inspect`.
Pass the group ID, peer ID, original Runtime ID, publisher ID and daemon public key to
`mesh group link`. It returns an origin-scoped offer, a URL, and the available path from the
current Core. A path does not grant device permissions. Use the original separately authorized
device key to reach the endpoint and verify the expected Runtime. A known prior circuit and
the currently available path can differ. Existing manually configured networks remain in their
original mode until their operators separately authorize a group conversion.

In a signed domain, `mesh inspect --domain ID --device-access` requests `network.deviceAccessCandidates`.
Each candidate binds the original Runtime, an admitted peer, and the public key its native client
uses. The display name follows the Node publication policy. Discovery is read-only, and the
receiving device's existing authorization still applies to the requested direction.

When the receiving Mesh endpoint refuses this device before dispatch, its encrypted
reply carries `CONTROL_PERMISSION_DENIED` and `not_applied`. Check device access in
the receiving domain. A Relay disconnect alone, including code 4001 from an older
endpoint, leaves the cause unknown. Preserve the original request and grants.

To approve one candidate, read `settings mesh inspect` on the receiving Core in the same
domain. Submit its current revision and an original operation ID to `settings mesh configure`.
Include `deviceApproval` with the selected `authorityPublicKey`, `peerId`, `runtimeId`,
`epoch`, `revision`, and `keyFingerprint`. Use the original configuration with only that
candidate's `clientPublicKey` added to `endpointAccess.allowedClientKeys`. The receiving
Core verifies the current signed candidate before saving the pin. Inspect the same operation
after an unknown result. The reverse direction belongs to the other receiving Core.

On the Mac experiencing the problem, run `amux mesh diagnose` while Desktop is open.
The default local invocation reads the Desktop socket directly. Its report can include file
and service observations even while the original Core is unavailable. The same JSON text is
available from **Copy local diagnostics** in the Mesh and Node settings. To print that text, use
`amux mesh diagnose | jq -r '.result.report'`. The report contains source-specific results
for the original Core and the separate Mesh identity. A managed Agent needs its original
local caller identity to be verifiable. If that authentication is unavailable, ask the local
operator for the copied report. Copying or reading never starts or repairs a Runtime.

Settings belong to this original Core’s state directory. Read its full current
configuration and revision, then save `{expectedRevision,operationId,configuration}`
through the original local user operator transport. An already verified local
managed caller keeps that scope; a device, guest or delegated transport does not
gain owner management. Network membership grants none of those permissions.
The reply’s `diskDurability` describes only that original save. Keep its operation ID
after an unknown reply and use `settings mesh inspect --operation-id ID`; inspection
may confirm the same already saved bytes, without replaying an old configuration.

To manage one saved remote Core, keep the CLI connected to your original entry
Core and add `--host HOST --expected-runtime RUNTIME` when reading or managing Mesh on that Host.
JSON-RPC accepts the same optional `target:{hostId,expectedRuntimeId}`. To keep a previously observed Core process, include its `expectedOwnerInstanceId` in that target. CLI JSON
can contain it instead of those two flags, never both. The entry authenticates
its real local caller and freezes that saved operator route. The receiving Core
independently authorizes the operator carrier and its exact Runtime/instance;
your Agent capability is never presented as a Session on that other Core.
Device, guest or delegated access cannot borrow this management route.
An obtained original save ACK stays with its owner/revision/operation even if the
observing route later changes; lost transport results remain unknown. Inspect the
same original operation without replay. Leading `--source-host` instead selects
another endpoint and retains your caller; it is not this operator route.

Read `mesh inspect` for `desiredRevision`, `activeRevision` and `apply`. Settings
are adopted live. A failed new listener keeps the prior active listener and network
paths. Other Core services and original Sessions remain usable. The existing explicit
gateway file remains its original source until an explicit managed configuration
adopts a saved revision; reading settings does not import or rewrite that file.

When present, `network.publishedNodes` describes original Nodes that opted to publish
their name or approximate location. Each entry keeps its original peer and the peer
through which the observation arrived. It may be available before this Core has an
endpoint path. Device access, owner settings and membership keep their original
approval boundaries.

`role` is `disabled`, outbound `participant`, or accepting `gateway`. Configuration
uses explicit network/member public-key pins and peer dial endpoints. Its authored
`advertisedIngress` is client-facing and is separate from bind and peer addresses.
No public ingress is guessed from `0.0.0.0`, an OS interface or a connected peer.
A minimal outbound participant can be constructed without reading source:

1. Run `amux settings mesh inspect`; keep its `owner`, `revision`, `identity` and
   the complete default `configuration`. If identity is unavailable, restore its
   original files first; do not invent another peer key.
2. Copy the configuration and set `role` to `participant`, `networkId` to your
   explicit shared domain, and `members` to
   `[{"peerId":"COPY_IDENTITY_PEER_ID","publicKey":"COPY_IDENTITY_PUBLIC_KEY"}]`.
   Keep `peers:[]`, `publishers:[]`, `advertisedIngress:[]` and
   `endpointAccess:{"allowedClientKeys":[]}` for the minimal local participant.
3. Save `{expectedRevision: ORIGINAL_REVISION, operationId: ORIGINAL_SAVE_ID,
   configuration: COMPLETE_CONFIGURATION}` in a file and run
   `amux settings mesh configure --input FILE`. Inspect live adoption separately.

For Desktop pairing, open **Mesh → Connect to a Relay Gateway**. Paste the gateway’s
connection code, review the network and dial addresses, and choose **Connect**.
If the gateway has yet to approve this Mac, use **Copy this Mac’s connection code**
and send it to the operator. On their managing Mac, the operator opens **Mesh → Manage gateways**,
selects the original gateway under **Device to manage**, adds the Mac’s code and
saves on the gateway. Return to the connection page to check the result. It shows
**Connected to gateway** once the original peers have authenticated. A gateway can dial
its own upstream while keeping its dedicated listener and published addresses.
The CLI reads the same public code with `amux mesh code`; `amux mesh code read CODE`
previews it offline. Reading and sharing a code leaves both configurations untouched.

On the exact Core that is dialing, use `amux mesh inspect --peer GATEWAY_PEER_ID`
to read its latest failed outbound attempt. A separate Mesh identity has its own Core
endpoint. `peerDial.lastFailure` reports the exact
address, time, and transport, HTTP upgrade, or Mesh authentication stage when observed.
HTTP 403 confirms the address refused the upgrade. Confirm this Mac’s approval with
the original gateway operator. A null failure means the dialer has no retained
failure for this peer. Inspection reads the existing dialer and does not start an attempt.
The Desktop and CLI show the same `peerDial.guidance` code, summary and recommendation.
From the original authorized operator Core, compare and save the exact gateway
configuration using `amux settings mesh inspect` and `amux settings mesh configure`
with the saved revision and a stable operation ID. If managing a saved Host, use its
original Host/expected Runtime. Verify adoption and authentication separately.
The Desktop's **Send to Mote** passes the selected gateway, this Mac’s public
connection code, and the checked diagnostic to the selected Mote's original Main.
Mote delivery does not establish gateway permission or confirm a connection.

For an actual paired neighbor, explicitly include its pinned `{peerId,publicKey}`
in `members` and add `{peerId, endpoints:[{endpoint:"gateway.example",useTls:true}]}`
to `peers`. A peer accepting only your outbound connection may list you with
`endpoints:[]`; both still explicitly admit the other's public identity.
To accept ingress, choose `role:"gateway"`, `listen:{host:"127.0.0.1",port:8443}`
and the independently authored client `advertisedIngress:[{endpoint:"gateway.example",useTls:true}]`.
The externally terminated TLS ingress need not equal the private bind endpoint.
An explicit external publisher admission is `{serverId,tokenHash}` in `publishers`;
the token hash uses the Relay package's `hashPublisherToken` and never the token itself.
Automatic Core endpoint publication needs no such manual entry. `endpointAccess.allowedClientKeys`
contains independent RPC client's canonical public keys, never network member keys.

A first explicit managed save takes over the complete existing startup configuration
and publisher admission set. A static source's default saved Mesh role does not mean
its actual listener is absent. Inspect `source` and the active listener before saving;
the original explicit configuration file is retained, not silently merged or rewritten.

TLS configuration names original absolute `keyPath` and `certPath` files; private
network keys never appear in public results. The original network identity and
monotonic boot epoch survive Core restart. Corrupt keys are retained as unavailable.

A durable headless Core or Host participant automatically publishes its original
endpoint through the same network owner. Configure `endpointAccess.allowedClientKeys` explicitly; member keys
are network keys, not device client keys. The endpoint checks that exact client pin
before its original DeviceAuthority authorization. Removing a pin releases only its
related device readers, preserving the original Agent and Run. This needs no separate explicit
outbound configuration file. `mesh.inspect.endpoint` reports the real original
complete offer or its unavailable/not-provided state. Its private loopback ingress
is an original endpoint descriptor for `mesh.link`, not an externally reachable URL.
The original device authority and daemon key stay beside the original File Store,
using the same identity and revocation records in headless and Host deployments.
An unavailable or still initializing endpoint does not block network forwarding,
Unix Core access or healthy Native Runs. Restore its original files, then make an
explicit Mesh settings save to retry that endpoint; never replace its identity.
An explicit endpoint source remains authoritative. A memory Store or standalone
control server without an endpoint source truthfully reports `not-provided`.

Network inspection is passive. Its producer identifies the original Core and the
independent network peer. Coverage counts only configured origin advertisements;
it is not remote Native, Agent health, business completion or complete fleet discovery.
Authenticated advertisements and candidate paths can become stale. Circuit opening
independently checks its actual next neighbor and original terminal publisher.

For `mesh link`, supply `{offer: ORIGINAL_CONNECTION_OFFER}` to the chosen gateway.
To choose one of its published addresses, add `ingress:{endpoint,useTls}`.
Omitting that field selects its first advertised ingress. An address outside the
gateway's active configuration is refused. The returned complete offer/url keeps the original `serverId` and `daemonPublicKeyB64` and selects this
Core’s confirmed route through its explicit advertised ingress. Use that returned
URL unchanged. On the accessing Mac choose **Mesh → Use another device**,
open that URL and copy the access key from its device workspace. On the original
target Core, add that key to endpoint access and save. Reconnect from the same
device workspace. Directly authorized device SDK clients and `amux --endpoint URL ...`
consume the same offer. The original endpoint still verifies its E2EE key and device permission;
the network gateway never invokes business RPC as a substitute caller.

Unknown paths or missing ingress refuse only this read and retain the original offer.
An interrupted request keeps its original operation/input identity. Network reconnect,
new path choice or a new observer never replays payload. Existing circuits keep their
adopted network path while healthy; topology improvements affect future circuits.
The separately adopted signed business route, logical hop count and receiver grants
remain unchanged.
