import { useMemo } from 'react'
import type { JSONContent } from '@tiptap/core'
import { recallMessageMarkdown } from '../lib/recall-card-markdown'
import { ReadOnlyBlock } from './NoteBlockEditor'

export function RecallCardContent({ blocks }: { blocks: readonly JSONContent[] }) {
  const content = useMemo(() => {
    const reading = blocks.length === 1 && blocks[0] ? recallMessageMarkdown(blocks[0]) : null
    return reading?.content ?? { type: 'doc', content: [...blocks] }
  }, [blocks])
  return <ReadOnlyBlock content={content} />
}
