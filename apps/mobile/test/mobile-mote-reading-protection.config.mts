import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { defineConfig } from 'vitest/config'
import base from './mobile-mote-default-entry.config.mts'

const variants: Record<string, { file: string; before: string; after: string }> = {
  'trim-during-prefetch': { file: '/src/conversation/use-mobile-reading-gesture.ts',
    before: 'const preserveCurrent = !allowWindowShift', after: 'const preserveCurrent = false' },
  'trim-newer-prefetch': { file: '/src/conversation/use-mobile-reading-gesture.ts',
    before: 'const preserveCurrent = !allowWindowShift', after: "const preserveCurrent = direction === 'earlier' && !allowWindowShift" },
  'empty-opening-as-settled': { file: '/src/conversation/MobileConversationSurface.tsx', before: 'conversationAwaitingFirstContent(reading.frame)', after: 'false' },
  'retry-answers-as-primary': { file: '/src/conversation/use-hosted-conversation.ts', before: 'retryAnswers?.({ afterActivation })', after: 'retryAnswers && view.retry({ afterActivation })' },
  'retry-cursor-as-latest': { file: '/src/conversation/use-hosted-conversation.ts', before: 'retryView?.({ afterActivation })', after: 'retryView && view.refresh({ afterActivation })' },
  'return-as-fresh-latest': { file: '/src/conversation/MobileConversationSurface.tsx', before: 'void reading.returnToLatest()', after: 'void reading.refresh()' },
  'gesture-only-on-click': { file: '/src/conversation/use-mobile-reading-gesture.ts', before: 'ahead.request(direction, { force: true, allowWindowShift: atEdge })', after: 'ahead.cancel()' },
  'main-observation': { file: '/src/conversation/mote-main-input.ts', before: 'return observedMobileMoteMain(snapshot, target, agentSessionId) ?? (previous && target &&',
    after: 'return observedMobileMoteMain(snapshot, target, agentSessionId) ?? (false && previous && target &&' },
  'main-cold-role': { file: '/src/conversation/MobileConversationSurface.tsx', before: 'moteTarget && !moteMain ?', after: 'false && moteTarget && !moteMain ?' },
  'main-handoff': { file: '/src/conversation/use-mobile-prompt-controller.ts', before: 'if (!originalBody && !moteDirectAgent && moteMainIssue &&', after: 'if (false && !originalBody && !moteDirectAgent && moteMainIssue &&' },
  'direct-member': { file: '/src/conversation/MobileConversationSurface.tsx', before: 'const moteMain = moteDirectAgent ? undefined : retainMobileMoteMain', after: 'const moteMain = false ? undefined : retainMobileMoteMain' },
  'share-parked-view': { file: '/test/conversation-reading-fixture.ts', before: 'input.background && input.retainLatest ?', after: 'false ?' },
  'reader-owner': { file: '/src/conversation/use-mobile-conversation-reading.tsx', before: 'key={value.key} owner={value}', after: 'key={value.key + String(value === owner)} owner={value}' },
  'reader-position': { file: '/src/conversation/use-mobile-conversation-reading.tsx', before: 'owner.scrollTop ?? 0', after: '0' },
  'reader-follow': { file: '/src/conversation/use-mobile-conversation-reading.tsx', before: 'const reading = owner.reading ?? emptyReading', after: 'owner.follow.current = initFollowState(); const reading = owner.reading ?? emptyReading' }
}
const name = process.env.AGENTMUX_MOBILE_READING_MUTATION
if (name && !variants[name]) throw Error('Unknown Mobile reading protection mutation')
export default defineConfig({ ...base, plugins: [...base.plugins ?? [], { name: 'loaded-mobile-reading-protection', enforce: 'pre', transform(source, id) {
  const mutation = name && variants[name]
  const file = id.split('?')[0]!
  if (!file.includes('/apps/mobile/src/conversation/') && !file.endsWith('/apps/mobile/test/conversation-reading-fixture.ts') || !/\.(?:ts|tsx)$/u.test(file)) return
  if (mutation && file.endsWith(mutation.file) && source.split(mutation.before).length !== 2) throw Error('Loaded protection mutation marker changed: ' + name)
  const changed = mutation && file.endsWith(mutation.file) ? source.replace(mutation.before, mutation.after) : source
  const trace = process.env.AGENTMUX_MOBILE_READING_TRACE
  if (name && !trace) throw Error('Loaded mutation trace is required')
  const marker = { name: name ?? 'baseline', file, applied: changed !== source,
    originalSha256: createHash('sha256').update(source).digest('hex'), loadedSha256: createHash('sha256').update(changed).digest('hex') }
  if (trace) appendFileSync(trace, JSON.stringify({ phase: 'loaded', ...marker }) + '\n')
  return { code: changed + '\n;globalThis.__mobileReadingProtectionEvaluated ??= []; globalThis.__mobileReadingProtectionEvaluated.push(' + JSON.stringify(marker) + ');\n', map: null }
} }], test: { ...base.test, include: ['apps/mobile/test/mobile-mote-reading-protection.test.tsx'] } })
