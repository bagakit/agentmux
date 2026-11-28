# @agentmux/terminal-semantics

Shared text-grid configuration and checkpoint import for browser and headless xterm consumers.

## Initialize the parser

Pass `TERMINAL_PARSER_OPTIONS` when constructing the terminal and call `activateTerminalUnicodeWidth(terminal)` before writing the first byte. The return value is the actual active width table. The paired desktop, headless and Unicode addon versions are pinned in the workspace's `terminal` catalog. Desktop and Mobile bundle the patched browser distribution. The Node-only `@agentmux/terminal-semantics/headless` entry carries the matching patched headless distribution into independent Core installs.

## Restore and replay

`applyTerminalCheckpoint` consumes validated geometry, a synthetic byte sequence, the normal history capacity and an asynchronous parser write callback. Its result confirms whether the parser used the exact grid in both phases. xterm can clamp a grid to its own minimum. The caller provides the original Run and geometry checks, handles cancellation, and records the byte handoff separately from verified cell placement. Desktop readers can supply a viewport-aware resize callback. After the seed, `interleaveTerminalReplay` yields the original output and resizes at their exact byte offsets. Core checks those offsets and revisions against the Run snapshot.

## Verify a parser

[conformance.json](conformance.json) exposes portable input vectors through `@agentmux/terminal-semantics/conformance.json`. Each step marks an observation point. Start with a fresh terminal at the declared size and decode the base64 output as bytes. Compare the active buffer, zero-based cursor and marked cells at each observation point with different write partitions, including single bytes and splits inside UTF-8 or control sequences. A checkpoint producer can export a seed at the same cut, compare it with uninterrupted parsing, then apply the following raw step and compare again.

When changing xterm versions, compare the browser distribution with the shipped headless entry and verify the installed package independently. Remove the browser and headless patches together once the pinned upstream distributions pass the vectors without them.
