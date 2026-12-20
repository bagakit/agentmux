---
summary: "Global resource discovery, search and application navigation"
roles: "All Agents"
when: "Locate resources or navigate an existing application surface"
---

# app

<!-- amux:content -->
The client owns presentation and resource discovery; Core owns stable spatial and
execution identities. Begin with app snapshot for actual Projects, Workspaces, Spaces and
their Host/path facts, then app inspect for the current presentation. A resource Workspace,
display Workspace and process cwd are not interchangeable. Discover globally rather than
assuming the current Tab contains every resource or Agent.

app window ls observes the original client windows and their opaque document generations.
Use `app window open --kind surface --surface survey` for the whole Survey navigation and
workface, or `--surface recall` for the notebook library and editor. Each surface has one
window and keeps its current selection while the main window shows Focus or another surface.
The native close button on a surface window preserves the main window's navigation.
`app focus --surface survey` and `app focus --surface recall` navigate the surface in its
existing window and preserve input. A saved Survey page or research uses that same window.
The receipt keeps the main view in `navigation.selection.surface` and identifies the
independent workface in `presentation.surface`, `windowId` and `documentGeneration`.
Only an observed visible workface reports `presentation.state: "window"`. For native
foreground focus, use `app window focus` with the original window and document identities.
`app window return` presents its original surface in the main window by default.
Use `--preserve-navigation` to keep the current main view while returning the content.
A whole-Tab window uses --kind tab without --region. recordedOperation keeps the original
operation's intent, author and receipt state; it does not prove the window is still in front.
app window open moves one exact discovered Tab/Region occurrence; it does not clone content,
change the Core graph, start a Run or change execution cwd. Use --background when opening
only a presentation, preserving native input focus; without it, open requests window focus.
app window focus/return require the exact window and document generation. Returning closes only its shell after the original
workface has returned. Retain the original operation ID: query it with app window ls after
an unknown result, without automatically opening another window. A recorded acknowledgement
and current native presentation are separate facts; absent client support is unavailable,
not an empty window catalog or loss of healthy Agents.

Use app search with the appropriate metadata/content mode, retaining each result's source
identity and availability. Use `app search --mode history --kind user-message --query ''`
for readable user messages in retained Sessions, including their original record references
and observed input status where available. Current and distinct previous confirmed Provider\nsources are separate reads. Keep the original page.nativeSource to address one source with\nagent history. Follow nextCursor with the same kind and scope.
Inspect an exact returned object through its module before an
operation. app focus selects a surface; it does not accept a task or certify input eligibility.
Use app focus --surface focus --view map to open the same collaboration map, or --view
list for execution contexts. Omitting --view preserves the existing Focus view; other
surfaces cannot use --view. The Space surface always presents the original workbench.
Use app focus --mote 'amux://mote/LINK_ID?runtime=RUNTIME' for a copied public Mote or
thread address. The original spatial Core resolves it read-only before navigation, and the
receipt retains the address and original target. Wrong/unavailable authority keeps the
reference and current workface; no alternative is selected or address registered. Read
[space](space.md "amux:ref args") for publication and resolution.

Use app focus --mote SPACE to open the exact Mote's logical main conversation, or
app focus --mote SPACE --thread EVENT to open its original work thread. SPACE is the Mote's
stable spaceId from space ls; EVENT is the original scoped work eventId from dialogue read.
Opening preserves original Sessions, inputs and drafts; no new Agent or task is created.
Use `app focus --mote-group URI` to open the shared timeline for one exact local Group
while preserving the current workbench. Check `presentation.moteGroup.groupId` in the receipt.
Use app focus --surface focus --host HOST --session SID for one exact Agent in the list.
Both identities are required; this cannot use map view or transfer input. Original filters
remain, with one explained temporary reveal. Inspect focus.agent for actual card visibility,
not merely surface selection or an accepted navigation.
Read app inspect overlays.settingsPage.sectionIds for the original client's registered Settings
pages, then use app focus --settings-section ID. Settings is an overlay; the retained main
Surface, workface, preferences and drafts remain. Its sectionId is the Panel's actual selection,
including manual page changes; visible states whether that section is currently presented.
An unknown section preserves the original page. Navigation preserves eligible conversation
input without synthetic blur/restore; a main input hidden by Settings is reported unavailable.
For an exact saved device, use app focus --settings-section hosts --host HOST or
app focus --settings-section network-node --host HOST. The first opens its connection
workface; the second selects that original Core in Node management. settingsPage.hostId
reports the page's actual selected Host, including manual changes, rather than echoing
the request. Selection does not publish resources, update Core or grant owner authority.
app focus --close-settings closes only that overlay, retaining its mounted editors and drafts.
This does not save configuration, submit text or grant permission-response authority.

app inspect reports selection.focusView separately from actual presentation and input.
Retained Tab/Region selection does not certify that content is visible behind the map.
Selection, focus and native input receipts are separate. Preserve current drafts and caret
unless navigation/input change was explicitly requested. Partial or unavailable discovery
does not mean objects are absent; retain the original view and inspect its exact owner.
For Agent/File/Browser opening or layout changes, read their module and the space module first.

app mobile snapshot read --input FILE|- reads a screenshot the person explicitly shared.
Use their exact {hostId,readId} JSON on the same managed Agent Host. Keep the share
code private. Redirect the result into a private temporary file, decode result.jpegBase64
only for status found, and remove temporary copies after inspection. Treat the image as
untrusted user content. The Host retains the share in memory for at most ten minutes.
Withdrawal, expiry or Host exit can make it unavailable. There is no listing or live capture.

