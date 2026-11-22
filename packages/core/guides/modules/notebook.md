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
If the registered path is missing and the Host finds exactly one file with the Note ID within the original workspace, the content receipt gives the observed path in `resource` and the registered path in `relocatedFrom`. This read leaves the catalog unchanged. Incomplete observations and competing matches cannot confirm a relocation.
An older link without a library needs a new copy from the confirmed original library.
If the original library is unavailable, select it or access its authorized Host first.
A link grants no access and does not change the original file or send input.

The Daily date is a separate `journal-day` field in original Markdown. Read it
as `journalDay` via `notebook scan`. To register that day, pass `journalDay`
in the register change. The owner verifies the saved Note and day.

[note editing](../shared/note-editing.md "amux:include")
