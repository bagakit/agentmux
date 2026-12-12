# Resurge

A dependency-aware queue for recovery attempts.

`RecoveryQueue` accepts a candidate identity, dependency group, and earliest
attempt. It runs one check at a time per group and enforces rate and concurrency
limits across groups. Progress speeds up checks only for the group that made
progress. An idle group retains its cooldown until it expires. Callers can
also reserve an available slot immediately and release it once their work settles.

Callers may set `expedite: true` for work that should go first within its
dependency. When both classes have due checks, two expedited turns are followed
by one ordinary turn. Each class selects the oldest queued check that is due.
A future check never reserves a turn. This hint leaves group rotation, cooldown,
direct reservations and checks in flight intact.

| Result | Candidate | Group pace |
| --- | --- | --- |
| `waiting` | Goes to the back of the group | Returns to the quiet interval |
| `deferred` | Tries again after the group's current interval | Keeps the scheduled pace for its peers |
| `finished` | Leaves the queue | Keeps its current rate |
| `progress` | Leaves the queue | Speeds up toward the configured minimum interval |
| `stalled` | Leaves the queue | Returns to the quiet interval |

Use `deferred` when a local prerequisite prevented a dependency check. The
deferred candidate keeps its original identity and waits its own interval,
while ready peers can proceed. A directly reserved slot only updates the pace.
A rejected check has the same queue behavior as `waiting` and calls the supplied
error reporter, which must return without throwing.

Callers decide what can recover and own persistent state, I/O cancellation, and
all writes. Each new entry has an immutable queue-owned identity. Replacing or
removing an entry invalidates that identity immediately. Before a side effect,
callers check that the entry is still current and revalidate the original operation.
