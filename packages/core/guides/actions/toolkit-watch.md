# toolkit watch

<!-- amux:content -->
For a saved tool, ordinary `watch` follows the existing result. Use
`--evaluate` to request its declared display program. The first evaluation
reader requests an evaluation or joins an active one. Further readers share
that cycle until the last evaluation reader leaves. Tools without a display
remain passive. Closing a reader preserves the execution and result. Display has its own
admission and result, including `display.lastSucceeded` when available. The
display can run while a main action is unconfirmed. Official script evaluation
requires the same trusted local-user authorization as `run`.

Performance `watch` can start sampling when Performance is enabled, no active
observation serves the reader, and any prior admission has been reconciled.
Readers share an execution. Releasing your reader preserves other
readers and any manual observation from `run`.

## Performance failure evidence

These flags apply to Performance. Ordinary reads leave capture unchanged.

- `--capture-failure` enables bounded failure material on a new observation.
  Joining leaves capture unchanged. Check `diagnostics.captureEnabled`.
- `--failure-evidence` on `watch` or `inspect` explicitly includes retained
  material. Requesting evidence does not enable capture. The original error
  text can also count as retained evidence. `failureEvidence` reports `none`,
  `retained` (withheld) or `included`.
- `diagnostics.lastFailure` identifies the failed execution and its confirmed
  Run, if any. The current snapshot can have a different execution or no Run
  after cleanup. The failure stage identifies the source, such as a Toolkit
  frame or the metrics CLI response. Default output retains stage and error
  code while withholding diagnostic error text, fragments and stacks. The
  snapshot reason still reports the execution status.
- Fragments use base64 with source byte ranges and omitted counts. Each end is
  limited to 4 KiB and stacks to 8 KiB. One worker writes the latest bounded
  capture with one active write and one replaceable pending write (up to 96 KiB
  each). `droppedWrites` counts superseded writes in this owner lifetime.
  `pending`, `confirmed` and `unconfirmed` track the writer receipt.
  `observed-on-disk` confirms a read. Diagnostic persistence and cleanup
  issues keep their own operation, code and known write phase.

Use [system](../modules/system.md "amux:ref code") for CPU profiles, allocation profiles, traces, scenes
and heap captures.
