# Resurge

A dependency-aware queue for recovery attempts.

`RecoveryQueue` accepts a candidate identity, dependency group, and earliest
attempt. It runs one check at a time per group and enforces rate and concurrency
limits across groups. Progress speeds up checks only for the group that made
progress. Callers can also reserve an available slot immediately.

Callers decide what can recover and own persistent state, I/O cancellation, and
all writes. Queue entries are disposable. Replacing or removing an entry
withdraws its scheduling identity, which callers recheck against the original
operation before performing a side effect.
