# git

<!-- amux:content -->
Discover the original workspace ID, hostId and path with amux app snapshot.
Pass all three to git history, commit, diff and open; an endpoint or current cwd is not that target.
History pages bind fixed roots. Reuse nextCursor unchanged; omit cursor to refresh.
Commit reads return the full message, all direct parents, a chosen-parent snapshot and entries.
Use a complete OID, and preserve snapshot plus both file paths for git diff --input FILE|-.
Read a pull or merge request with git review --workspace ID --host ID --workspace-path PATH --url URL.
Use the original project's full HTTPS URL. The Host checks the configured remote and
uses its existing service login. Feedback covers the first page of each source. Null feedback
is unavailable. Check partial and clipped before assuming all comments were read.
Use git lines with the same workspace, Host and path plus --input FILE|-.
Copy repoPath and url from the review and commitOid, path and line from one position
into the JSON input. A null commitOid means this side is unavailable. Never substitute
the review head. Lines start at firstLine and describe the requested local file only.
Reading never checks out, stages or writes Git. git open changes Desktop presentation only;
read and presentation are separate facts. Missing presentation replies remain unconfirmed.
Inspect app snapshot and space inspect for the exact existing Git Region before another open.
Wrong or unavailable targets reject only this request; existing workspaces and Agents remain available.
