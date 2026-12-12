# AgentMux system guides

These instructions ship with Core. A person can read the source here or ask the installed `amux` for the same guidance. They apply independently of any project's Agent instructions.

| Task | What to read |
| --- | --- |
| Find the right module | `amux --skill` or the [module directory](index.md) |
| Use a module | `amux MODULE --skill` or [modules/](modules/). Start with [Sessions](modules/agent.md), [messages](modules/message.md), [spaces](modules/space.md), [Browser](modules/browser.md), [Goals](modules/goal.md) or [Capsules](modules/capsule.md). |
| Check a command's arguments | Use `amux --help MODULE ACTION` in the target installation. A trailing `--help` can be a literal ID. |
| Find an existing project decision or update it | [Knowledge](modules/knowledge.md) maps the task to one of [consolidate](actions/knowledge-consolidate.md), [extract](actions/knowledge-extract.md), [learn](actions/knowledge-learn.md) or [dream](actions/knowledge-dream.md). Edit the [shared steps](../protocols/knowledge-consolidation.amux.prompt.md) once. |
| Work as a Mote | [Mote](modules/mote.md) routes to `amux mote playbook` for [Group](actions/mote-group.md), [private messages](actions/mote-direct.md), [team](actions/mote-team.md), [Main](actions/mote-main.md), [watching a conversation](actions/mote-watch.md), [following a matter](actions/mote-matter.md) or [presence](actions/mote-presence.md). |
| Follow a longer procedure | [Browser programs](actions/browser-run.md), [opening an Agent](actions/agent-open.md), [remote execution](actions/remote-execution.md) or the [PMO manual](actions/mote-pmo.md) in [actions/](actions/). |
| Trace reused instructions | [shared/](shared/) holds the [communication contract](shared/messaging/contract.md), its [entry](shared/messaging/entry.md) and [reminder](shared/messaging/reminder.md), and [Goal responsibilities](shared/goal/contract.md). |

## Maintaining system guides

Start with the [scenario index](../protocols/README.md). Name the wrong decision
the change prevents. Keep only the immediate decision and next read in a prompt.
Put role choices in the module and steps in the relevant playbook. Prefer replacing
a rule to restating it. An `amux:include` costs every reader the full expanded text.

