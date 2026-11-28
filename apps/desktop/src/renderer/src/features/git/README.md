# Git reading surfaces

Git UI stays in this client feature. Repository operations and immutable snapshots belong to the framework-independent `packages/git`; public targeting and codecs belong to Core. Neither depends on these components.

- `history/`: one Space Git read window, virtual rows/graph and observation-only hover. Only the visible sidebar reads History. Repository review projects its durable range and selection without a second list or reading window.
- `commit/`: immutable commit reads and shared message, parent and file presentation. It does not navigate or fetch History.
- `diff/`: read-only Monaco presentation, also used by explicit comparison tabs. Store owns descriptors, request invalidation and resource release.
- `GitWorkbenchPane`: composes the selected reading mode and inline diff. Durable Region descriptors, navigation and persistence stay in the existing workbench store.

Selecting sidebar commits reuses the repository review Region. Explicit fixed-commit opens retain their separate identity. Repository selections and file changes stay in that Region; a separate comparison tab requires its explicit action. History range, selected commit and file are durable descriptors; loaded pages and Monaco models are transient reading resources.

## Read a GitLab merge request

Open repository history in the Git workbench and expand **Merge request**. Paste the
full HTTPS URL ending in `/-/merge_requests/NUMBER`, without query or fragment, and
choose **Read**. The existing commit, file selection and working tree stay in place.
The same read is available from the CLI. Use the ID, Host and path from `amux app snapshot`.

```sh
amux git review --workspace "$workspace" --host "$host" --workspace-path "$path" --url "$url"
```

On that workspace's Host, [install and sign in to glab](https://docs.gitlab.com/cli/)
for the exact server. Check the login with `glab auth status --hostname HOST`.
AgentMux uses the server's configured login and ignores global token overrides.
The remote named `origin`, or the sole remote if there is no origin, must identify
the same server and project as the URL. For a fork, open the target repository.
SSH aliases, alternate API hosts and URL redirects are not used to infer a match.

The review shows the server's revision and the first 20 discussions, up to 80 human
comments. An old line belongs to the reviewed diff. A different revision is marked
separately. Use GitLab for the full conversation. If `feedback` is null, the request
was verified but its discussion page was unavailable. Check access and choose
**Retry**. The read never posts, fetches or switches branches.
