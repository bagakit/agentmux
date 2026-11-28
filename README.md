<div align="center">

<img src="docs/assets/readme/hero.webp" alt="AgentMux: the terminal-first workbench for a team of coding agents" width="100%">

**Run coding agents side by side. Pick up where you left off.**

AgentMux runs Codex, Claude Code, Gemini and other CLIs on your machine.<br>
Open Focus to see who needs you. Close the workbench and your agents keep running.

![Providers](https://img.shields.io/badge/agents-multi--provider-8de3ae?style=flat-square&labelColor=30363d)
![amux](https://img.shields.io/badge/amux-CLI-8de3ae?style=flat-square&labelColor=30363d)
![JSON-RPC](https://img.shields.io/badge/JSON--RPC-typed-8de3ae?style=flat-square&labelColor=30363d)
![SDK](https://img.shields.io/badge/SDK-TypeScript-8de3ae?style=flat-square&labelColor=30363d)
![Platform](https://img.shields.io/badge/desktop-macOS_Apple_Silicon-6e7781?style=flat-square&labelColor=30363d)
![Node](https://img.shields.io/badge/node-%E2%89%A524-6e7781?style=flat-square&labelColor=30363d)

**English** · [简体中文](README.zh-CN.md)

[Quick start](#quick-start) · [Core SDK](#use-the-core) · [CLI](#use-amux) · [Workbench](#the-desktop-workbench) · [Architecture](#architecture) · [Contributing](#contributing) · [Docs](docs/README.md)

</div>

## What AgentMux is

One agent is editing code, another is running tests, and a third is waiting for permission. **Which one needs you now?** AgentMux brings requests and results together across projects. Select one to return to that agent’s conversation, terminal and project.

Use **Desktop** as your workbench or embed **[Core](packages/core/README.md)** in a Node app. Both use the same session, permission and recovery mechanisms. Agents can use `amux` to check progress, delegate tasks and operate the workbench. The CLIs you install still handle model calls.

<img src="docs/assets/readme/focus-list.webp" alt="Focus: execution contexts grouped into Attention, Working, Results and Idle, with project lanes" width="100%">

<p align="center"><sub>Focus groups agents by state across projects. Select an agent to return to its workspace. Screenshots use real components with demo data and a mix of English and Chinese labels.</sub></p>

## Quick start

> [!NOTE]
> AgentMux is in active development. Building Desktop from source requires an Apple Silicon Mac. On Linux x64, [start with Core](#use-the-core).

### Run the desktop app from source

Use [Node.js 24 or later](packages/core/package.json), [the pnpm version pinned here](package.json) and [Xcode or Command Line Tools](packages/native-desktop/README.md) with clang and Swift 6. Install and sign in to at least one agent CLI on the Mac. From the repository root, run

```sh
pnpm install --frozen-lockfile
pnpm dev
```

The development app uses a separate data directory. Open a project, choose a configured CLI in a new tab and ask it to “Read this project and tell me how to run its tests. Leave the files unchanged.” In **Focus**, select that agent to see its output. If your CLI is missing, check the host under **Settings → Agent CLIs → Providers**, then verify the installation and sign-in on that host.

For a signed install, an update or a rollback, see [macOS packaging](docs/guides/macos-packaging.md).

## Use the Core

`@agentmux/core` works without Electron or React. On macOS arm64 or Linux x64, use [Node.js 24+](packages/core/package.json) and the [pinned pnpm version](package.json). Install the workspace dependencies with `pnpm install --frozen-lockfile`. Build Core and its dependencies, then read the command directory from that build.

```sh
pnpm --filter @agentmux/core... build
node packages/core/bin/amux --skill
```

| What you need | Start here |
| --- | --- |
| Start an agent, send a prompt and handle permissions | [Use `connectLocalAgentMux()` and keep the first delivery receipt](packages/core/README.md#创建与首个-prompt) |
| Read and write a PTY or reattach a terminal | [Connect with `connectLocalAgentMuxRuntime()`](packages/core/README.md#terminal-调用) |
| Connect from another device or language | [Public JSON-RPC service](packages/core/README.md#公共-json-rpc-服务) · [Remote runtime](packages/core/README.md#远程-runtime) |

## Use `amux`

In a terminal opened by AgentMux, list the configured executors, spaces and sessions. A managed agent can also run `"$AGENTMUX_CLI" whoami` to discover its own identity and capabilities.

```sh
amux settings executors ls
amux space ls
amux agent ls
```

**Open an agent in a new tab.** Choose an executor and a destination Zone from the results. Give this operation a fresh ID and replace the placeholders before running the command.

```sh
amux agent open --executor '<executor-id>' --zone '<zone-id>' --new-tab \
  --prompt 'Read this project and explain how to run its tests. Do not edit files.' --operation-id '<operation-id>'
```

- **Created the agent?** Use `result.agent.agentSessionId` with `amux agent inspect --session '<session-id>'`. The confirmed location is in `result.to`. The task may still be running after the first prompt arrives.
- **Error or missing reply?** The agent might already exist. Check any returned `agent`, `to`, `issues` and `save` fields, then look up the original request with `amux space inspect --operation-id '<operation-id>'`. If the outcome is unknown, keep the request and avoid creating a second agent or resending the prompt.

Run `amux --skill` for the module directory, `amux agent --skill` for workflows and `amux agent open --help` for the exact options in your build. See [opening and resuming agents](packages/core/guides/actions/agent-open.md).

## The desktop workbench

Fixing an intermittent failure might take an afternoon. Tracking the pattern might take months. AgentMux organizes work around [five layers of attention](docs/design/multi-layer-attention.md). Here’s how they fit together during an investigation.

### Work

Halfway through a test run, the agent requests permission. **Focus** surfaces the request even when its project is collapsed. In **Space**, keep the terminal that reproduced the failure, the file under review and the agent working on the fix in one tab.

<table>
<tr>
<td width="33%" valign="top">
<img src="docs/assets/readme/art-space-workchamber.webp" alt="Space" width="100%"><br>
<b>Space</b><br>
<sub>A Zone groups related tabs. Split a tab into Regions for agents, files, terminals and browsers.<br><a href="docs/design/behavior/spaces-and-layout.md#空间模型">Spatial model</a></sub>
</td>
<td width="33%" valign="top">
<img src="docs/assets/readme/art-focus-workframe.webp" alt="Focus" width="100%"><br>
<b>Focus</b><br>
<sub>Review requests, work in progress, results and idle or recovering agents. Switch to Map to follow a conversation.<br><a href="docs/design/behavior/focus-context.md">Focus views</a></sub>
</td>
<td width="33%" valign="top">
<img src="docs/assets/readme/art-goals-companions.webp" alt="Goals" width="100%"><br>
<b>Goals</b><br>
<sub>Agree on success criteria, then check the evidence for each one. Agents propose. An authorized person or device confirms goals and accepts results.<br><a href="docs/design/behavior/goals.md">Goals and acceptance</a></sub>
</td>
</tr>
</table>

“Fix this failure” becomes a **Goal** when you specify what counts as success, such as a regression test that fails on the old code and passes on the fix. Once you confirm the goal, you can authorize a [Supervisor](docs/design/behavior/goal-execution-and-supervision.md) to track progress. You decide whether to accept the result.

<img src="docs/assets/readme/goals.webp" alt="Goals list: goals, related sessions and execution bindings" width="100%">

### Know

Once the test passes, save the trigger and the steps that reproduced it for the next investigation.

<table>
<tr>
<td width="33%" valign="top">
<img src="docs/assets/readme/art-survey-prism.webp" alt="Survey" width="100%"><br>
<b>Survey</b><br>
<sub>Research in the browser. Choose which sources to keep in Recall or a Topic.</sub>
</td>
<td width="33%" valign="top">
<img src="docs/assets/readme/art-recall-fold.webp" alt="Recall" width="100%"><br>
<b>Recall</b><br>
<sub>Save a useful reply as a note card with a link back to the original message.</sub>
</td>
<td width="33%" valign="top">
<img src="docs/assets/readme/art-topic-atlas.webp" alt="Topic" width="100%"><br>
<b>Topic</b><br>
<sub>Keep sources, discussions, outputs and collaborators together for future work.</sub>
</td>
</tr>
</table>

You and an agent can [edit a note together](docs/design/behavior/knowledge-workflows.md#note-中-agent-与人的协同编辑). Independent changes merge automatically. On conflict, the file stays untouched and the receipt includes the base, current and proposed text. [Version history](docs/specs/note-markdown.md) lets you restore a page or undo a round of edits.

### Mote

<table>
<tr>
<td width="40%" valign="top">
<img src="docs/assets/readme/art-promotion-identity.webp" alt="An important direction becomes a long-term partner" width="100%">
</td>
<td valign="top">

**Who will follow up if the failure comes back?** A Mote is a team of agents with a standing responsibility. Start with the built-in PMO or promote an existing Topic, keeping its discussions, outputs, knowledge, agents and workspace. If promotion stops midway, explicitly continue with the same operation ID.

Edit `SOUL.md`, `BEHAVIOR.md` and `MEMORY.md` to shape its persona, preferences and memory index. The Mote keeps its role and main conversation across agent sessions. On each heartbeat the main agent checks goals, member progress and open commitments. It delegates work, schedules follow-ups and brings decisions back to you. With no new developments it stays quiet.

</td>
</tr>
</table>

The main agent and members can page through messages received by the Mote’s bot and share a read position. Groups may deliver only mentions. Agents handling external replies cannot read this inbox. A message can suggest work. Merging or publishing still requires your confirmation. Reading new messages on every heartbeat, connecting leads across chats and proactive notifications are still in development.

[Create a Mote from existing work](docs/design/behavior/companions-from-work.md) · [Scope of proactive outreach](docs/design/behavior/motes-and-coordination.md#主动感知与外部沟通)

<img src="docs/assets/readme/focus-map.webp" alt="Focus Map: agents as nodes inside nested areas, connected by their messages" width="100%">

<p align="center"><sub>Focus Map shows where agents work, who created them and which agents exchanged messages. Select a node to return to that agent’s workspace.</sub></p>

### Tools

| Task | Where to start |
| --- | --- |
| Coordinate agents | [Discover peers, send messages and trace delegation](docs/design/behavior/a2a-collaboration.md) · [Review requests and queued input](docs/design/behavior/conversation-input.md) |
| Work on a project | [Edit files, compare changes and manage worktrees](docs/design/behavior/files-and-git.md) · [Capture and annotate screenshots](docs/design/behavior/capture-and-recording.md) |
| Operate a browser or Mac | [Browser automation](docs/design/behavior/browser-workface.md) requires opt-in. [Native actions](packages/core/guides/modules/native.md) require authorization. |
| Reuse work | [Persistent Capsule pages](docs/design/behavior/local-page-hosting.md) · [Toolkit actions](docs/design/behavior/settings-and-observation.md#toolkit-与官方-performance-工具) · [Schedules](packages/core/guides/modules/schedule.md) |
| Continue away from your desk | [Mobile](apps/mobile/README.md) · [Chat connectors and platform limits](packages/connectors/README.md) · [Application access sync](docs/design/behavior/remote-application-access.md) |

## What the Core handles

### Agents keep running when the app closes

When you reopen the workbench, tabs, splits, focus and drafts come back first. What happens next depends on the original process and session.

| What Core can confirm | What happens next |
| --- | --- |
| The original Run is healthy | Reattach to the same process and PTY. Continue reading output from the byte cursor. |
| The Run ended or was lost | A new Run can continue the same Session if the provider supports native resume, the original identity is verified and policy allows it. Recent activity affects when Core tries automatically. |
| The connection timed out or the state is unknown | Keep the workspace and available controls. A timeout alone cannot establish that a process ended or justify starting a blank session. |

[Cold-start policy](docs/design/behavior/session-recovery.md#冷启动按需恢复p0-末位) · [Terminal replay and gaps](docs/architecture/terminal-runtime.md) · [Recovery internals](docs/architecture/agent-session-recovery.md)

### One API for agent CLIs

A provider adapts a CLI’s native protocol to Core. To check support for permission responses, native history, resume or fork, read the declarations on the host that will run the agent.

```sh
amux agent provider ls --host '<host-id>'
```

Check `executable`, `capabilities` and `resumeStrategy` in `result.catalog`. For example, `permission: "observe"` allows observation of requests, while `"respond"` declares support for answering them. The catalog does not check installation or sign-in. You can also [print the bundled capability table locally](packages/core/README.md#内置-provider-与能力入口). To add an adapter, see the [provider registry](packages/core/src/providers/index.ts), [plugin API](packages/core/src/agent-plugin.ts) and [ACP guide](docs/guides/provider-acp.md).

### Agents and tools on other machines

[Connecting to a remote Core](packages/core/README.md#连接远端) lets you manage agents there. The service must already be deployed. [Split execution](packages/core/guides/actions/remote-execution.md) runs the agent process and project tools on different machines. Check the [supported CLIs and versions](packages/core/README.md#agent-与工具分端执行) first.

## Architecture

Drag an agent to another tab and it keeps working in the same directory. **Location, resources and execution have separate identities.** Space, Zone, Tab and Region describe where work appears. Project and Workspace identify resources. AgentSession and Run identify the conversation and a particular execution.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/architecture-dark.svg">
  <img src="docs/assets/readme/architecture-light.svg" alt="AgentMux's target architecture: clients converge on a public Core service; Core drives ctxmux through a single adapter; ctxmux owns the agent CLI processes and PTYs" width="100%">
</picture>

<p align="center"><sub>The diagram shows the target public service architecture. Desktop also uses trusted IPC to reach the same business logic today.</sub></p>

- **ctxmux** owns processes, PTYs, ordered bytes and replay. Core bundles `ctxmux`, `ctxmuxd` and the SDK. See the [darwin-arm64](packages/core/vendor/ctxmux/darwin-arm64/manifest.json) and [linux-x64](packages/core/vendor/ctxmux/linux-x64/manifest.json) manifests for exact artifacts.
- **Core** owns providers, sessions, input, permissions, recovery and persistent spatial bindings. It ships `amux` and the headless `agentmux-runtime` service.
- **Clients** own presentation and focus. Desktop also provides file, Git and browser operations.

[System boundaries](docs/architecture/system-ownership.md) · [Spatial model and identity](docs/design/behavior/spaces-and-layout.md#统一概念与空间寻址)

## Design rules

In [one incident](docs/casestudy/prompt-refused-after-readiness-consumed.md), an agent was running and its PTY could accept bytes. The first prompt used a readiness token. After a disconnect, AgentMux never renewed it and refused every later prompt. The monitor had become the point of failure.

- [Health and uncertainty](RED-LINES.md) depend on protocol evidence and operation receipts. If a check fails, report the failed step, current state and recovery action. Preserve working controls.
- [Recovery](docs/design/behavior/session-recovery.md#durable-runtime-健康) requires the original session and context. A fresh process alone proves only that a process started.
- [Terminal reading](docs/design/behavior/terminal-reading.md#terminal-连续向上阅读历史) must work under live output. Adding unrelated sessions should leave typing and scrolling responsive.

## Repository layout

| Area | Modules |
| --- | --- |
| Clients and hosts | [Desktop](apps/desktop/) · [Mobile](apps/mobile/README.md) · [Standalone Host](apps/host/README.md) · [Relay](packages/relay/README.md) |
| Agent lifecycle | [Core](packages/core/README.md) · [Providers](packages/providers/) · [Recovery queue](packages/resurge/README.md) · [Identity](packages/identity/) · [Diagnostics](packages/diagnostic-evidence/README.md) |
| Reading and layout | [Conversation records](packages/conversation/) · [Shared UI](packages/client-ui/README.md) · [Splits](packages/layout/README.md) · [Terminal semantics](packages/terminal-semantics/README.md) |
| Goals and collaboration | [Demand](packages/demand/README.md) · [Scheduler](packages/cadence/README.md) · [Built-in schedules](packages/official-schedules/README.md) · [Connectors](packages/connectors/README.md) |
| Files and system | [Git](packages/git/) · [Editor extensions](packages/editor-extensions/README.md) · [Native macOS](packages/native-desktop/README.md) |
| Web and automation | [Browser](packages/browser/README.md) · [Browser MCP](packages/browser-mcp/README.md) · [Capsule](packages/capsule/README.md) |

## Development and testing

Choose a [workspace script](package.json). Run `pnpm typecheck` for types, `pnpm test:fast` for everyday tests or `pnpm check` for the combined type, test and build checks. See the [test strategy](docs/testing/strategy.md) and [CI workflows](.github/workflows/) for platform-specific coverage.

## Contributing

1. Read [AGENTS.md](AGENTS.md) for responsibilities and delivery requirements. Check the [behavior](docs/design/agentmux-desktop-interaction.md) and [presentation](docs/design/agentmux-surface-density.md) contracts for the area you’re changing.
2. For new features or changes to existing behavior, review [JSON-RPC and CLI integration](docs/guides/public-capability-contributions.md). Before adding a guard, answer the [four questions](RED-LINES.md#写拦截前回答四个问题).
3. [Verify the behavior](docs/testing/product-behavior-validation.md), update the [authoritative document](docs/guides/document-truth-and-maintenance.md) and keep [working notes](docs/process-directories.md) local.

## Documentation

[Documentation map](docs/README.md) · [CLI guides](packages/core/guides/README.md) · [Public API sources](docs/specs/public-capabilities.md) · [Incident reports](docs/README.md#历史与本机过程资料)

The CLI guides are in English. The Core README and most design and engineering documents are in Chinese.

## License and acknowledgements

There is no repository-wide open-source license. Check each module’s `package.json` and accompanying terms, including the [Relay license](packages/relay/LICENSE) and [notice](packages/relay/NOTICE). See [third-party notices](THIRD_PARTY_NOTICES.md) and the [draw.io viewer license](packages/editor-extensions/vendor/drawio/v32.4.1/LICENSE) for bundled components.
