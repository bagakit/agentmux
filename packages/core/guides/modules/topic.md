---
summary: "Topic categories, real knowledge sources and scoped migration"
roles: "Agents organizing or reading Topic materials"
when: "Discover or edit an original Topic/knowledge resource"
---

# topic

<!-- amux:content -->
The Topic owner holds categories, Topic identity and resource associations; knowledge
stays in real filesystem sources. Begin with topic category ls, topic ls/inspect and exact
knowledge ls/search/read. Preserve returned Host, resource path, Topic and document identity.
For ordinary Topic appearance, `topic ls/inspect` retain the original optional `workspaceId`
and `contentIdentity` alongside `contentKind`; these come from the original workspace and
spatial owner. Use them for the exact `space object avatar` target. Missing identity stays
unknown: neither `zoneId` decoding nor `directoryPath` hashing establishes it.
Use `topic ls --motes all` for the complete Mote directory, including archived Motes.
Use `topic ls --motes new-targets` to discover candidates for new work. It omits
confirmed archived Motes. Read `archiveState` for each returned item and `unavailable`
for observation gaps. An item absent from a partial result may still exist. Keep the
returned original identity and follow `amux --help --full agent open` for Promotion admission.
A Mote display location is not its knowledge directory. Missing/unavailable sources stay
explicit; do not replace a user's SOUL/Wiki or invent a parallel registry.

## Existing Topic storage

The local Host saves an unambiguous original Home owner on startup, after
checking the original content and project. It leaves standalone Space conversion
to explicit approval. Use `topic migrate preview` to inspect outstanding spatial
changes, including legacy ownership. Apply only the reviewed revision with
`topic migrate apply --revision N`. Preserve the returned backup and re-read
the original objects if the outcome is unconfirmed.

A managed project's `.amux/topics/README.md` links to original Topic files.
The Host rebuilds its own unchanged index on maintenance and updates affected
projects after Topic mutations. Keep a manually edited index intact. The index
does not grant access or determine membership. Use `project ls` and `topic inspect`
to check the current original owner.

## Project topics and existing Markdown

Use `project ls --space SPACE` to distinguish managed and directory Topics.
Both keep their original Zone and workface. A link to another Project does not
transfer management rights. Use the original content commands for managed Topics.

To create managed content in a registered Project, use
`topic create --topic ID --title TITLE --space SPACE`. Keep the original ID
on retry. Read `topic inspect --topic ID` to check the current `ownerSpaceId`,
`projectSpaceIds` and `spatialRevision`. With the user's approval, use
`topic move --topic ID --to-space TARGET --revision N` on the original Host.
A Project already displaying the Topic can become its owner. Other references,
files and the original workface stay in place. Resolve an unknown owner before
moving. Existing callers can specify `--category ID` alone. Omitting both
destinations on creation uses the default project.

For a directory Topic, inspect its bound directory with `space inspect --space SPACE`.
Its files share the selected directory, including uncommitted edits. To create one,
read the original revision with `space state`, then use
`space project-topic create --space SPACE --from-zone ZONE --topic ID --title TITLE --revision N`.
Keep the allocated Topic identity. Check the original project after a lost reply.
Opening an existing Zone needs no creation. This action does not allocate a checkout
or move a running Agent.

Directory Topic lifecycle commands use the same exact spatial revision and preserve the
original files, workface, links and identity. Rename with
`space project-topic rename --space SPACE --topic TOPIC --title TITLE --revision N`.
Archive or restore with
`space project-topic archive --space SPACE --topic TOPIC --archived true|false --confirm archive --revision N`.
Transfer with
`space project-topic transfer --space SPACE --topic TOPIC --target-space TARGET --confirm transfer --revision N`.
The target Project must be on the same Host. Remove the classification with
`space project-topic delete --space SPACE --topic TOPIC --confirm delete --revision N`.
Read the current `space state` before each mutation. A stale revision, missing
confirmation or unavailable owner leaves the original workface and links unchanged.

