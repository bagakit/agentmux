# Official schedules

`@agentmux/official-schedules/catalog.json` is the official declarative Schedule plugin catalog.
The default Host loads it from this package. The plugin ID `agentmux.builtins` is reserved
for that bundled source. External releases use the same JSON format and their own unique
plugin ID. See the [schedule guide](../core/guides/modules/schedule.md#discover-and-subscribe)
for Host configuration and refresh.

Edit a definition in `definitions.json` and its task in `official-schedules.amux.prompt.md`.
The existing AMUX compiler produces the exact prompts exposed by Core and the portable JSON.
Run `node packages/core/scripts/generate-amux-protocols.mjs` from the workspace root to rebuild them.
The resource package can be packed independently with `pnpm --filter @agentmux/official-schedules pack`.

RSI changes can advance the affected schedule's own version. Compare the old and proposed catalog
definitions using the same bounded inputs. Retain both resource artifacts and their exact definition
references for evaluation, rollout and rollback. The Host uses the original subscription and occurrence
receipts to confirm which definition ran.
