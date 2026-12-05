# agent native

<!-- amux:content -->
## Find a saved conversation

Run `amux agent native ls --host HOST --executor EXECUTOR`. Add `--workspace-path PATH`
to filter by original execution directory. Discovery starts no Run. Keep partial
issues and unsupported results visible.

Read a candidate with `amux agent native history --input FILE|-`. Supply `hostId`,
`executorId` and the exact returned `source`. Follow `nextCursor` with that same
selection. Reading and cancellation operate no Session or Run.

For inputs of a retained Agent, use
`amux agent history --host HOST --session SESSION --source native --kind user-message --query TEXT`.
Pin `--native-provider ID` and `--native-session ID` to the retained source.
Use `--source captured` for captured inputs instead. Matching is literal and ignores
case unless you pass `--case-sensitive`. Keep the Host, Session, source, pins and query
options on every page. A zero-match page with `nextCursor` is incomplete. The scan can
reach `--scan-limit` records before finding `--limit` matches. Appends do not move the
window. On expiry, start a fresh query. The original Agent, inputs and non-query
history remain available. Inspect each `userMessages` entry for author and channel.
Native `role=user` alone cannot establish who typed it or where.

## Read a recorded resource

Use `amux agent native history resource --input FILE|-`. Copy `nativeSource`, `source`,
`recordId`, `turnId` when present, `partIndex` and `expectedReference` from the exact page.

- Omit `representation` for exact JSON fragments and offsets. Read complete text
  resources before copying their full text.
- Use `representation: image` for raster bytes or `representation: file` for self-contained
  file bytes. Retain the outer signed reference and omit `offsetBytes`. Binary
  `maxBytes` can only reduce the fixed budget.
- For an image in public assistant Markdown, select its node from
  `markdownImageReferences` on the complete text and supply
  `markdownImage:{index,textSha256}` with `representation: image`. Keep the signed
  text reference for rechecking or compare the original node URL for plain text.
  A changed revision, example code, reasoning or tool output cannot authorize a read.

A reference grants no arbitrary path or URL access. Recorded MIME and labels do
not verify file format. Check external sharing permission separately. Sharing user
text grants no file access.

## Continue the same conversation

- **Managed** — Inspect its AgentMux Session, Executor and Run. Attach a healthy Run,
  recover the active Session or use `agent reopen` on its exact retired identity.
  Never create a duplicate.
- **Unmanaged** — Save just its exact `source` (`{nativeHandle,workspacePath,revision}`)
  to FILE. Use `agent open --executor EXECUTOR --native-source FILE` at a discovered
  destination. Select `--execution-workspace WORKSPACE` when display and execution differ.
  Match the original Host, directory and Provider. Placement never changes execution cwd.
  Omit `--prompt` when continuing without a task so no user request is invented.
  Keep the same --operation-id after an unknown reply and read
  `space inspect --operation-id ID`. Never relaunch or replay uncertain input.
  A refused source leaves existing work intact.

## Answer a native asynchronous question

Read `amux agent history --host HOST --session SID --source native`. Keep the opaque
question ID from that exact Session and source. A missing answer leaves waiting
unconfirmed. Only a transport-approved person or device can submit
`agent question reply --input FILE|-`. A submitted receipt proves queue admission.
Verify the answer by question ID in native history. After a lost reply, inspect with
the original operation ID and records before acting again. A changed source, Run
or operation rejects only that input and preserves ordinary manual input.
Synchronous permissions use `agent interaction respond`.
