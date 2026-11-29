import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { GitLinesInput, GitLinesResult, GitReviewResult } from '@agentmux/git/types'
import { gitBridge } from '../../lib/git-bridge'

type Preview = {
  index: number
  trigger: HTMLButtonElement
  scrollTop: number
  input: GitLinesInput
  result?: GitLinesResult
  issue?: string
}

/** Only an explicit click reads a file. Keep at most one preview in a review. */
export function useReviewLines(workspaceId: string, review: GitReviewResult) {
  const [current, setCurrent] = useState<Preview | null>(null)
  async function open(index: number, trigger: HTMLButtonElement, input: GitLinesInput) {
    const loading = { index, trigger, input, scrollTop: trigger.closest('details')!.scrollTop }
    setCurrent(loading)
    try {
      const lookup = gitBridge()
      if (!lookup.available) throw new Error(lookup.reason)
      const { hostId, workspacePath } = review
      const result = await lookup.bridge.lines({ workspaceId, expectedResource: { hostId, workspacePath }, input })
      if (result.hostId !== hostId || result.workspacePath !== workspacePath || result.input.repoPath !== input.repoPath ||
          result.input.url !== input.url || result.input.commitOid !== input.commitOid ||
          result.input.path !== input.path || result.input.line !== input.line) {
        throw new Error('The returned file belongs to another revision or location.')
      }
      setCurrent(value => value === loading ? { ...loading, result } : value)
    } catch (error) {
      setCurrent(value => value === loading ? { ...loading, issue: presentError(error) } : value)
    }
  }
  function close() {
    if (!current) return
    current.trigger.focus({ preventScroll: true })
    current.trigger.closest('details')!.scrollTop = current.scrollTop
    setCurrent(null)
  }
  return { current, open, close }
}

export function ReviewLines({ preview, close }: { preview: Preview; close: () => void }) {
  const panel = useRef<HTMLDivElement>(null)
  const { trigger, scrollTop, input, result, issue } = preview
  useLayoutEffect(() => {
    const reader = trigger.closest('details')!
    if (trigger.ownerDocument.activeElement !== trigger || !reader.open || reader.scrollTop !== scrollTop || !result && !issue) return
    const bottom = panel.current!.getBoundingClientRect().bottom
    reader.scrollTop += Math.max(0, bottom - reader.getBoundingClientRect().bottom + 8)
  }, [issue, result, scrollTop, trigger])
  return <div className="git-review-lines" ref={panel} role="region" aria-label="File at reviewed revision">
    {result ? <pre tabIndex={0}>{result.lines.map((text, i) => {
      const line = result.firstLine + i
      return <span key={line} aria-current={line === input.line ? 'location' : undefined}><span>{line}</span>{text}</span>
    })}</pre> : <p role="status">{issue || 'Reading revision…'}</p>}
    <Button onClick={close}>Back to comment</Button>
  </div>
}
