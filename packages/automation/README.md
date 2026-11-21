# Automation

Portable timing and execution isolation for persisted automation arrangements. The caller owns storage, authorization, destination resolution and side effects. A destination owner supplies the stable contention key and resolves execution for each fresh occurrence. The host persists claims before dispatch and reconciles them by their original identity. The package exports no product or storage APIs.

- `AutomationClock` selects due records and produces one claim with an injected operation ID and explicit clock.
- `AutomationQueue` orders checks sharing a destination and lets independent destinations progress concurrently.
- Interval helpers retain the anchored cadence and collapse missed occurrences to the latest one.
