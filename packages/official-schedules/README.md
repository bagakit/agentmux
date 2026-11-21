# Official schedules

`@agentmux/official-schedules/catalog.json` is the official declarative Schedule plugin catalog.
The same JSON array can be distributed as a release asset for the Host catalog loader. See the
[Schedule module](../core/guides/modules/schedule.md) for the resource contract.

Edit a definition in `definitions.json` and its task in `official-schedules.amux.prompt.md`.
The existing AMUX compiler produces the exact prompts exposed by Core and the portable JSON.
Run `node packages/core/scripts/generate-amux-protocols.mjs` from the workspace root to rebuild them.
The resource package can be packed independently with `pnpm --filter @agentmux/official-schedules pack`.

RSI changes can advance the affected schedule's own version. Compare the old and proposed catalog
definitions using the same bounded inputs. Retain both resource artifacts and their exact definition
references for evaluation, rollout and rollback. The Host uses the original subscription and occurrence
receipts to confirm which definition ran.
