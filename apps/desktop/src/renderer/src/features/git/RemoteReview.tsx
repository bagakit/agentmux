import { useRef, useState } from 'react'
import { TextInput } from '@agentmux/client-ui/input'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { GitReviewResult } from '@agentmux/git/types'
import { gitBridge } from '../../lib/git-bridge'
import type { GitWorkbenchSurface } from '../../lib/workbench-tabs'

/** Read only on submit. A new URL or resource supersedes an older reply. */
export function RemoteReview({ surface }: { surface: GitWorkbenchSurface }) {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const [result, setResult] = useState<GitReviewResult | null>(null)
  const request = useRef(0)
  async function submit() {
    const lookup = gitBridge()
    if (!lookup.available) { setIssue(lookup.reason); return }
    const { workspaceId, scope: { hostId, workspacePath, repoPath } } = surface
    const token = ++request.current
    setBusy(true); setIssue('')
    try {
      const review = await lookup.bridge.review({ workspaceId, expectedResource: { hostId, workspacePath }, url: url.trim() })
      if (request.current !== token) return
      if (review.repoPath !== repoPath || review.hostId !== hostId || review.workspacePath !== workspacePath || review.url !== url.trim()) {
        throw new Error('The original repository or review changed. Check the URL and reopen the correct workspace.')
      }
      setResult(review)
    } catch (error) {
      if (request.current === token) setIssue(presentError(error))
    } finally {
      if (request.current === token) setBusy(false)
    }
  }
  return <details className="git-remote-review">
    <summary>Pull or merge request</summary>
    <form onSubmit={event => { event.preventDefault(); void submit() }}>
      <TextInput aria-label="Pull or merge request URL" placeholder="Paste a GitHub PR or GitLab MR URL" value={url}
        autoComplete="off" spellCheck={false} onChange={event => {
          request.current++; setUrl(event.target.value); setBusy(false); setIssue(''); setResult(null)
        }} />
      <Button type="submit" disabled={busy || !url.trim()}>{busy ? 'Reading…' : issue || result?.feedback === null || result?.feedback?.partial ? 'Retry' : result ? 'Refresh' : 'Read'}</Button>
    </form>
    {issue ? <p role="status">{issue}{result ? ' Showing the last confirmed read.' : ''}</p> : null}
    {result ? <ReviewBody review={result} /> : null}
  </details>
}

const reviewState = { approved: 'Approved', 'changes-requested': 'Changes requested', commented: 'Reviewed', dismissed: 'Dismissed' }

function ReviewBody({ review }: { review: GitReviewResult }) {
  const { feedback } = review
  return <section aria-label="Remote review">
    <strong>{review.title}</strong>
    <div>{review.state} · @{review.author} · <code>{review.sourceBranch} → {review.targetBranch}</code> · <code title={review.headOid}>{review.headOid.slice(0, 8)}</code></div>
    {review.description ? <details><summary>Description</summary><p>{review.description}</p></details> : null}
    {feedback ? <>
      <div className="git-remote-review__scope">First page · {feedback.notes.length} {feedback.notes.length === 1 ? 'item' : 'items'}{feedback.clipped ? ' · More may be available online' : ''}</div>
      {feedback.partial ? <p role="status">Some feedback could not be verified. Retry to check again.</p> : null}
      {feedback.notes.map(({ author, body, resolved, position, review: verdict, outdated }, index) => <article key={index}>
        <strong>@{author}</strong>{verdict ? ' · ' + reviewState[verdict] : null}{resolved !== null ? resolved ? ' · Resolved' : ' · Unresolved' : null}
        {outdated ? ' · Outdated' : null}
        {position ? <div><code>{position.path}:{position.line}</code> · {position.side === 'old' ? 'Old' : 'New'} side
          {position.headOid === null ? ' · Unknown revision' : position.headOid !== review.headOid ? ' · Different revision ' + position.headOid.slice(0, 8) : ''}</div> : null}
        {body ? <p>{body}</p> : null}
      </article>)}
    </> : <p role="status">Could not verify the discussion page. Retry to read feedback.</p>}
  </section>
}