Run `topic project links --space SPACE --zone TOPIC_ZONE` in the owning Project
for either kind of Topic to read its links and revision. To change one, use `topic project link --input FILE`
with spaceId, topicZoneId, expectedRevision, action ("add" or "remove") and
link. A link contains kind ("workface", "section" or "session"), an optional
targetSpaceId on the same Host, and an explicit share mode. `files` keeps a
source-directory reference, `workface` opens a saved project view, and `session`
requires the exact Agent Session, Run, Tab, Region and Zone. Workface and section
targets contain hostId, workspaceId, workspacePath, zoneId and zonePath. A section
also includes its Zone-relative path and unique heading text. Check current
bindings and content when following a link. If the target moved, keep the
original reference until explicitly removed. Links grant no access or membership.
After a lost reply, inspect links before another mutation.

Use `topic knowledge project --space SPACE` to read sources and their revision.
Add `--query TEXT` to search selected Markdown. Follow each result's source index
and relative path back to the original Files resource. A partial result may return
`nextCursor`; pass it with the same space and query to continue while the source
revision remains unchanged. Check unavailable before reporting coverage. For
`topic knowledge source --input FILE`, supply spaceId,
expectedRevision, action ("add" or "remove") and source with kind ("directory" or
"markdown"), path and resource. The resource pins hostId, workspaceId, workspacePath,
zoneId and zonePath. Removing a reference leaves original files in place. Inclusion
does not add startup instructions.

For an existing Topic, look up `materials` on the original Zone with `project ls --materials`.
Open `materials.overview` through Files. To include the folder on request, use
`materials.path` with kind `directory` and the original resource. For a dedicated
Topic home, `.` means that one Zone's folder. Keep its `topic.md`, Wiki and files
in place. Do not initialize another template inside it or index the whole Workspace.

For an explicitly requested knowledge template, run
`topic knowledge template --input FILE` with spaceId, resource and action "preview".
Omit topicId only to initialize the empty working directory itself.
For a directory Topic, include its topicId and original Zone in the owning project.
This targets `.amux/topics/<topicId>/` under that working directory, even when
the project has other files. Review the paths to README.md, refs and outcome.
The preview may reuse existing parent directories. It must never replace a Topic
folder. Creating materials does not change the working directory or add a source.
Use the same target, including any topicId, with action "apply",
a new operationId and expectedPreview from that preview. Check every item. After
a partial or unknown write use action "inspect" with the original operationId
and target. Current files cannot confirm a lost write receipt. Never replay
an uncertain initialization.

## Confirm an earlier knowledge save

Retain the original `topic inspect` identity and its Workspace root when opening a draft. Pass
`--expected-resource FILE|-` to `topic knowledge read`, or include `expectedResource`
in the existing JSON for `topic knowledge write`. Use `hostId`, `workspaceId`,
`workspacePath`, `zoneId`, and `zonePath` (`directoryPath` from inspection).
A successful bound reply returns the verified `resource`. A matching entry ID or
body from a different resource cannot confirm an earlier save. The write still
uses the original `expectedRevision`. Use `--entry-resources` on knowledge list or search
to retain the resource observed with each returned Topic’s entries. A matching saved body
is a current observation. Only the original write response certifies that submission.

## Search a Project's Topics

Use `topic knowledge search --space ID --query TEXT` with the Space from
`project ls`. Add `--topic ID` to narrow the search to one Topic displayed
in that Project. The Host selects members before counting matches. A document
may match even when no saved entry matches. Open the returned file target
directly. Use `topic knowledge project --space ID --query TEXT` for the
Project's explicitly collected Markdown sources.

## Read an original search observation

`topic knowledge search` returns `observation.record.searchId` together with the original
query, scope, outcome and measured costs. Use `topic knowledge history --search ID` to read
that retained observation without repeating the search or reading document bodies. Optional
`--space ID`, `--topic ID` and `--query TEXT` match the original recorded scope
and query exactly. The Project filter excludes older records with no recorded
Space. Apply `--limit N` to the matching records.

