---
summary: "Original storage backup generations and recovery coverage"
roles: "The original local Unix user"
when: "Capture or inspect admitted storage owners without starting Agents or replaying input"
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

These commands require the original local Unix user, with no managed Agent caller
or delegated route. They accept no filesystem path, backup body or replacement
identity. A missing owner is unavailable; another endpoint is not a substitute.

To inspect an older Session database on macOS, run
`amux storage session compact --state-directory DIR` in a local user shell.
Use the absolute path of the original state directory containing
`agent-sessions.json`. The command works locally without an RPC endpoint.
Inspection reports allocation and whole free pages. A page may also have gaps.

Only after all owners, clients and backup readers have exited, add
`--apply-offline` to rebuild the original file for incremental reclamation.
The command checks for the source file size plus 64 MiB of free space
on the same volume before measuring APFS allocation and before writing.
A `shared` result means the retained payload already accounts for at least
the space the old file alone could release. The check stops at that point.
`payloadLowerBoundBytes` counts only the payload examined. A `no-gain`
result means the candidate failed the size or allocation check.
Both results leave the original in place. The command preserves history, cold segments
and existing backups. If publication is uncertain, keep the owner offline,
inspect the original path and retry to confirm the file and directory sync.
Compare `allocationReductionBytes` with `volumeAvailableDeltaBytes` after
success. Concurrent writes on the volume affect the latter.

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
