import type { GitCommandRunner } from './git-repository.js'
import type { GitReviewNote, GitReviewResult } from './types.js'

type Summary = Omit<GitReviewResult, 'hostId' | 'workspacePath' | 'repoPath'>
const invalid = 'The service did not confirm this review. Check the project and request URL, then try again.'
const unavailable = 'Could not read this review. Check glab installation and login for this host, project access and the URL, then retry.'
const oid = (value: unknown): value is string => typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(value)
const positive = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(invalid)
  return value as Record<string, unknown>
}
function text(value: unknown): string {
  if (typeof value !== 'string' || !value || value.includes('\0')) throw new Error(invalid)
  return value
}

function position(value: unknown): GitReviewNote['position'] {
  if (!value) return null
  const p = record(value)
  const headOid = oid(p.head_sha) ? p.head_sha : null
  if (positive(p.new_line)) return { path: text(p.new_path), line: p.new_line, side: 'new', headOid }
  if (positive(p.old_line)) return { path: text(p.old_path), line: p.old_line, side: 'old', headOid }
  return null
}

function feedback(page: unknown, id: number): Summary['feedback'] {
  if (!Array.isArray(page) || page.length > 20) throw new Error(invalid)
  const notes: GitReviewNote[] = []
  for (const item of page) {
    const thread = record(item)
    if (!Array.isArray(thread.notes)) throw new Error(invalid)
    for (const value of thread.notes) {
      const note = record(value)
      if (note.noteable_type !== 'MergeRequest' || note.noteable_id !== id || typeof note.system !== 'boolean') throw new Error(invalid)
      if (note.system) continue
      if (notes.length === 80) return { notes, clipped: true }
      notes.push({ author: text(record(note.author).username), body: text(note.body), position: position(note.position),
        resolved: note.resolvable === true && typeof note.resolved === 'boolean' ? note.resolved : null })
    }
  }
  return { notes, clipped: page.length === 20 }
}

/** The original Git source must match before asking the Host's CLI to authenticate. */
export async function readGitLabReview(runner: GitCommandRunner, source: string, url: string): Promise<Summary> {
  const parsed = /^https:\/\/([a-z0-9.-]+(?::[0-9]+)?)\/([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+)\/-\/merge_requests\/([1-9][0-9]*)$/u.exec(url)
  if (!parsed || !positive(Number(parsed[3])) || new URL(url).href !== url) {
    throw new Error('Paste the full GitLab HTTPS merge request URL ending in /-/merge_requests/NUMBER.')
  }
  const [, host, project, number] = parsed
  if (source !== host + '/' + project) throw new Error('This request belongs to another remote. Open its original repository or check the URL.')
  const path = 'projects/' + encodeURIComponent(project!) + '/merge_requests/' + number
  // glab's environment overrides are not scoped per server. Use the exact host's
  // configured credentials, outside repository-local CLI settings, for both reads.
  async function get(endpoint: string): Promise<unknown> {
    try {
      const result = await runner.run('glab', ['api', '--hostname', host!, '--method', 'GET', endpoint], {
        cwd: '/', timeoutMs: 12000, maxOutputBytes: 512 * 1024,
        env: {
          GITLAB_HOST: host!, GITLAB_API_HOST: host!, GLAB_API_PROTOCOL: 'https', GLAB_CHECK_UPDATE: 'false',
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
  if (mr.web_url !== url || mr.iid !== Number(number) || !positive(mr.id) || !oid(mr.sha) ||
      !positive(mr.project_id) || mr.target_project_id !== mr.project_id) throw new Error(invalid)
  const result: Summary = { url, title: text(mr.title), state: text(mr.state), author: text(record(mr.author).username),
    description: mr.description == null || mr.description === '' ? '' : text(mr.description),
    sourceBranch: text(mr.source_branch), targetBranch: text(mr.target_branch), headOid: mr.sha, feedback: null }
  try { result.feedback = feedback(await get(path + '/discussions?per_page=20'), mr.id) }
  catch { /* Keep the verified request. A failed discussion read is not an empty page. */ }
  return result
}
