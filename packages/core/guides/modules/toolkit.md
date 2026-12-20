---
summary: "Discover, configure and operate Toolkit tools"
roles: "Toolkit readers, operators and script authors"
when: "Find a tool, observe its result or manage its execution"
---

# toolkit

<!-- amux:content -->
Start with `amux toolkit ls` for public tool IDs and kinds. Use
`amux toolkit inspect ID` for the current snapshot and `amux toolkit script ID`
to read the script. To read exact arguments offline, use
`amux --help toolkit ACTION`.

## Performance

- `amux toolkit inspect performance` reads the tool's state, latest available observation
  and execution diagnostics. `watch performance` can start sampling and shares
  the current execution with other readers. Use `run` to keep a manual
  observation and `stop` to end the current observation. See
  `amux --help toolkit watch` for the flags.
- `amux system metrics get` reads the first resource metrics frame.
  `amux system metrics watch` follows the resource sources independently of the
  Toolkit execution. [system](system.md "amux:ref code") covers diagnostic captures.
- `amux settings inspect toolkit.performance` discovers the display preferences.
  It lists metric toggles and the network interface selector. Use
  `settings set` on the specific key to change it.

## Other tools

Phone connection is a built-in Toolkit. Its device count comes from `device ls`.
Control the count with `toolkit.mobileConnection.showActiveDevices`.

## Agent observation

`amux toolkit inspect builtin:agent-observation` reads five minutes of usage
across supported local sources, including Agents outside AgentMux.
`amux toolkit watch builtin:agent-observation` shares that read-only stream.
Divide `observation.outputTokens` by `observation.windowMs / 1000` for Fleet
in tok/s. Zero sources means unavailable. Check `providers` and `partial`
before comparing samples. No transcript content or paths are returned.

Compare each metric's `reports` with `observation.reports`. Missing evidence
for one metric leaves the others usable.

- `input.tokens` includes cached input. Divide by the same window length for input tok/s.
- `cache.readTokens / cache.inputTokens` uses only reports that provide both counts.
  A zero denominator gives no hit rate.
- `decode.intervals * 1000 / decode.generationMs` measures server decode in tok/s.
  Only responses with matching engine timing contribute. A child Agent needs its
  own timing even when it shares a backend with its parent.

Desktop defaults to this machine and all executors. Use
`amux settings inspect toolkit.agentObservation` to discover
`toolkit.agentObservation.enabled`, `.scope` and `.sessionMetric`.
The selected scope changes the display only. For a specific Session use
`amux agent history --host HOST --session ID --source native --kind model-usage`.
Session estimates exclude paired tool waits. The single-session Decode estimate
uses a completed turn's first response with a matching first-token delay.
It cannot supply missing server timing. If only the timing record changed
after the last history update, use Refresh to check that Session again.

For custom tools, use the leaf help for `create` or `install` to choose a source,
`run` for execution and autostart, and `stop` for the exact execution or a
pending TUI launch. Use `watch` for result and display observations. A custom
script can publish a typed result, including a status metric. See
`amux --help toolkit create` for the result contract.

Keep the original execution identity when an outcome is unknown. Inspect that
tool or execution before deciding on a recovery action.
