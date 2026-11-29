import type { GitCommandRunner } from './git-repository.js'
import type { GitReviewNote } from './types.js'
import { isRepositoryFilePath } from './repository-path.js'
import { invalid, isRecord, oid, positive, record, text, type ReviewTarget, type Summary } from './review-target.js'

// One fixed GraphQL read. Keep the request and the anchors on the same PR head.
// At most 10 conversation comments, 10 submitted reviews and 15 × 4 thread replies.
const query = `query ReadReview($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    url
    pullRequest(number: $number) {
      url number title state author { login } body baseRefName headRefName headRefOid
      comments(first: 10) { pageInfo { hasNextPage } nodes { author { login } body } }
      reviews(first: 10) { pageInfo { hasNextPage } nodes { author { login } body state } }
      reviewThreads(first: 15) {
        pageInfo { hasNextPage }
        nodes {
          isResolved isOutdated path diffSide line originalLine
          comments(first: 4) { pageInfo { hasNextPage } nodes { author { login } body originalCommit { oid } originalLine path } }
        }
      }
    }
  }
}`

function feedback(pr: Record<string, unknown>, partial: boolean): Summary['feedback'] {
  const notes: GitReviewNote[] = []
  let clipped = false
  function page(value: unknown, limit: number, consume: (item: Record<string, unknown>) => void) {
    try {
      const { nodes, pageInfo } = record(value)
      const more = record(pageInfo).hasNextPage
      if (!Array.isArray(nodes) || nodes.length > limit || typeof more !== 'boolean') throw new Error(invalid)
      if (more) clipped = true
      for (const item of nodes) {
        try { consume(record(item)) }
        catch { partial = true }
      }
    } catch { partial = true }
  }
  page(pr.comments, 10, item => {
    notes.push({ author: text(record(item.author).login), body: text(item.body), resolved: null, position: null })
  })
  page(pr.reviews, 10, item => {
    if (item.state === 'PENDING') return
    const state = text(item.state).toLowerCase().replace('_', '-')
    if (state !== 'approved' && state !== 'changes-requested' && state !== 'commented' && state !== 'dismissed') throw new Error(invalid)
    if (state === 'commented' && !item.body) return
    notes.push({ author: text(record(item.author).login), body: item.body ? text(item.body) : '', review: state, resolved: null, position: null })
  })
  page(pr.reviewThreads, 15, thread => {
    if (typeof thread.isOutdated !== 'boolean' || typeof thread.isResolved !== 'boolean') throw new Error(invalid)
    const outdated = thread.isOutdated, resolved = thread.isResolved
    const line = outdated ? thread.originalLine : thread.line
    const side = thread.diffSide === 'LEFT' ? 'old' : thread.diffSide === 'RIGHT' ? 'new' : null
    const path = isRepositoryFilePath(thread.path) ? thread.path : null
    if (side && positive(line) && path === null) partial = true
    page(thread.comments, 4, item => {
      const original = isRecord(item.originalCommit) ? item.originalCommit.oid : null
      const revision = outdated ? original : pr.headRefOid
      const headOid = oid(revision) ? revision : null
      if (outdated && item.originalCommit != null && !headOid) partial = true
      // LEFT needs the merge base and pre-rename path. A PR head cannot prove either.
      const commitOid = side === 'new' && (!outdated || item.originalLine === line && item.path === thread.path) ? headOid : null
      notes.push({ author: text(record(item.author).login), body: text(item.body), resolved, ...(outdated ? { outdated: true } : {}),
        position: path && side && positive(line) ? { path, line, side, headOid, commitOid } : null })
    })
  })
  if (partial && notes.length === 0) return null
  return { notes, clipped, ...(partial ? { partial: true } : {}) }
}

export async function readGitHubReview(runner: GitCommandRunner, { host, project, number, url }: ReviewTarget): Promise<Summary> {
  const [owner, name] = project.split('/')
  let response: Record<string, unknown>
  try {
    // Use raw strings for identity fields. gh's typed fields also expand file
    // names and repository placeholders. Only the validated number is typed.
    const result = await runner.run('gh', ['api', 'graphql', '--hostname', host, '-f', 'query=' + query,
      '-f', 'owner=' + owner, '-f', 'name=' + name, '-F', 'number=' + number], {
      cwd: '/', timeoutMs: 12000, maxOutputBytes: 512 * 1024,
      env: { GH_HOST: host, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_REPO: undefined,
        GH_TOKEN: undefined, GITHUB_TOKEN: undefined, GH_ENTERPRISE_TOKEN: undefined, GITHUB_ENTERPRISE_TOKEN: undefined,
        GH_HTTP_UNIX_SOCKET: undefined, GH_DEBUG: undefined, GIT_DIR: undefined, GIT_WORK_TREE: undefined }
    })
    response = record(JSON.parse(result.stdout))
    // gh reports a partial GraphQL response with nonzero exit status.
    if (result.exitCode !== 0 && !(Array.isArray(response.errors) && response.errors.length)) throw new Error(invalid)
  } catch { throw new Error('Could not read this pull request. Check gh installation and login for this host, project access and the URL, then retry.') }
  const repository = record(record(response.data).repository)
  const pr = record(repository.pullRequest)
  if (repository.url !== 'https://' + host + '/' + project || pr.url !== url || pr.number !== number || !oid(pr.headRefOid)) throw new Error(invalid)
  return { url, title: text(pr.title), state: text(pr.state).toLowerCase(), author: text(record(pr.author).login),
    description: pr.body === '' ? '' : text(pr.body), sourceBranch: text(pr.headRefName), targetBranch: text(pr.baseRefName),
    headOid: pr.headRefOid, feedback: feedback(pr, Array.isArray(response.errors) && response.errors.length > 0) }
}
