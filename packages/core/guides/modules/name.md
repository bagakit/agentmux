---
summary: "Early task self-naming, original naming history and persistence confirmation"
roles: "Agents naming their own task or inspecting an original name operation"
when: "Understand your task and role, refine a materially changed task, or inspect naming provenance and persistence"
---

# name

<!-- amux:content -->
## When to name

Name your own Session once early, as soon as you understand the task and your role (a clear
first request is enough; otherwise clarify first). Refine only after a substantial task
change when the current name no longer fits. Self-naming never renames a Tab or another
Agent; coordinating main Agents naming entrusted Sessions follow [mote-pmo](../actions/mote-pmo.md "amux:ref code").

## Choose a high-signal name

Optimize for fast human scanning across many parallel Agents:

- **Front-load the anchor**: put the distinguishing topic, module or workstream in the first
  few words so related Sessions cluster and unrelated ones stand apart. Avoid leading with
  generic verbs ("fix", "check", "update") or repeating the current project name unless
  disambiguating across projects.
- **Keep it short and factual**: describe the current task and phase concisely; never copy
  a full prompt or claim planned work is already done.
- **Optional peer style check**: when aligning with nearby peers helps, read your current
  Zone first (`space inspect --zone ZONE --presentation-status`), or your current Space
  (`--space SPACE --presentation-status`) if needed—never scan global `space state` or
  unrelated Spaces. Keep only peers whose `nameSource` is `manual`, `launch`, `derived` or
  `retained` (skip `fallback`, `prompt`, unconfirmed placeholders and noisy one-word or
  timestamp labels), and match the language and clean format (such as `[Area] task` or
  `Topic action`) of clear named peers. If unavailable or no clear style appears, name
  directly without retrying.

## Apply safely and recover

1. Get your full Session ID from `whoami`, then run `agent inspect` to read `displayName`
   availability, `source` and `nameRevision` (a `null` override only means no saved label,
   not that the Session is missing or retired).
2. Read `agent rename --help`, then submit `agent rename --derived` with that observed
   `nameRevision`. If availability is unavailable or the revision is unknown, never guess
   revision zero; `--clear` and Tab `space rename` (revision from `space inspect`) follow
   the same observed-revision rule, and `--name=--help` is valid name text.
3. The original owner protects `manual` names, manual `clear`, `launch` names and `retained`
   names with unknown provenance, and rejects stale revisions—never overwrite a concurrent
   rename automatically.
4. Names never authenticate identity, ownership, execution or human approval (a derived
   label is not human approval either). After an unknown or partial result (a save failure
   keeps the applied value), inspect `name history` for the exact object and check the same
   operation and current revision before acting; `name confirm` confirms one original
   operation on disk without replaying its edit.
5. If protected, unavailable or failed, keep the original Session, Run and working surface
   and continue the main task—never loop on renaming or replace an object to obtain a name.
