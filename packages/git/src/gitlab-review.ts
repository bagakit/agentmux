import type { GitCommandRunner } from './git-repository.js'
import type { GitReviewNote } from './types.js'
import { isRepositoryFilePath } from './repository-path.js'
import { invalid, isRecord, oid, positive, record, text, type ReviewTarget, type Summary } from './review-target.js'

const unavailable = 'Could not read this review. Check glab installation and login for this host, project access and the URL, then retry.'

// null is a comment without a line. An invalid anchor makes only the location unknown.
function position(p: unknown): GitReviewNote['position'] | undefined {
  if (p == null) return null
  if (!isRecord(p)) return undefined
  if (p.position_type != null && p.position_type !== 'text') return null
  const headOid = oid(p.head_sha) ? p.head_sha : null
  if (positive(p.new_line)) return isRepositoryFilePath(p.new_path)
    ? { path: p.new_path, line: p.new_line, side: 'new', headOid, commitOid: headOid } : undefined
  if (positive(p.old_line)) return isRepositoryFilePath(p.old_path)
    ? { path: p.old_path, line: p.old_line, side: 'old', headOid, commitOid: oid(p.base_sha) ? p.base_sha : null } : undefined
  return null
}

function feedback(page: unknown, id: number): Summary['feedback'] {
  if (!Array.isArray(page) || page.length > 20) throw new Error(invalid)
  const result: NonNullable<Summary['feedback']> = { notes: [], clipped: page.length === 20 }
  for (const item of page) {
    const thread = record(item)
    if (!Array.isArray(thread.notes)) throw new Error(invalid)
    for (const value of thread.notes) {
      const note = record(value)
      if (note.noteable_type !== 'MergeRequest' || note.noteable_id !== id || typeof note.system !== 'boolean') throw new Error(invalid)
      if (note.system) continue
      // Cap rendered notes, but still verify ownership through the end of this page.
      if (result.notes.length === 80) { result.clipped = true; continue }
      // Isolate content errors only after validating the note's owner and kind.
      try {
        const author = text(record(note.author).username), body = text(note.body)
        const anchor = position(note.position)
        if (anchor === undefined) result.partial = true
        result.notes.push({ author, body, position: anchor ?? null,
          resolved: note.resolvable === true && typeof note.resolved === 'boolean' ? note.resolved : null })
      } catch { result.partial = true }
    }
  }
  return result.partial && result.notes.length === 0 ? null : result
}

export async function readGitLabReview(runner: GitCommandRunner, { host, project, number, url }: ReviewTarget): Promise<Summary> {
  const path = 'projects/' + encodeURIComponent(project) + '/merge_requests/' + number
  // glab's environment overrides are not scoped per server. Use the exact host's
  // configured credentials, outside repository-local CLI settings, for both reads.
  async function get(endpoint: string): Promise<unknown> {
    try {
      const result = await runner.run('glab', ['api', '--hostname', host, '--method', 'GET', endpoint], {
        cwd: '/', timeoutMs: 12000, maxOutputBytes: 512 * 1024,
        env: {
          GITLAB_HOST: host, GITLAB_API_HOST: host, GLAB_API_PROTOCOL: 'https', GLAB_CHECK_UPDATE: 'false',
          GLAB_ENABLE_CI_AUTOLOGIN: 'false', GLAB_SKIP_TLS_VERIFY: 'false', GITLAB_REPO: undefined,
          GITLAB_TOKEN: undefined, GITLAB_ACCESS_TOKEN: undefined, OAUTH_TOKEN: undefined, CI_JOB_TOKEN: undefined,
          GLAB_CLIENT_CERT: undefined, GLAB_CLIENT_KEY: undefined, GLAB_CLIENT_CERT_PASSWORD: undefined,
          CLIENT_CERT: undefined, CLIENT_KEY: undefined, GIT_DIR: undefined, GIT_WORK_TREE: undefined
        }
      })
      if (result.exitCode === 0) return JSON.parse(result.stdout)
    } catch { /* No diagnostic or response body from a credentialed CLI crosses this boundary. */ }
    throw new Error(unavailable)
  }
  const mr = record(await get(path))
  if (mr.web_url !== url || mr.iid !== number || !positive(mr.id) || !oid(mr.sha) ||
      !positive(mr.project_id) || mr.target_project_id !== mr.project_id) throw new Error(invalid)
  const result: Summary = { url, title: text(mr.title), state: text(mr.state), author: text(record(mr.author).username),
    description: mr.description == null || mr.description === '' ? '' : text(mr.description),
    sourceBranch: text(mr.source_branch), targetBranch: text(mr.target_branch), headOid: mr.sha, feedback: null }
  try { result.feedback = feedback(await get(path + '/discussions?per_page=20'), mr.id) }
  catch { /* Keep the verified request. A failed discussion read is not an empty page. */ }
  return result
}
