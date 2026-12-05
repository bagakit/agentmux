---
summary: "Event hooks and their calendar history for a local Mote"
roles: "Local users configuring or reviewing event triggers"
when: "List hook choices, set a rule or check a recorded occurrence"
---

# Automation

<!-- amux:content -->
Use `amux schedule --skill` for time rules. These event commands require the original local user. Provider lifecycle hooks are separate.

1. Run `amux automation hooks --input FILE` with the exact Mote target. Pass next as after to continue. Only active Human Context grants are listed.
2. Run `amux automation hook --input FILE` with that target, subscriptionId and enabled. After a change with an uncertain result, list the rules again. Enabling starts at the current channel position. It does not grant access, send messages or start the heartbeat.
3. A confirmed Mote heartbeat can record a batch of new, unreviewed signals in Calendar. Use `amux automation history --input FILE` with the target and a half-open interval in Unix milliseconds. Pass next as before. Entries identify the original schedule submission and signal position. They do not mark anything reviewed. Disabling a rule retains its history.