Edit the owning Markdown once. Keep product requirements in their owning design
document and executable facts in their original code registry. This directory explains
how to use those capabilities; it does not create commands, grant permissions or prove
that a model adopted an instruction. Choose the applicable change below, then use the
[validation table](#validation-and-delivery).

### Change existing text

1. Find the source in `index.md`, `modules/`, `actions/` or `shared/`. Edit that source,
   never the generated TypeScript or a second copy of its text in a consumer.
2. Identify affected readers before editing. Follow incoming `amux:include` and `amux:ref` links and
   named document imports; for shared instructions also inspect the launch, resume,
   Goal or other composition function that supplies them. Search for both the guide ID
   and its generated export, then follow the existing adapter to its callers.
3. Generate and check. Read the Markdown and generated diff together: a shared edit
   can change several documents. Headings or ordinary prose before the content marker
   change direct reading only; module frontmatter still feeds directory and module
   metadata. Review the affected instructions for preserved authority, recovery,
   unknown outcomes and recipient responsibilities, as applicable.
4. When changing emitted guidance, read the affected output through the corresponding
   built CLI or original runtime composition function. Compare the same task before
   and after, including optional context, then check a case where the rule must stay
   silent. Measure the full required path and explain growth or any change to what
   counts. For example, the message discovery test (`agent-messaging-guidance.test.ts`)
   follows the direct startup route, while checking directory links separately.
   A navigation-only README edit
   needs source, link and semantic review, without rebuilding unchanged consumers.

`README.md` files are navigation and maintenance documentation, excluded from generated
guide bodies. Other `.md` files in this tree are discovered automatically. Use UTF-8
and LF newlines, exactly one content marker on its own line, and a nonempty body after
it. The title before the marker is for direct reading. Apart from explicit includes, references and
generated facts, the generator preserves body bytes, removing one final LF;
the CLI adds module metadata and discovery separately.

### Add a module

A module guide documents a real root in `AGENTMUX_CLI_COMMANDS`, not a new command
created by placing a file here. For an implemented root, add `modules/ROOT.md` with
exactly these three nonempty string metadata fields:

```markdown
---
summary: "What this module provides"
roles: "Who needs this guidance"
when: "When to load it"
---

# ROOT

<!-- amux:content -->
Explain the object, owner, useful journey, receipts and recovery boundaries.
Point to the actual command help for precise arguments.
```

Replace `ROOT` with the registered root. Generation includes its metadata in the
directory; `check:guides` requires the module set to match the executable registry.
Read both the base `--skill` directory and `ROOT --skill`. A new public capability
still needs its actual parser, service and consumer implementation; this template is
only its manual.

### Add an action or another consumer

An action guide has the same title and content marker, without module frontmatter.
Place it in `actions/` and regenerate. **Discovery does not wire an action to help.**
Import its named document and use `guideText` in the existing guide adapter or owning
consumer. For example, `actions/example.md` generates the following names; substitute
the real source and consumer rather than adding this placeholder:

```typescript
import { guideActionsExample } from './generated/agentmux-guides.js'
import { guideText } from './guide-text.js'

export const EXAMPLE_GUIDE = /* @__PURE__ */ guideText(guideActionsExample)
```

Keep a top-level, pure string composition marked pure so unrelated consumers can be
removed by bundlers. Facts, if required, come from the original owner as described
[below](#compose-shared-text-and-code-owned-facts).

For command help, connect the adapter to the intended group or leaf in
`agentMuxCommandHelp`. For a local playbook, register its method and action file
once in `src/agentmux-cli-guide-commands.ts`. The CLI and the compiler use this
binding. All playbooks, including PMO, use `agentMuxPlaybook`. The module directory
reads metadata only. Rendering a selected guide supplies facts requested by that guide.

Link the action from its entry point. Verify the content through the exact command
a reader will use. An unreferenced action file can pass `check:guides`.
The package proof runs every registered playbook through the installed CLI and
compares its operation and complete read-only response to the source result.

### Reference a local guide

Use a relative Markdown link titled `amux:ref` when a task needs to point to a
procedure. For example, the [Promotion prompt](../protocols/mote-promotion.amux.prompt.md)
contains this source relative to `protocols/`.

```markdown
Read [knowledge-consolidate](../guides/actions/knowledge-consolidate.md "amux:ref") once.
```

Use double quotes around reserved titles (`amux:ref`, `amux:include` and
`amux:generated`). Both compilers reject unresolved titles, including single
quotes and parentheses. Keep literal `amux://` addresses unchanged.

The Agent receives `Read amux knowledge playbook consolidate once.` The body is
returned only on request. The label does not select the command. A link may target
the [directory](index.md), a [module](modules/) or a playbook registered in
`src/agentmux-cli-guide-commands.ts`. For other actions use their actual help entry.
A missing or unpublished target fails generation. Do not embed a second command path
in the label or add a new command by writing Markdown.

Use `amux:ref args` to omit the executable when the caller supplies it. Append
` code` to either title to wrap the emitted command in Markdown backticks.
An included fragment resolves its links relative to its own file. Two guides may
point to each other without including each other's contents.

### Compose shared text and code-owned facts

Extract `shared/` text only when more than one real consumer needs the same rule.
Include it with an ordinary relative Markdown link whose title is `amux:include`:

```markdown
[A2A communication contract](../shared/messaging/contract.md "amux:include")
```

The example is relative to a module. People follow the link; generation expands it.
Before renaming or deleting a guide, update incoming includes, named imports and
navigation. Before changing a shared rule, review every affected composition, including
short entry or reminder variants that may link to the full contract instead of including
it. Existing frozen inputs retain their original text; an edit only affects future
composition through the updated version.

Keep command availability, parameters, capability names and protocol catalogs in their
original registries. A link titled `amux:generated NAME` names a finite code-owned fact;
use an existing guide and its consumer as the example. A new named fact requires the
generator's explicit supported slot, the typed consumer supplying the value from its
original owner, and a real consumer check. `command:...` facts resolve through the
existing command registry adapter. Do not silence missing facts with casts, copied
catalogs, empty defaults or a second registry. There is no script evaluation or general
template language.

Code-owner links target `dist/`, the same versioned implementation shipped in the
package. Build Core before following them in a checkout; edit the corresponding
`src/` implementation. Keep packaged Markdown links within the shipped Core package;
repository-only contributor references may be written as code paths here.

### Keep help paths discoverable

The command registry supplies paths, usage and command summaries. Add a one-line purpose
in `src/agentmux-cli-group-summaries.ts` for each intermediate group without its own
command. Module summaries come from the module guides. When a command has an extended
manual, keep essential conditions and arguments in brief help. Direct links to the manual
use `amux --help --full <path ...>`, which reads the same local guide offline.
Brief directories show the immediate actions and their purposes. Full directories include
the registered usage for those actions. Brief action pages show the command syntax, its
specific constraints and any remaining options. Shared rules live in root and full help.

Node clients can import `@agentmux/core/cli-help` on demand. Use `agentMuxCliHelpCatalog()`
for a serializable directory of dotted paths. A command may have children. Each entry's
optional `options` lists registered flags beyond those in its `usage` for search. Use
`agentMuxCliHelpDetails(path)` for the selected entry's additional guidance and
`agentMuxCommandHelp(path, 'full')` for its complete page. Send only the returned data
to a browser client. These offline reads grant no permission to execute commands.

### Preserve static consumer scope

`src/generated/agentmux-guides.ts` contains named documents and their required fact
types. `src/generated/agentmux-guides-index.ts` aggregates the directory for CLI and
Node readers. Both are generated data. A consumer imports only its named documents;
Browser readers must not import the aggregate index or retain unrelated guide bodies.
The index stores document objects. Read the selected body at dispatch. A top-level
render in a transitive import can break unrelated commands even when the handler
uses the correct lookup. The repository test `test/agentmux-guide-isolation.test.ts`
counts body reads from process startup and injects a broken fact into another guide.

Runtime reading stays synchronous, offline and free of filesystem, project and network
lookups. Do not add a resource loader or another runtime authority for a text edit.

## Validation and delivery

Run commands from the repository root. Use the narrowest row covering the actual change;
implementation changes still follow the repository's normal contribution and testing
rules.

| Change | Required guide-specific verification |
| --- | --- |
| Navigation, titles before the marker, or maintenance instructions | Check the diff, local links and anchors. In shipped pages, link only to files included in the package. Confirm emitted bodies did not change. |
| Emitted text, metadata, includes or existing facts | Run `pnpm --filter @agentmux/core generate:guides` and `pnpm --filter @agentmux/core check:guides`; review affected rendered output and semantics. |
| A new or changed consumer, slot, generator or static import boundary | Run the preceding checks and focused consumer verification; `node packages/core/scripts/verify-system-guides.mjs --source-proof` exercises source consumers, negative controls and Browser isolation without requiring `dist` or a historical baseline. |
| Build or package delivery of the changed guidance | Build the current dependency closure with `pnpm --filter @agentmux/core... build`, then run `node packages/core/scripts/verify-system-guides.mjs --package-proof` for source/build/package agreement, installed CLI reads, offline behavior and Browser isolation. |

`check:guides` checks freshness, metadata, include resolution, required fact types and
all registered modules and playbooks, help, runtime and Goal consumers. Its source check privately
transpiles current code and removes its temporary output; it does not trust an old
`dist`. It rejects empty or unresolved output, but cannot judge prose, ensure every new
action is connected, or prove that an installed CLI or live Agent uses this source.

To inspect actual CLI output after a current build, use the built entry explicitly:

```sh
node packages/core/dist/agentmux.js --skill
node packages/core/dist/agentmux.js message --skill
node packages/core/dist/agentmux.js browser run --help
node packages/core/dist/agentmux.js --help --full browser run
```

Choose the affected module, group, leaf or manual read; these are examples, not a demand
to read every guide. For injected text, inspect its original composition function as
well. A globally installed `amux` or `$AGENTMUX_CLI` can be another version; identify
that version separately when verifying an installation.

`verify-system-guides.mjs --parity` is for byte-preserving migration review against a
local pre-migration baseline. `--prepare` also compares that baseline when present;
running without a mode reuses a matching local receipt. These modes are not the normal
test for an intentional prose change. Use the source/package modes above; do not rewrite
or delete historical evidence to make changed wording pass an old equality check.

| Failure | Repair at the owner |
| --- | --- |
| Generated guides are stale | Edit Markdown, regenerate and inspect both generated files; never patch generated strings. |
| Invalid metadata, marker, include, or include cycle | Fix the source shape or actual link graph; one nonempty module body and exactly the declared fields are required. |
| Module set differs from executable registry | Reconcile the real registered root and its manual; do not register a dummy command to satisfy discovery. |
| Missing fact type/value or unknown command fact | Supply the original code-owned fact and update the real consumer check; do not use an empty fallback. |
| New manual does not appear at the intended read | Fix the consumer/help route and its focused assertion; file discovery alone is insufficient. |
| Browser retains unrelated guides or Node dependencies | Restore named static imports and inspect the real entry's bundle; do not import the CLI index. |

Commit the Markdown and both generated files together when their output changes, plus
the consumer and focused checks when wiring changes. Review the exact file list and
affected links; do not commit local proof receipts or process files. A source edit,
build, installed CLI and live model adoption are separate facts. Report only the
versions and consumption paths actually checked; updating a manual never rewrites
previously frozen inputs.
