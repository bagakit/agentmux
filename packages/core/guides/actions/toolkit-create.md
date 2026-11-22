# toolkit create

<!-- amux:content -->
Pass a JSON definition with `name`, `icon`, `workspacePath`, `enabled`,
`statusBar` (`icon` or `label`), `script` and `args`. This example saves a
manual script.

```json
{
  "name": "Summary",
  "icon": "terminal",
  "workspacePath": "~",
  "enabled": true,
  "autoStart": false,
  "statusBar": "icon",
  "script": "console.log('Ready')",
  "args": []
}
```

`autoStart` defaults to true. An enabled tool can run as soon as it is created.
Set it to false for manual execution. `mode` defaults to `script`, a finite
JavaScript ESM program. Choose `tui` for a terminal command. See the `run` help
for load cycles and shell arguments. Inline scripts can declare `actions` and a
`display` program with `{script,args}`. The display program runs with the
local user’s permissions and can have side effects. Script actions contain `id`, `label`, `script` and `args`,
share the tool's working directory and have a combined limit of 16 actions.

`workspacePath` accepts an absolute directory or the execution Host's home
shorthand (`~`, `$HOME`, `${HOME}`, optionally followed by a path suffix).
Quote shorthand in shell arguments. The Host saves its expanded absolute path.
Spaces and path suffixes are literal, including parent components through
symbolic links. Update and delete compare supplied expected directories with the
same expansion. For a file-backed extension, see `amux --help toolkit install`.

## Script results

A finite script can send one `agentmux.toolkit.result.v1` JSON document ending
with LF and EOF through `@agentmux/core/toolkit-result-channel`. The parser in
`@agentmux/core/toolkit-result-document` accepts `summary`, `items: [{label,value}]`,
`links: [{label,url}]` and `notice`. The authenticated execution supplies the
tool, source version and execution identity. Scripts use the local user's files,
environment and network.

A document also accepts these fields.

- `statusMetric: {label,value,unit?}` is a single reading. Use a finite number
  or null for unavailable, a label of at most 24 code units and a unit of at most
  12 code units. Set `showStatusMetric` with `toolkit update` to display it. The status bar
  reads the original confirmed result.
- `agentCards: {fields,items,omittedItems}` describes up to 128 Agent cards with
  up to 16 metrics per card. Each item has `reference` and
  `metrics: [{label,value}]`. Reference an exact
  `{kind:"session",hostId,sessionId}` or `{kind:"run",hostId,runId}`. Select
  fields from `avatar,name,status,provider,workspace,host,sessionId,runId`.
  Use each field at most once. The client resolves identities and retains data
  for unresolved references.
- `capsules: [{label,capsuleId}]` accepts up to 16 distinct IDs returned by
  `capsule create`. Open uses the Capsule owner. Copy returns the Capsule object
  link; neither action executes the tool again.

A document can contain up to 128 items and 16 links. Links use HTTP or HTTPS
without embedded credentials. Documents are bounded to 32,768 UTF-8 bytes.
Text values are bounded to 4,096 code units. Result data grants no actions or authority. The result format
is shared by Toolkit inspect, watch and Desktop.
