---
summary: "Notebook catalog, exact note links and graph operations"
roles: "Agents reading or editing notes"
when: "Resolve, inspect or modify an original Notebook/Note"
---

# notebook

<!-- amux:content -->
Use notebook storage inspect [--operation-id ID] to read the original directory operation,
phase, resource mappings and conversion issues. Inspection never resumes or converts.
notebook storage change --input FILE|- accepts exactly operationId, expectedDirectory and
directory. Keep the original request on a lost ACK; inspect that operation before deciding
whether to continue its original explicit change. Same-directory changes request original
Markdown conversion. A committed storage phase still requires the original Main resource
acknowledgement before the change call returns. Current directory alone does not prove a
lost acknowledgement. Existing settings set notes.directory uses this same owner; the storage
commands retain the complete safe operation projection without internal catalogs or backups.

Create Notes, Daily and shared blocks as .recall.md. Leave an existing file at its exact path
until the original library publishes a resource change. The Notebook owner holds note/catalog
identities and revisions; note bodies stay in
their real filesystem source. Markdown is the only saved body; graph indexes are derived.
Use the original Files writer for content and notebook apply for organization or your own
follow relationship. Authorship comes from the trusted caller, never body declarations.

## Recall object links

Copy a Note as `amux://recall/NOTE_ID?library=LIBRARY_ID` or a saved block as
`amux://recall/NOTE_ID/block/BLOCK_ID?library=LIBRARY_ID`. Read the original `libraryId`
with `notebook ls --with-library`. Open a scoped link with `amux app focus --recall URI` or read the
same library through `notebook inspect --library LIBRARY_ID --note NOTE_ID --content`.
For a local read in the explicitly selected library, use `notebook inspect --note NOTE_ID --content`.
If the registered file is missing, the original Files owner checks its Workspace, the managed Recall directory and the recovery directories selected for this library. A unique result reports the actual `resource` and the registered `relocatedFrom`. Reading leaves the directory unchanged. Incomplete coverage and competing matches remain unconfirmed. A Note with valid identity metadata and invalid body syntax can report its actual location and diagnostic without returning parsed blocks.
An older link without a library needs a new copy from the confirmed original library.
If the original library is unavailable, select it or access its authorized Host first.
A link grants no access and does not change the original file or send input.

## External moves and duplicate IDs

`notebook graph --all --review-file-identities` returns conflicting paths and their saved revisions; a matching digest indicates a possible copy. An exact healthy registered file continues to serve existing links. Managed and selected directories use the original Files owner. A Host without the remote Files binding cannot confirm an observation of that remote directory.

For a remote copy, Desktop checks the saved Runtime pin and the original directory registration. The destination Files owner applies exclusive creation or revision-checked replacement. Replacement must reproduce the independent copy from the exact old body and preserves any Note already registered to that file by the destination. Use `--source-host` to inspect the remote Host’s own registered resources directly. A standalone Host without an authorized Files carrier cannot confirm or publish copies across Hosts.

Use `notebook apply` with the latest catalog revision and the original operation ID:

- `relocate-many` takes `libraryId` and `moves`. Each move has `noteId`, `from`, `resource` and the observed `revision`. All selected addresses are confirmed in one directory transaction. A changed file aborts the entire confirmation. The existing single `relocate` accepts `external: { libraryId, revision }` with the exact old `from`.
- `copy` takes `mode`, `libraryId`, a new `noteId`, `title`, `notebookId`, destination `resource` and `source: { noteId, resource, revision }`. Use `duplicate` with an absent destination, or `adopt` with the exact conflicting file as both source and destination. The old Note keeps its links; the new Note has separate history.

A resource contains `hostId`, `workspaceId`, `workspacePath` and its relative `path`. On a lost reply, `notebook inspect --operation-id ID` reports the copy's directory status and whether its Files write was confirmed.
Retrying the same original copy can register its already present exact destination without writing it again. A known rejection permits a new selection. The Desktop device preference is `settings get notes.autoConfirmMoves`; the default is manual confirmation.

The Daily date is a separate `journal-day` field in original Markdown. Read it
as `journalDay` via `notebook scan`. To register that day, pass `journalDay`
in the register change. The owner verifies the saved Note and day.

[note editing](../shared/note-editing.md "amux:include")
