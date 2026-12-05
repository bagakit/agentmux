---
summary: "Event hooks and their calendar history for a local Mote"
roles: "Local users configuring or reviewing event triggers"
when: "List hook choices, set a rule or check a recorded occurrence"
---

# Automation

<!-- amux:content -->
Use [schedule](schedule.md "amux:ref code") for time rules. Provider lifecycle hooks are separate.

1. List active Human Context grants with `amux automation hooks --input FILE` using the exact local Mote target. Pass next as after to continue. Check executable, delegated, rules and issue. An archive grant cannot run.
2. Use `amux automation hook --input FILE` with target, subscriptionId and enabled. Alone this controls calendar recording at a confirmed Main heartbeat. Only the local user may add delegated to allow the current private Main to configure this source. Keep enabled unchanged when changing delegation.
3. For execution include rule. Example: `{"event":"group","thread":"shared","prompt":"Review the event count","debounceMs":30000,"maxWaitMs":120000,"revision":0}`. Use group for group messages, mention for native mentions of the account, direct for inbound private messages. A matching mention rule takes precedence over group. Use shared for this Mote’s Automation Thread or reuse for a dedicated Thread. Set revision to 0 for creation or the current revision to edit or pause with enabled false. List again after uncertain writes.
4. Live checks run independently of Main. Each input carries the configured prompt and limited event metadata. Neither recording nor execution marks messages reviewed, grants history access or authorizes sending.
5. The local user can inspect `amux automation history --input FILE` with target and [from,to) in Unix milliseconds. Pass next as before. Inspect execution for count, status and original Thread. Accepted confirms input only. Keep uncertain inputs on their original operation.
