# Cadence technical design

Cadence exposes one ESM entry point. The package's `dist/index.d.ts` contains the exact public signatures. In the source checkout, the implementation and exported types are in `src/index.ts`.

## Timing

Use millisecond timestamps from one clock. `AutomationTiming` carries `nextCheckAt` and an `active`, `paused`, or `stopped` status. For exact interval arithmetic, use a positive integer `everyMs` and keep the timestamps, interval, and intermediate calculations within JavaScript's safe integer range.

| API | Behavior |
| --- | --- |
| `AutomationClock.due(records, at, eligible, inspectPaused?)` | Walks the supplied iterable once and keeps its order. A record must have `nextCheckAt <= at` and pass `eligible`. Active records qualify. Paused records also require `inspectPaused` to return true. Stopped records are excluded. |
| `AutomationClock.claim(timing, checkedAt, nextCheckAt)` | For an active record that is due, returns `lastTickId`, `lastTickAt`, and the caller's next check time. Otherwise returns `null`. The returned patch contains no write or dispatch receipt. |
| `latestIntervalOccurrence(due, now, everyMs)` | Computes the latest anchored occurrence at or before `now` once `due` is reached. Before `due` it returns the original `due`. |
| `nextIntervalOccurrence(due, now, everyMs)` | Advances one interval from `latestIntervalOccurrence`. Returns `null` if that timestamp is outside the safe integer or JavaScript `Date` range. |

For example, an anchor of `1_000`, an interval of `1_000`, and a check at `2_500` yield `2_000` and `3_000` from the latest and next helpers, respectively. Calendar and time zone rules belong to the consumer.

## Contention and destination admission

`AutomationTarget` is a tuple of a namespace and zero or more identity strings. `AutomationQueue` keys contention by the full tuple, including element order. Reuse one queue instance for checks that can contend. Pass `undefined` for an independent check that needs no serialization.

`enqueue` holds one promise tail per occupied key. It propagates the callback's result or error to that enqueue, then lets later work proceed. A consumer that can defer work can call `busy(target)` before enqueueing. The result describes the current tail only. Enqueue synchronously to preserve that ordering and recheck admission inside the callback. An abort before the callback starts returns `undefined`. An abort during the callback requires cooperation from the caller, and the queue keeps its place until the callback settles. Cancelling a waiter releases its wait while later checks still honor the earlier tail.

`AutomationAdmission<T>` provides a typed result for a consumer's destination resolver. `ready` carries the current destination, `waiting` carries a reason that eligibility is unresolved, and `revoked` carries a reason the scope is invalid. The consumer maps those results to its own lifecycle and decides whether and when to check again.

## Durable integration

1. Read the stored schedules and use `due` to choose candidates. Treat that read as a snapshot.
2. Enter the queue for the contender's stable scope. Re-read and qualify the current timing, authority, and destination before claiming fresh work.
3. Persist the accepted claim with its operation identity and exact destination before dispatch. Use the host's storage transaction or compare-and-set when checks can run across processes.
4. While the outcome is unknown, keep the claim pending and inspect the original operation at the saved destination. Settle the claim once delivery or lack of effect is confirmed.
