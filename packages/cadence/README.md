# Cadence

`@agentmux/cadence` is a TypeScript library for timing, occurrence claims, and per-target queues in applications that manage their own schedules. It ships as an ES module with type declarations and has no runtime dependencies.

## Get started

From a standalone source checkout, run `npm install` and `npm pack`. In your application, run `npm install /path/to/package.tgz` with the archive produced by `npm pack`.

This in-memory example claims a due check after entering the queue for a report target.

```ts
import { randomUUID } from 'node:crypto'
import { AutomationClock, AutomationQueue, type AutomationTiming } from '@agentmux/cadence'

const clock = new AutomationClock(randomUUID)
const queue = new AutomationQueue()
const target = ['reports', 'workspace-42'] as const
let timing: AutomationTiming = { status: 'active', nextCheckAt: 1_000 }

const claim = await queue.enqueue(target, async () => {
  const checkedAt = 1_000
  const claim = clock.claim(timing, checkedAt, checkedAt + 30_000)
  if (claim) timing = { ...timing, ...claim }
  return claim
})
```

For durable dispatch, apply the same claim boundary before sending work. See the [durable integration sequence](docs/technical-design.md#durable-integration).

## Documentation

- [Requirements](docs/requirements.md) defines the guarantees and ownership boundary.
- [Technical design](docs/technical-design.md) explains the API, timing and queue mechanics, and integration sequence.
