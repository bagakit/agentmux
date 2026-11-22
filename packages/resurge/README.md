# Resurge

A dependency-aware queue for recovery attempts.

`RecoveryQueue` accepts a candidate identity, dependency group, and earliest
attempt. It runs one check at a time per group and enforces rate and concurrency
limits across groups. Progress speeds up checks only for the group that made
progress. An idle group retains its cooldown until it expires. Callers can
also reserve an available slot immediately and release it once their work settles.

| Result | Candidate | Group pace |
| --- | --- | --- |
| `waiting` | Goes to the back of the group | Returns to the quiet interval |
| `finished` | Leaves the queue | Keeps its current rate |
| `progress` | Leaves the queue | Speeds up toward the configured minimum interval |
| `stalled` | Leaves the queue | Returns to the quiet interval |

A directly reserved slot only updates the pace. A rejected check has the same
queue behavior as `waiting` and calls the supplied error reporter, which must
return without throwing.

Callers decide what can recover and own persistent state, I/O cancellation, and
all writes. Each new entry has an immutable queue-owned identity. Replacing or
removing an entry invalidates that identity immediately. Before a side effect,
callers check that the entry is still current and revalidate the original operation.
