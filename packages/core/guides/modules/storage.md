---
summary: "Session history archives, disk reclamation and full recovery points"
roles: "The original local Unix user and local managed Agents checking storage health"
when: "Read Session history, inspect disk use or maintain backups without starting Agents"
---

# storage

<!-- amux:content -->
By default, saving a session updates the original store. To create a separate
recovery point, run `amux storage backup create`. Keep the returned generationId
and inspect that exact generation. Later changes are outside that backup.
Callers of `startHeadlessAgentMux` can enable automatic backups by setting
`automaticBackups: true` at startup.

Use `amux storage backup list` to see the retained generations. Run
`amux storage recovery status` to check capture state and coverage gaps.

A local managed Agent can read the revision with `amux storage source inspect`
and the health summary with `amux storage recovery status`. In a summary, a null
lastGeneration withholds details. It does not establish that there are no backups.

Full recovery details and backup operations require the original local Unix user, with no managed Agent caller
or delegated route. They accept no filesystem path, backup body or replacement
identity. A missing owner is unavailable; another endpoint is not a substitute.

## Identity and source approval history

Run `amux storage authority history --limit 20` as the original local Unix user.
This read-only report compares current signing and Mesh identities, Agent creation
pins and Agent message pins with retained evidence. Pass the returned `nextBefore`
unchanged to `--before` on the same Runtime for older events. A null cursor ends
the list. Each page accepts 1 to 200 events, newest first.

Only explicit successful saves establish approval or replacement. The first
observation of an existing pin cannot establish who granted it. A missing event
records when absence was observed. It cannot date a deletion or establish
revocation. Check each observation and history coverage before interpreting counts.
Missing or unreadable history cannot establish that no approval ever existed.
The report never restores keys or grants access. Keep source IDs and fingerprints
private when sharing diagnostics.

## Session history export

To save just one Session's history in a local user shell, choose an
absolute path outside the state directory and an existing private parent.

```sh
amux storage session archive create --state-directory "$STATE" --session "$SID" --output "$HOME/Archives/session.amux"
amux storage session archive read --file "$HOME/Archives/session.amux" --limit 50
```

Use the original directory containing `agent-sessions.json`. Retry if the
source changes during creation. The receipt includes the size and SHA-256.
The new file is private (0600), compressed and **unencrypted**. It may
contain original prompts and results. Creation never replaces a file.
Keep the archive outside managed backups and control its lifetime yourself.

The original local user can read it independently. Pass a non-null
`nextAfter` back as `--after N` for the same file. The default limit is 50
records (1–200). Use `--index-sha256 HEX` with the original `indexSha256`
to reject a different index on a later page. Each decoded block and the
index must fit within 32 MiB. Oversized values fail without truncation.
Input receipts come first, followed by captured events in
source sequence. Join by original identifiers. Page order alone does not
establish admission time or success. Check `session.gaps`, individual
`gap` fields and `session.excluded`. Tool bodies, attachments, native
files, intermediate reply bodies and native-only answers are outside coverage.
`originalSession` is `locator-unavailable` when there is no saved locator.
For `unchecked`, ask the original owner with
`amux agent history record inspect --host ID --session ID --check-original-session`.
When `originalSession` is `not-found`, `originalSessionGzip: "path-present"` indicates
a readable regular file at the same path with `.gz` appended. The check does
not read its contents, confirm its identity or authorize restoration.
This history-only file cannot restore or resume a Session.
Keep the original and complete recovery points for that purpose.
Local file operations do not accept managed callers or RPC endpoints.

## Recover legacy native history

In the original local user shell, select the retained version 5
`agent-sessions.json.original-<sha256>` by absolute path. The first read
checks the index and returns the original local Session's recorded Run
and historical state. It works even if the native file is unavailable.
Compare that Run with the original reference before continuing.

