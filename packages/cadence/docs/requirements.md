# Cadence requirements

Cadence lets an application share scheduling mechanics across workflows that own their own policies, recipients, and side effects.

## Scheduling guarantees

- The caller chooses when to check and supplies time explicitly. Selecting candidates is read-only. Claiming an occurrence uses a caller-generated operation ID only when the supplied timing allows the claim.
- The interval helpers compute occurrences against the scheduled anchor. A late check can select the latest due occurrence without replaying every missed interval. The caller decides how to handle a missed occurrence.
- Checks that contend for the same resource run in order within one queue. Checks for independent resources can proceed independently. A cancelled waiter cannot let later checks overtake work still running on the same resource.

## Ownership boundary

The caller owns the schedule's identity and durable records, eligibility and authorization, and the clock source. The destination owner chooses a stable scope for checks that share a resource and qualifies the current execution destination. A schedule can keep its identity while the execution destination changes between occurrences.

Cadence evaluates timing and coordinates in-process checks with those inputs. The host owns dispatch, including durable claim recording when needed. When a send has an uncertain result, the host can reconcile the original operation using its saved destination and receipt. Changes to the current destination apply to new work.
