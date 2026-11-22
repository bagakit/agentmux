# Recovery scheduler

The scheduler paces temporary recovery checks by dependency. Callers supply the
candidate identity, dependency group, earliest attempt, and the outcome of a
check. A group has one in-flight check. Independent groups share a global rate
and concurrency budget. Progress increases the rate only for the group that
made progress. Queue membership is disposable and comes from the caller.

The caller owns recovery qualification, actual I/O cancellation, persistent
state, and all writes. Replacing or removing a candidate withdraws its scheduling
identity. The caller revalidates that identity and its original operation before
performing a side effect.
