# Cadence

Cadence provides timing, occurrence claims, and per-target queues. The caller owns storage, authorization, destination resolution, and side effects. The destination owner supplies a stable contention key and resolves execution for each occurrence. The host persists claims before dispatch and reconciles them by their original identity.

- `AutomationClock` selects due records and produces one claim with an injected operation ID and explicit clock.
- `AutomationQueue` orders checks sharing a destination and lets independent destinations progress concurrently.
- Interval helpers retain the anchored cadence and collapse missed occurrences to the latest one.