```sh
amux storage session archive recover --original "$ORIGINAL" --session "$SID"
amux storage session archive recover --original "$ORIGINAL" --session "$SID" --run "$RUN"
amux storage session archive recover --original "$ORIGINAL" --session "$SID" --run "$RUN" --output "$PRIVATE_DIR" --confirm "$FINGERPRINT"
```

With the exact Run, preview checks the missing native path, its private
gzip sibling and the Provider's native identity. Read the record counts,
size, digests and `fingerprint`. Confirm only a trusted original. A digest
does not authenticate the writer or establish continuity. Supported
Providers currently include Claude and Codex. The index limit is 64 MiB,
the expanded history limit is 8 GiB and each JSONL line may use 32 MiB.

Use an existing private directory (0700) by its canonical absolute path
outside the original state and native storage. Allow the expanded size
plus 64 MiB. Confirmation repeats verification and creates a new private
`<fingerprint>.recovered.jsonl` (0600). It may include sensitive prompts,
tool data and output in plain text. No existing file is replaced.
The copy can have gaps even when all records decode. No database, native
session, retirement, authority or workface binding changes. No Run starts
and no input is replayed. Keep the original and any complete recovery point.

To inspect a Session database on macOS, run
`amux storage session compact --state-directory DIR` in a local user shell.
Choose the absolute path of the original directory containing
`agent-sessions.json`. Inspection reports file length, allocation, page size,
whole free pages and reclamation mode. It never creates a candidate.
The `preflight` result reports the same-volume space requirement, availability
and shortfall before checking private allocation. `insufficient-space` skips
that slower check. `no-free-pages` means an incremental database has no whole
pages to reclaim. `unconfirmed` means available space or private allocation could
not be confirmed. The SQLite observations remain available.
Even `offline-check-required` leaves ownership and net savings to verify.

Only after owners, clients and backup readers have exited, add
`--apply-offline`. Older databases require the file length plus 64 MiB of
available space before measuring private allocation and again before
building the candidate. `shared` skips a rebuild if the retained payload
already accounts for the private allocation. `payloadLowerBoundBytes` counts
only the payload examined. `no-gain` leaves the original in place if the
candidate fails either the size or allocation check. `compacted` confirms
replacement with an incremental database.

For an incremental database, an explicit offline call can instead reclaim
up to 256 free pages in place. It checks for 64 MiB plus the selected page
bytes and skips shared files. `reclaimed` reports one batch. Inspect again
before requesting another. `already-incremental` confirms a file with no
whole pages left. History, cold segments and existing backups stay intact.
If publication is uncertain, keep the owner offline and inspect the original
path. Retry to confirm file and directory sync. Compare
`allocationReductionBytes` with `volumeAvailableDeltaBytes` after success.
Concurrent writes affect the volume measurement.

On macOS, run `amux storage backup optimize` to reduce the space used by
existing native history while keeping every recovery point. Each call checks
up to 16 objects and processes at most one file. Pass the returned
`nextCursor` to `amux storage backup optimize --cursor HEX` until it is null.
Start again without a cursor if the inventory changes. This works even with
automatic backups off. It leaves the original files alone and creates no new
recovery point. Other platforms return `unsupported`. The byte counts report
work performed. Check free space on the volume to measure savings.

A batch can finish without optimizing its object. For `unavailable`, inspect the
retained backups for missing or damaged data. For `insufficient-space`, free
space first. For `retry`, try another pass later. In each case, you can continue
to the next object with the returned cursor. A `confirmed` result finishes
checking a previous replacement and leaves the current position for the next
call. If replacement is unconfirmed, repeat the same request before advancing.