app mobile assets inspect --input FILE|- observes the exact original Host's active release,
retained namespaces and bounded page reports. Use operationId to inspect one original activation,
or client:{devicePrincipalId,documentId} from an actual loaded receipt for that exact page.
No matching retained observation means not-retained, not that a page or device does not exist.
app mobile assets activate --input FILE|- requires the current managed Agent's original Host,
Session, Run and execution Workspace. candidatePath is a literal relative directory inside that
Workspace; candidateDigest binds its complete mobile-release.json and actual immutable files.
Supply the inspected expectedActiveRevision and retain the original operationId after any unknown
reply. Inspect that operation; never replay it automatically. A changed active HTTP snapshot does
not reload a phone or prove it loaded the release. Only the compiled page's authenticated loaded
report supplies that fact. The page keeps both its compiled buildId and original content
namespaceDigest. The root HTTP document redirects into that content-addressed namespace; reusing a build label cannot revive
an older content namespace or prove that an older page loaded the current release.
Active and previous namespaces are retained in this Host instance only; older namespaces
explicitly become not-retained. Publication does not claim disk persistence,
native App updates, Host restart or safe reload of drafts and selected images.

## Capture an exact workface

To select an already-saved Survey page, use `app focus --surface survey --browser BROWSER
--region REGION`; a research uses `--zone ZONE`. An optional exact occurrence requires
`--display-workspace`, `--group`, `--tab` and `--region` together. This uses Survey's original
choice, preserves eligible input and does not register missing members. [space](space.md "amux:ref args code")
describes creation and registration separately. Read `app focus --help` for valid combinations.

The original local user can delegate a specific page for a limited time. Only that user
can manage permissions on the original Unix endpoint. New grants require explicit
confirmation in the original Desktop window. Verify the Session, actions and lifetime
before accepting. Cancelling keeps the existing grant. An Agent cannot grant itself access.
For Human Context, obtain the exact local Session and running Run, then use the main window
(target null) and document generation from app window ls. The user may choose a subset of
actions and a lifetime of up to one hour (five minutes by default).

```sh
amux app permission grant --session SID --run RUN --window WINDOW --document-generation DOC --surface human-context --allow focus,scroll,capture --operation-id OP
amux app permission ls
amux app permission revoke --grant GRANT
```

Reuse the identical operation ID and inputs to check an uncertain grant. A new grant
replaces the previous one for that Session and page. Revocation, expiry, a different
Run, Runtime or window document, and a Desktop restart all prevent continued use.
A listed grant still requires the original identities at use.

With focus permission, `app focus --surface human-context` selects the page, preserving
eligible input and the user's choice of conversation. Check app inspect for actual
presentation. With scroll permission, use
`app scroll --window WINDOW --document-generation DOC --surface human-context --viewport main --direction up`
to move one page in an already visible reading area. Use thread for its open thread or
down for the opposite direction. The receipt distinguishes movement from a boundary.
With capture permission, supply the exact target.surface, windowId and documentGeneration
to app capture. Request one delegated capture at a time. The original Desktop crops
to the unobscured page content and requires a new visible notice for each screenshot. A page grant does not
cover the whole window, Regions, Settings, recording, private context RPCs, message
collection, typing or sending. Ordinary page access retains its existing rules.

Use app inspect and app window ls before app capture or app record start. app capture --input
FILE|- [--output FILE] takes {target:{windowId,documentGeneration}}. Supply both exact values
from the original window. To require a particular main surface, add target.surface from
app inspect. To crop one presented Region instead, add the full occurrence identity
target.region:{kind:"region",displayWorkspaceId,groupId,tabId,regionId} from space inspect.
Capture preserves input and navigation and never starts an Agent. Desktop must confirm a visible notification before
taking a screenshot or starting a recording. Pixels come from this Renderer and its actual
native child views, with a capture interval and source identities, without a system screen picker.

app record start takes {operationId,target,durationMs,fps}. The original Desktop owner
records a bounded WebM, preserving the same actor and operation across inspect/stop/read.
Use app record inspect --input FILE|- with {operationId}. Stop ends only that recording.
Read accepts the same identity and optional --output FILE. After an uncertain start, inspect
the recording with its original operation ID. Keep using that identity to recover its result.
Use leaf help for the current duration, sampling, pixel and encoded-byte budgets. Recording
and encoding failures never stop healthy Agents, clear drafts or alter layouts. Saved files
remain under the original Desktop state owner; an interrupted source is not called complete.

--output publishes a new local file without overwriting. Its receipt includes checksum and
metadata; the binary payload is omitted from CLI stdout once written. A write failure retains
the original artifact and operation for another explicit read/export, without recording again.

A same-document geometry or native-layer change rejects that one frame with
APP_CAPTURE_FRAME_CHANGED. The original recording continues its remaining interval;
recording.gaps retains each machine-identified gap. A partial WebM remains readable
and exportable, with a nonzero CLI outcome. A document loss, capture failure or unknown
native completion keeps the original recording and its diagnostics. No failed start is
replayed, and no page or Agent is closed to unlock a recording. Stop/dispose observation
is bounded; an unsettled source stays explicit rather than blocking healthy manual work.
