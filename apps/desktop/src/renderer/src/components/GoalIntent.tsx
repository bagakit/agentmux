import { goalText } from '../lib/goal-text'
import { Button } from '@agentmux/client-ui/components/Button'
import { AgentMarkdown } from '@agentmux/client-ui/components/AgentMarkdown'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'

/**
 * The person's own words, read as rendered Markdown. Long text is clamped to `lines` until
 * shown in full; Edit switches to the original text editor, which stays open while a draft
 * is unsaved.
 */
export function GoalIntent({ text, lines, editor, editing, onEditingChange, expanded, onExpand }: { expanded: boolean; onExpand(value: boolean): void; text: string; lines: number; editor: ReactNode; editing: boolean; onEditingChange(editing: boolean): void }) {
  const [overflows, setOverflows] = useState(false)
  const reading = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = reading.current
    if (!node) return
    const measure = () => setOverflows(node.scrollHeight > node.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [text, editing, expanded])
  if (editing) return <div className="goals-intent__editor">{editor}<div className="goals-intent__actions"><Button type="button" onClick={() => onEditingChange(false)}>{goalText('Done', '完成')}</Button></div></div>
  if (!text.trim()) return <div className="goals-intent__empty"><span className="goals-caption">{goalText('No description yet.', '暂无目标说明。')}</span><Button type="button" onClick={() => onEditingChange(true)}>{goalText('Describe the outcome', '描述预期成果')}</Button></div>
  return <div className="goals-intent">
    <div ref={reading} className={`goals-intent__reading${expanded ? '' : ' goals-intent__reading--clamped'}`} style={{ '--goals-intent-lines': lines } as React.CSSProperties} data-goal-intent-clamped={!expanded && overflows ? '' : undefined}>
      <AgentMarkdown content={text} className="goals-intent__prose" readOnly />
    </div>
    <div className="goals-intent__actions">
      {overflows || expanded ? <Button type="button" aria-expanded={expanded} onClick={() => onExpand(!expanded)}>{expanded ? goalText('Show less', '收起') : goalText('Show all', '展开全文')}</Button> : null}
      <Button type="button" aria-label={goalText('Edit goal description', '编辑目标说明')} onClick={() => onEditingChange(true)}>{goalText('Edit', '编辑')}</Button>
    </div>
  </div>
}
