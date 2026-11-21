import { useMemo } from 'react'
import type { JSONContent } from '@tiptap/core'
import { ReadOnlyBlock } from './NoteBlockEditor'

export function RecallCardContent({ blocks }: { blocks: readonly JSONContent[] }) {
  const content = useMemo(() => ({ type: 'doc', content: [...blocks] }), [blocks])
  return <ReadOnlyBlock content={content} />
}
