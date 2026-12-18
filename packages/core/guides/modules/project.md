---
summary: "Projects, bound Zones and Topic ownership"
roles: "Agents locating work or knowledge across projects"
when: "Find a Project and the original Zone for an existing Topic"
---

# project

<!-- amux:content -->
Run `project ls` or `project ls --space ID` to read the spatial revision, Projects
and Topics together. A Project uses its original Space ID. Each Topic has an
original Zone, even when several Projects display it or several Topics share a
directory. Match by Zone ID and preserve the Topic ID and Workspace ID.

The same Project can have a directory registration (`projectId`) and a managed
description (`categoryId`). Use `spaceId` for both. `directoryZoneIds` lists bound
directories and worktrees. `topicZoneIds` includes displayed references.
`ownedTopicZoneIds` identifies confirmed ownership. If an older response omits
these lists, inspect the original Zone and its owner before changing anything.

Sharing or removing a display keeps the original Topic owner. If that owner
loses its binding, ownership stays unconfirmed until the original binding
can be verified again. Keep the original Zone and `projectTopic` unchanged
in `space apply` and `space commit`. On `PROJECT_TOPIC_AUTHORITY_CONFLICT`,
read `project ls` and `space state` again. Preserve the pending layout edit.
Use `space project-topic` for a directory Topic or `topic move` for a managed
Topic after confirming the original owner, intended change and revision.

Use `project ls --materials` to include each Topic's folder (`path`) and opening
document (`overview`) in `materials`.
Both paths are relative to the original Zone, even when the project displays
a Topic from another directory. Use each path directly, without joining them.
A dedicated home uses `.` and `topic.md`, including homes with older IDs.
In a shared working directory the paths point inside `.amux/topics/<id>/`.
Only `template: true` offers the optional [knowledge template](topic.md "amux:ref").
The descriptor does not confirm that files exist or grant access. If it is
missing or null, inspect the original Zone before choosing a source.

Inbox is the default local Project and can be renamed. It retains its original
Project identity. A bound temporary workface can appear here without becoming
a Topic. Use the original Zone, Tab and Region for its Agent. When personal
site notes are enabled, the first explicit save creates the ordinary Survey
Topic in Inbox. Respect the user's selected destination or disabled setting.

Use `space ls` for the workface and `topic inspect` for managed content.
A missing revision means no spatial observation is available. Null metadata
is unknown. A binding permits discovery only. Check the original owner before
editing, and resolve files against the exact selected Zone.
