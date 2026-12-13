# Project Home quality fixture

The real desktop App, Store and project tree run in a private Electron profile. The fixture supplies workspace metadata, Topic and branch snapshots, and the acknowledgement of each focus request. It never starts Git or invokes an Agent.

- Check the first Topic action, a single active Topic alongside a different recent Topic, and the name and Topic of a recoverable session.
- Open Inbox, a second knowledge project, a plain directory, a Git project and a directory with its own project description. Verify a single entry for each project and the parents of pinned Topics and branches.
- Choose a Topic from the directory and verify that Project Home avoids repeating the same list. Hide the directory and reopen it from Browse Topics. Switch to Knowledge and choose the second Topic from Project Home.
- At 760 × 560, check bounds and pointer hit targets before scrolling. Check that the plain directory has no Git actions and that clicking the pinned branch selects its own worktree. That worktree has its Launcher terminal preview collapsed to avoid prewarming a shell.
- Open the same Agent tab from two projects. Check the requested Space and the original Zone, Tab and Region. Confirm the displayed Session, Run, layout and drafts survive navigation and rename.
- Fold and reopen the device, inspect the project menu and rename Inbox with reduced motion enabled.

Run `node apps/desktop/scripts/capture-project-home-quality.mjs <private-evidence-directory>` from the repository root. Each PNG has a SHA-256 entry in `actual.json`. The receipt records the loaded inputs. An independent reviewer checks the images. Runtime execution, Host Git discovery and data migration require separate evidence.
