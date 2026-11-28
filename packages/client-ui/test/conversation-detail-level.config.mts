import base from './conversation-history-grouping.config.mts'
import { defineConfig } from 'vitest/config'
import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
export default defineConfig({ ...base, cacheDir: '.cache/conversation-detail-level', plugins: [...base.plugins!, {
  name: 'detail-level-actual-source', enforce: 'pre', transform(source, file) {
    if (!file.includes('/packages/client-ui/src/')) return
    let loaded = source
    const mutant = process.env.AGENTMUX_DETAIL_LEVEL_MUTANT
    const edit: [string, string] | null = mutant === '1' && file.endsWith('/lib/conversation-detail-level.ts')
      ? ["native?.item.recordPurpose === 'system-event'", 'false']
      : mutant === 'lose-parked-protection' && file.endsWith('/components/ConversationView.tsx')
        ? ['    if (parkedDetail) return parkedDetail.keys\n', '']
        : mutant === 'requery-reading-selection' && file.endsWith('/components/ConversationDetailRecord.tsx')
          ? ['  protectAncestors(selection.focused)', '  reader.ownerDocument.defaultView?.getSelection()\n  protectAncestors(reader.ownerDocument.activeElement)']
        : mutant === 'rebuild-original-index' && file.endsWith('/components/ConversationView.tsx')
          ? [' : []), [showReading, layout.originalRecords])', ' : []))']
          : mutant === 'keep-old-original-index' && file.endsWith('/components/ConversationView.tsx')
            ? [' : []), [showReading, layout.originalRecords])', ' : []), [showReading])']
            : mutant === 'rescan-progress' && file.endsWith('/components/ConversationView.tsx')
              ? ['}, [showReading, describedRecords])', '})']
              : mutant === 'rescan-question-page' && file.endsWith('/components/ConversationView.tsx')
                ? [' : []), [showReading, page, sessionId, reading.executionHostId, questionAnswerContext])', ' : []))'] : null
    if (edit) {
      const [before, after] = edit
      assert.equal(source.split(before).length, 2); loaded = source.replace(before, after)
    }
    if (process.env.AGENTMUX_DETAIL_LOAD_LOG) appendFileSync(process.env.AGENTMUX_DETAIL_LOAD_LOG, JSON.stringify({
      file, originalSHA256: createHash('sha256').update(source).digest('hex'), loadedSHA256: createHash('sha256').update(loaded).digest('hex'), mutation: Boolean(edit) }) + '\n')
    if (edit) return { code: loaded, map: null }
  }
}], test: { ...base.test,
  include: ['packages/client-ui/test/conversation-detail-level.test.tsx'], passWithNoTests: false } })
