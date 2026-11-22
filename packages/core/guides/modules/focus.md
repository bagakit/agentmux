---
summary: "Read current Focus groups and exact selected members"
roles: "Agents handling a Focus group task or inspecting its current projection"
when: "Read original Project or Collection membership without navigation or Run control"
---

# focus

<!-- amux:content -->
For a Focus task, pass its complete `<amux:ref kind="focus-selection" …>…</amux:ref>`
block to `amux focus read --ref -` on stdin, or use `--ref FILE`. The CLI reads
the original selection across batches and pages. An empty selection stays empty.

Start with `items`, `coverage.complete` and `issues`. A partial read keeps the
observations it obtained, including on stdout if a later request fails. Use `coverage.sourceStatuses` to identify missing
evidence. For a member whose excerpt leaves a decision open, read its original
conversation with `amux agent context --host HOST --session SID`, using
`item.agent.hostId` and `item.agent.agentSessionId` when present.

To inspect a whole group independently, copy its `scope` from `amux focus ls`
and pass that scope to `amux focus read --group -`. For one JSON page at a time,
use `--input`. Its schema and cursor rules are in `amux focus read --help`.

[List groups](../../src/agentmux-cli-commands.ts "amux:generated command:focus.ls")

[Read exact members](../../src/agentmux-cli-commands.ts "amux:generated command:focus.read")
