# activity

<!-- amux:content -->
`goal activity` returns a bounded tail in original Goal and append order, with matching
counts and truncation coverage. For full history of one Goal, use `goal activity history --goal ID`
and keep the complete `nextCursor`. New appends stay outside that cut. A missing anchor
expires it, so restart the read only when intended.

Use `goal activity append` with an original operation ID and the authenticated author.
After an uncertain save, use `goal activity inspect` with that operation.

For an openable file citation in Grounding or a delegation report, use
`file read --zone ZONE --path result.log --host HOST --workspace WORKSPACE --workspace-path ROOT`.
Copy the complete resource and revision into
`{kind:"file",resource:RESOURCE,revision:REVISION,location:{line:LINE,column:COLUMN}}`.
Location is optional and `revision:null` leaves the revision unspecified.
Keep the cited revision after a read gap. For a Grounding update, preserve the
existing checks and alignment revision and use `goal update --expected-updated-at`.
