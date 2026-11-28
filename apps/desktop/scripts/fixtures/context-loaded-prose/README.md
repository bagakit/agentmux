# Context detail in the original conversation

Generate a private frame through the real public conversation reader, then open the actual Desktop SessionPane in isolated Electron.

```sh
mkdir -p .tmp/context-loaded-prose
AGENTMUX_LOADED_PROSE_CAPTURE_INPUTS="$PWD/.tmp/context-loaded-prose/frame.json" node node_modules/vitest/vitest.mjs run --config apps/desktop/test/vitest.context-loaded-conversation.config.mts -t 'opens the original Context detail'
node apps/desktop/scripts/fixtures/context-loaded-prose/capture.mjs .tmp/context-loaded-prose/frame.json .tmp/context-loaded-prose
```

The probe opens a Markdown disclosure in a reply, expands the loaded-message list in Context and follows its first result back to that reply. It captures a wide view, narrow views in dark and reduced-motion light, and navigation focus. The normal-motion probe also measures one explicit expansion after presenting long code and many formatted text spans. The fixture replays a private frame from Core, with no live Provider, Run or installed app. The certificate records the actual candidate sources and image digests. Review the full PNGs and record an independent decision before delivery.

Behavior and visual requirements are in [conversation input](../../../../../docs/design/behavior/conversation-input.md#当前-agent-的上下文余量与输入焦点) and [Context presentation](../../../../../docs/design/presentation/conversation-input.md#输入区-context-监控).
