# @agentmux/terminal-semantics

Shared text-grid configuration and checkpoint import for browser and headless xterm consumers.

Pass `TERMINAL_PARSER_OPTIONS` when constructing the terminal and call `activateTerminalUnicodeWidth(terminal)` before writing the first byte. The return value is the actual active width table. The paired desktop, headless and Unicode addon versions are pinned in the workspace's `terminal` catalog.

`applyTerminalCheckpoint` consumes validated geometry, a synthetic byte sequence, the normal history capacity and an asynchronous parser write callback. The caller provides the original Run and geometry checks, handles cancellation, and advances its output cursor only after a completed restore. Desktop readers can supply a viewport-aware resize callback. After the seed, `interleaveTerminalReplay` yields the original output and resizes at their exact byte offsets. Core checks those offsets and revisions against the Run snapshot.

[conformance.json](conformance.json) exposes portable input vectors through `@agentmux/terminal-semantics/conformance.json`. Start each vector with a fresh terminal at its declared size, decode each step's base64 output as bytes, then check the active buffer, zero-based cursor and marked cells after the parser finishes writing. A checkpoint producer can export a seed at the same cut, compare it with uninterrupted parsing, then apply the following raw step and compare again.
