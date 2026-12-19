---
summary: "Find Agent references and read current Focus groups and members"
roles: "Agents handling a Focus group task or inspecting its current projection"
when: "Read original Project or Collection membership without navigation or Run control"
---

# focus

<!-- amux:content -->
For a Focus task, pass its complete `<amux:ref kind="focus-selection" …>…</amux:ref>`
block to `amux focus read --ref -` on stdin, or use `--ref FILE`. The CLI reads
the original selection across batches and pages. A right-click selection can span
multiple groups and uses the original Host and Focus member pairs. An empty selection stays empty.

Start with `items`, `coverage.complete` and `issues`. A partial read keeps the
observations it obtained, including on stdout if a later request fails. Use `coverage.sourceStatuses` to identify missing
evidence. For a member whose excerpt leaves a decision open, read its original
conversation with `amux agent context --host HOST --session SID`, using
`item.agent.hostId` and `item.agent.agentSessionId` when present.

`items[].pinned` reports the reading Desktop's saved Focus Pin for that exact Agent.
An omitted field is unknown. Use the exact original selection for decisions and re-read
the same member before any separately confirmed closeout. A Pin is a user preference.

To inspect a whole group independently, copy its `scope` from `amux focus ls`
and pass that scope to `amux focus read --group -`. For one JSON page at a time,
use `--input`. Its schema and cursor rules are in `amux focus read --help`.

Use `amux focus agents` to browse the same loaded directory as Agent mentions
and existing-recipient selection. For broader Session discovery, including
retired and unavailable records, use `amux agent ls`. These reads grant no
delivery rights. A saved group selection identifies sources for context and
does not choose who receives the task.

With `amux focus agents`, add
`--query TEXT` to find a name, Session ID, Host or project. An exact name or ID
takes priority, followed by prefixes and other matches. Within each tier,
pinned Agents appear first, then Agents with the most recent known task activity.
`lastActivityAt` reports task activity. Add `--include-completion` to request
`lastCompletedAt` separately. Keep the same option when continuing a page.
An unknown time is `null`. An earlier confirmed completion remains visible
while the Agent is working again.
Each row includes its Host and Session, display priority, a bounded conversation
recap when observed, and its shareable reference when qualified. An ambiguous
Session ID keeps its separate Host rows. Previously observed Focus Sources can
supply Agents that have no ordinary Desktop Session row. For these Agents,
`hostId` identifies the Source presentation, and `runtimeId` identifies the
confirmed execution Runtime. Use `reference` for insertion or navigation. It
is null when the Desktop lacks a qualified address. Follow `nextCursor` with the original
query. If the source or order changes, restart at the first page.

[Find Agents](../../dist/agentmux-cli-commands.js "amux:generated command:focus.agents")

[List groups](../../dist/agentmux-cli-commands.js "amux:generated command:focus.ls")

[Read exact members](../../dist/agentmux-cli-commands.js "amux:generated command:focus.read")