Use `amux storage retention inspect` to read this device's saved ordinary
recovery point window and the built-in default. `amux storage retention preview
--keep N` gives the exact recovery points the change would remove, those kept
outside the ordinary window and their reasons, the estimated backup object bytes
eligible for reclamation and a planHash. Use the current count to read the reasons
for extra points under the current window. Source details identify the latest complete
backup or the number of files whose latest available copy a point holds. A proposed point would be created
by applying the plan. Preview leaves backups and policy intact. After
reviewing the proposed change, use `amux storage retention apply --keep N
--confirm-plan SHA256` with the same count and the returned digest. A stale plan
requires a new preview. If the original result is unconfirmed, inspect current
retention and list the original backups before making another change. The
estimated bytes describe backup files. The volume's free space can differ.

For a one-time cleanup of older points where the Session database capture failed
and native binding digests are absent, add `--compact-unbound-generations ID,ID`
to both preview and apply. Choose one or more distinct generation IDs from
`amux storage backup list`. Keep the current count with `--keep N` to leave the
ordinary window unchanged. The RPC field is `compactUnboundGenerations`, an
array of those exact IDs. Omit it to keep the usual safeguards.

**This can permanently remove older native history.** A selected Session's
file group can be replaced only when one later capture covers every file with
the same Session ID, file ID and target path. Other groups stay together.
Matching paths cannot prove the original binding. Review the proposed
removals, then repeat the same selection and count with the returned
`--confirm-plan SHA256`. The selection applies only to that plan.

Each source retains its own revision and capture time. A generation is not an
atomic checkpoint across owners. Inspect gaps before relying on its coverage.
Capture and inspection do not restore files, start or stop Runs, grant input
authority, or resend business input. An unknown reply is an observation gap;
retain the original endpoint and any returned generation reference.

Storage source capture and source release form the private local owner bridge.
Storage source inspect observes its revision without creating an export. A source
consumer may use revision changes to request a new capture from that same owner.
Use one exact captureId to read or join that owner's export. Capture and
preparation return private paths leased for up to five minutes. After consuming
them, use storage source release --capture ID --lease ID with the returned IDs.
Exported file and target paths
are visible on this trusted local route; they are not accepted as input paths or
included in backup list/inspect metadata. Release never deletes original sources.

Use storage backup import --data FILE only as the original local user to admit
an offline original SQLite file by its exact sourcePath and sha256. The source
must be a protected regular file without live SQLite companions. Imported
coverage is explicit and does not claim a complete namespace backup.

Storage restore preflight --data FILE fixes operationId, generationId,
manifestHash and optional exact source/member selectors. Optional inputs select
agentSessionId, runId and submissionId from that admitted original database;
the caller never supplies an ACK or record body. The original input owner checks
the same frozen claim and preserves retirement and the current input slot.
Storage restore apply --operation ID and storage restore inspect --operation ID
continue that exact durable operation. Existing different files are retained;
unsafe old intentions are held by their original owner or explicitly unavailable.
Unknown replies require inspection or retry of the same operation, not a new ID.

If normal semantic startup cannot read its original identity or Session store,
agentmux-runtime recovery-serve --state-directory DIR --store FILE --socket FILE
[--generation ID] exposes this same storage owner without creating a Client,
identity or Session and without activating Native. It requires the original
semantic owner lease; a live owner must be used through its existing endpoint.
No surviving original identity or admitted generation means unknown, never a
fresh replacement namespace. This endpoint does not start, stop or resume Runs.

Use `storage signing inspect` on the original local Unix user endpoint to check
the current Agent signing key. When the owner reports `missing`, the user may
confirm `storage signing replace --data FILE|-` with the reported Runtime and
fingerprint (including null), under one original operation ID. Use
`storage signing inspect --operation-id ID` after an uncertain result, or
repeat the same request. Peer approval of the resulting public fingerprint is
separate from local signing recovery.

Historical creation/message source pins remain backup evidence, not current
permission grants. Restore preflight and final publication refuse these files
with RECOVERY_AUTHORITY_REAPPROVAL_REQUIRED. Select the exact identity members
independently if needed, then use the existing source-trust approval operation.
This refusal does not stop healthy Agents or discard retained original files.
