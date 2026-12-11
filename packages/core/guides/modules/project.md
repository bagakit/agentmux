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

Use `space ls` for the workface and `topic inspect` for managed content.
A missing revision means no spatial observation is available. Null metadata
is unknown. A binding permits discovery only. Check the original owner before
editing, and resolve files against the exact selected Zone.
