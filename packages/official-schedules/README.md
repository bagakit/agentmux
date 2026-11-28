# Official schedules

The default Host loads the built-in Schedule definitions from [catalog.json](catalog.json). To read the same catalog in a Node.js ESM application, import the [exported resource](package.json).

```js
import catalog from '@agentmux/official-schedules/catalog.json' with { type: 'json' }

for (const plugin of catalog) console.log(plugin.id, plugin.version)
```

The plugin ID `agentmux.builtins` is reserved for the bundled source. External releases use the same JSON format with their own unique plugin ID. In an AgentMux environment, use `amux schedule --skill` for Host configuration and refresh.

RSI changes can advance the affected schedule's own version. Compare the old and proposed catalog
definitions using the same bounded inputs. Retain both resource artifacts and their exact definition
references for evaluation, rollout and rollback. The Host uses the original subscription and occurrence
receipts to confirm which definition ran.
