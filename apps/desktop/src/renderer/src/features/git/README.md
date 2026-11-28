# Git reading surfaces

Git UI stays in this client feature. Repository operations and immutable snapshots belong to the framework-independent `packages/git`; public targeting and codecs belong to Core. Neither depends on these components.

- `history/`: one Space Git read window, virtual rows/graph and observation-only hover. Only the visible sidebar reads History. Repository review projects its durable range and selection without a second list or reading window.
- `commit/`: immutable commit reads and shared message, parent and file presentation. It does not navigate or fetch History.
- `diff/`: read-only Monaco presentation, also used by explicit comparison tabs. Store owns descriptors, request invalidation and resource release.
- `GitWorkbenchPane`: composes the selected reading mode and inline diff. Durable Region descriptors, navigation and persistence stay in the existing workbench store.

Selecting sidebar commits reuses the repository review Region. Explicit fixed-commit opens retain their separate identity. Repository selections and file changes stay in that Region; a separate comparison tab requires its explicit action. History range, selected commit and file are durable descriptors; loaded pages and Monaco models are transient reading resources.

## Read a GitHub pull request or GitLab merge request

Open repository history in the Git workbench and expand **Pull or merge request**.
Paste the full HTTPS URL ending in `/pull/NUMBER` or `/-/merge_requests/NUMBER`
without a query or fragment, and choose **Read**. The existing commit, file selection
and working tree stay in place.
The same read is available from the CLI. Use the ID, Host and path from `amux app snapshot`.

```sh
amux git review --workspace "$workspace" --host "$host" --workspace-path "$path" --url "$url"
```

On the workspace Host, sign in to the exact server with [gh](https://cli.github.com/manual/gh_auth_login)
for GitHub or [glab](https://docs.gitlab.com/cli/) for GitLab. Check the matching login
with `gh auth status --hostname HOST` or `glab auth status --hostname HOST`.
AgentMux uses the server's configured login and ignores global token overrides.
The remote named `origin`, or the sole remote if there is no origin, must identify
the same server and project as the URL. For a fork, open the target repository.
SSH aliases, alternate API hosts and URL redirects are not used to infer a match.
Use a standard HTTPS hostname for GitHub. A custom port can prevent `gh` from
matching the configured login.

The review shows the server's revision and a bounded first page.

- GitHub returns up to 10 general comments, 10 reviews and 15 threads with up to
  4 comments each. The Host sends one read-only [GraphQL query](https://docs.github.com/en/graphql/reference/pulls)
  through `gh api`. Outdated threads show original lines when known.
- GitLab returns the first 20 discussions with up to 80 human comments.
  A different revision is marked separately.

Old and new lines refer to the reviewed diff. Use the service for the full conversation.
A clipped page may have more items. Partial feedback retains the verified items.
If `feedback` is null, the request was verified but the discussion page was unavailable.
Check access and choose **Retry**. Reading leaves comments, Git refs and branches unchanged.
