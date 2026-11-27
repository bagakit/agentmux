---
summary: "This Core's published identity, real resources and bounded shared directories"
roles: "Owner users managing publication; callers reading the same published boundary"
when: "Inspect a Node, read shared resources or explicitly edit this Core's publication"
---

# node

<!-- amux:content -->
To investigate this Mac’s Node, Mesh and original identity together, use `amux mesh diagnose`
on this Mac with Desktop open. The same local report is available from **Copy local diagnostics**.

A Node describes what one original semantic Core publishes. A Host ID is this client's
configured route; alias is a mutable locator, never authentication or a global registry.
Use node inspect --host ID to obtain the original Runtime, policy revision, published
root references and default landing. An expected Runtime pin follows that original Node
across alias rename. Alias collision or an unavailable route never selects another owner.

Owner management is settings node inspect/configure. An authenticated local managed
Agent on the original user operator transport can carry out a user-authorized policy
change. Use settings node inspect/configure --host ID --expected-runtime RT, with
--input FILE|- for configure's {expectedRevision,operationId,policy}. Both route flags
are required together, or use target:{hostId,expectedRuntimeId} in the JSON input.
Without target the operation stays at its original endpoint. The receiving Core
independently requires its original operator carrier. Device, guest, publication-only
and delegated transports do not gain owner authority. The originating Agent is
verified at ingress; its capability is never sent as another Core's local identity.
Node policy receipts identify the policy and operation and contain no actor field.
Private owner measurements, trust and keys keep their separate permissions.

Read the complete private policy before saving and preserve its allowed/denied/default
paths. Published roots do not represent that complete policy. Policy is
{alias,displayName?,shareMeshProfile?,shareResources,allowedPaths,deniedPaths,defaultPath,mapLocation?}. Alias may be empty; a declared
alias is one lowercase DNS label. The optional display name preserves case and spelling. An explicit empty value clears the name.
Enable `shareMeshProfile` to announce its name and coarse location to admitted Mesh peers, independently of device access.
Owner paths are literal absolute paths. The default
path is navigation, not an Agent working-directory change or an OS sandbox.

Configure carries expectedRevision and an explicit operationId. Keep that original ID
when a save is unknown; settings node inspect --input with {operationId} observes and
confirms the same saved bytes without replaying configuration. Inspect waits for accepted
saves on that unique Core owner. For an explicitly requested ID, operation:null means no
record was found after those saves settled and the current policy does not name it. It is
not a success receipt. A missing record named by current policy is unavailable, never
reported absent. An authorized operator may explicitly start a new save; the old request is not replayed.
Existing Agent, Run and
full-owner SSH capabilities are independent of Node publication and remain available.

Map publication is optional. In Settings → Node → Map location, enter a place name
and latitude/longitude and save the publication. Read it with
`amux node location --host ID [--expected-runtime RT]`. The result identifies the
original Node and includes either `location:null` or latitude, longitude, label and
source. `meshPeer`, when present, links that same runtime to its current network and
peer ID. A private pin in the viewer's map is a separate annotation. A saved device link
can also supply its own location while its authorized workface is connected. Open
the device and refresh the map to read it. Reading the map never starts a closed
workspace or borrows the gateway’s position for the device.

The original Node uses the following sources in order.

1. The owner policy's `mapLocation` object carries `coordinates` as “latitude, longitude”,
   `label` and `estimatePublicEgress`. Empty coordinates clear the declared position.
2. A fleet operator may set `AGENTMUX_NODE_SITE_CATALOG` in the original Core's
   environment to a local JSON file. Each array entry has a label, numeric latitude and
   longitude, and one or both of `runtimeIds` and `subnets`. Register known physical
   sites and dedicated site networks only. For example, this illustrative entry uses a
   documentation subnet: `[{"label":"Example site","latitude":51,"longitude":-2,"runtimeIds":["example-node"],"subnets":["192.0.2.0/24"]}]`.
   An exact Runtime ID takes priority over any subnet. Otherwise the Core compares
   its own non-loopback interface addresses against IPv4 or IPv6 CIDRs. A site match
   must be unique. Remove a registration or unset the catalog to withdraw that source.
3. If the operator enables **Estimate from this node’s internet connection**, a map
   read can ask GeoJS about this Node's own public egress. A VPN or gateway can put
   that region far from the device. Only the rounded point, place label and estimated
   radius are published. Turning the option off takes effect on subsequent reads.

An unconfigured or unavailable source leaves the location unknown when no other
source applies. Map publication grants no additional device access.

Published node.resources applies the sharing policy to every caller. Withheld contains
no sample. settings node resources is a separate authenticated owner read. Measurements
identify Runtime, Core instance, process and producer time. OS CPU values and process CPU
are cumulative counters; interval rates require two compatible samples. OS free RAM is
not Linux available RAM. Core-process RSS is not all Agents or the whole App. Missing
sources remain unavailable; no synthetic network speed or fabricated history is supplied.

On the original local user transport, use `amux route edges` to find a saved Relay edge
and its pinned Runtime. `amux node resources --relay-edge EDGE --expected-runtime RUNTIME`
reads that target's published resources through its approved device carrier. A Mesh
publisher seen on the network has no device grant. This selection never applies to owner
settings or private measurements.

filesystemIo reports this Core process's cumulative readOperations/writeOperations,
not bytes or Agent child-process work. Its scope is filesystem on Unix and process-io
on Windows; these are operation counts, not disk/network bandwidth. Interval ops/s
requires matching Runtime, Core instance, PID and scope plus two successful samples.
A missing field on an older source or an unavailable metric is not a measured zero;
other successful measurements remain usable.

node files list/read take --input JSON and the exact returned root reference plus a
literal relative path. Denied descendants and links outside the published root are not
shared. Refresh publication after a stale root or policy. List offset/nextOffset and
revision continue one directory; read offset/nextOffset and revision continue one file.
Limits bound each page or block, never all legitimate cumulative content. File bytes are
base64, not executable HTML. Published payloads do not expose private absolute paths.

node resolve locates Node metadata only. It does not grant Agent input, Capsule interaction,
raw file/git/shell access or arbitrary runtime.invoke. Resolve original objects through
their own owner. A remote Capsule's loopback URL is not a local page on this client.


node locate --alias LABEL [--expected-runtime ID] observes only the current configured,
authenticated Host scope, including configured routes whose clients are not yet prepared.
An unavailable configured route stays an issue rather than disappearing from the scope.
It returns status, matches and issues. Each match preserves the
original publication and hostIds containing all confirmed carriers of that Runtime;
hostId selects confirmed canonical local when present, otherwise configuration order.
Multiple carriers of one Runtime are not multiple Nodes. This does not discover a mesh.

A bare alias is unique only when exactly one Runtime matches and every admitted Host was
observed. Unknown scope gives unconfirmed (CLI exits nonzero), while two known matching
Runtimes remain ambiguous. Missing means no match and no unknown scope. An original
Runtime pin selects that identity across alias rename and may be unique while retaining
unrelated scope issues. Unknown source never selects a first candidate. Locating metadata
does not grant Agent, Capsule or owner access and never creates or resumes a replacement.
