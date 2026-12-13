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

`amux toolkit inspect builtin:agent-observation` reads five minutes of output
across supported local sources, including Agents outside AgentMux.
`amux toolkit watch builtin:agent-observation` shares that read-only stream.
Divide `observation.outputTokens` by `observation.windowMs / 1000` for Fleet
in tok/s. Zero sources means unavailable. Check `providers` and `partial`
before comparing samples. No transcript content or paths are returned.

Desktop defaults to this machine and all executors. Use
`amux settings inspect toolkit.agentObservation` to discover
`toolkit.agentObservation.enabled`, `.scope` and `.sessionMetric`.
The selected scope changes the display only. For a specific Session use
`amux agent history --host HOST --session ID --source native --kind model-usage`.
Session estimates exclude paired tool waits. Decode estimates use a completed
turn's first response with a matching first-token delay. Missing clocks stay
unknown.

For custom tools, use the leaf help for `create` or `install` to choose a source,
`run` for execution and autostart, and `stop` for the exact execution or a
pending TUI launch. Use `watch` for result and display observations. A custom
script can publish a typed result, including a status metric. See
`amux --help toolkit create` for the result contract.

Keep the original execution identity when an outcome is unknown. Inspect that
tool or execution before deciding on a recovery action.