History reports `hasMore`, retention and unavailable independently. An absent record can
mean it was not saved or has been pruned; it never proves that the search did not run.
History failures preserve original search results, files and workfaces. Inspect or repair
the original history owner before another explicit query; do not automatically rerun a
search to fabricate its missing original observation.

## Use the existing structure

- topic.md: short current purpose, confirmed context, key decisions, open questions and links to
  useful knowledge. Keep this entry current instead of growing it into a full work log.
- refs/: original source material and evidence, with enough provenance to find the originals.
- outcome/: reusable findings and deliverables, linked from the short Topic context when useful.
- .agents/: concise collaborator identity and handoff context, not report archives or live status.
- Wiki: selected startup instructions and context. Saving ordinary knowledge does not turn it into
  a Wiki rule or automatically inject it into every discussion.

Keep existing files and organization; these roles do not require a new taxonomy or moving old
material. When a Project or Task already owns code, bulk data or execution logs, link its relevant
evidence instead of copying it into Topic summaries or collaborator plaques. Existing structured
knowledge entries remain on topic knowledge ls/search/read/write; documents stay with Files.
For a Mote's identity and short MEMORY.md index, use [mote](mote.md "amux:ref") and its exact original home.

## Maintain useful knowledge

[Look up prior work](../../protocols/knowledge-consolidation.amux.prompt.md#lookup "amux:include")
At a confirmed decision, important correction, reusable result or open commitment, assess what a
future collaborator needs. Before reporting a meaningful step complete, update the relevant original
knowledge and the short topic.md context or links when needed. No extra note is needed when nothing
useful changed; do not copy every turn or make maintenance a setup questionnaire.

Keep source, date, scope and evidence links, and distinguish facts, confirmed choices, inferences,
proposals, open commitments and completed work. Correct the relevant existing note or entry rather
than accumulating conflicting dated reports; mark superseded conclusions clearly and refresh links
so the old conclusion is not still presented as current. Preserve original evidence and unrelated
user material. Knowledge is context, not current authorization or live Project/Goal/Session/Run state.

Use [file](file.md "amux:ref") for original documents and the current topic knowledge command help for
structured entries. Read the latest exact resource, save with its revision/CAS and read back before
claiming the knowledge is maintained. Report a needed update that was not saved or confirmed;
inspect the same original after an unknown result instead of blindly writing again. Keep credentials
out of ordinary knowledge. Do not start another Agent, schedule or extra model round for maintenance.
Saved files, delivery to a new Session and actual model use remain separate facts; existing Sessions
retain their earlier context and are not hot-updated or restarted by a file edit.

Create/move/write only within the authorized exact resource. Inspect current revision and
the current help before a change; retain operation and source references through the result.
Migration preview is a read; migration apply is a separate scoped write using its original
preview and expected facts. A preview or navigation never certifies a completed migration.
After an unknown write, read the same original Topic/knowledge/migration owner before an
explicit retry. Preserve original files and working surfaces until actual saved results
are confirmed, and report gaps rather than guessing that absent observations mean deletion.

## Promote an original Topic into a Mote

Use `amux topic inspect --topic ID` to retain its exact content and Zone. After the
user authorizes promotion, call `amux topic promote apply --topic ID --operation-id OPERATION`.
Promotion retains the original Agents, conversations, files, category entry and knowledge.
It adds a persistent Mote identity. Promotion leaves message delivery and Agent
startup to separate actions.

Read `amux topic promote inspect --topic ID` to discover its original operation.
After a partial or unknown result, inspect with the original `--operation-id`;
explicitly apply that same operation to continue. Do not generate another operation
or create a replacement Mote. A complete receipt confirms personality, directory
and spatial registration together. Knowledge commands keep using the original Topic ID.

New Topic promotions also honor the original `promotion.enabled` setting. Disabled
admission refuses only the new promotion; existing Agents, Motes and original
partial-operation inspection/explicit continuation remain available. Promotion
configuration is in Settings → Promotion. An ordinary Agent's work enters a
chosen Mote through Takeover. Read [agent](agent.md "amux:ref args code") and `amux --help --full agent open` for
that path and its original Agent and Main boundaries.
