import base from './vitest.conversation-unified.config.mts'
import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { defineConfig } from 'vitest/config'
const changes: Record<string, [string, string]> = {
  'repeat-fresh-captured-read': ['await discover(ref, port, input.limit ?? 30)', 'await discover(ref, port)'],
  'discard-captured-opening-with-bad-row': ['const probe = opening ?? { page: await port.captured({ limit: 1 }) }',
    "if (opening && 'error' in opening) throw opening.error; const probe = opening ?? { page: await port.captured({ limit: 1 }) }"],
  'lose-captured-opening-error': ['position: { capturedBefore: null, unavailable: [failure] }', 'position: { capturedBefore: null }'],
  'lose-accepted-order': ['previousEventOrder: [...retainedUnits.keys()].reverse()', 'previousEventOrder: []'],
  'collapse-unavailable-history-pages': ['const pages = state.sourcePages', 'const pages = undefined as HistoryPages | undefined'],
  'lose-absent-page-source': ['const navigation = { older: older.length ? Math.min(...older) : null, newer: newer.length ? Math.max(...newer) : null }', `
    const combined = present.map(page => ({ count: (page.native?.count ?? 0) + (page.captured?.count ?? 0),
      earlier: page.native?.earlier || page.captured?.earlier, newer: page.native?.newer || page.captured?.newer }))
    const first = combined.findIndex(page => page.count), last = combined.length - 1 - [...combined].reverse().findIndex(page => page.count)
    return { older: combined[last]!.earlier ? last : adjacent(last + 1, 1), newer: combined[first]!.newer ? first : adjacent(first - 1, -1) }
  `],
  'delete-parked-view': ['return this.get(cursor.viewId, ref, cursor.scope).scope', 'const view = this.get(cursor.viewId, ref, cursor.scope); this.views.delete(view.id); return view.scope'],
  'lose-newer-position': ["newer: complete ? historyCursor(navigation.newer, 'newer') : null", 'newer: null'],
  'omit-evicted-peer-on-shared-page': ["if (captured == null && native != null) captured = returnPage('captured', opposite, native)", 'void captured'],
  'reject-newer-preservation': ['state.pageIndex === undefined || state.batch || state.anchor', 'state.pageIndex === undefined || state.direction || state.batch || state.anchor'],
  'discard-retained-latest': ['if (view.retainLatest && !snapshot.anchor', 'if (false && view.retainLatest && !snapshot.anchor'],
  'read-retained-newer-from-source': ['if (retained) {\n          reusedLatest = true', 'if (false && retained) {\n          reusedLatest = true'],
  'follow-anchored-view': ["if (mode === 'changes' && view.anchor)", "if (false && mode === 'changes' && view.anchor)"],
  'block-partial-visited-page': ['if (nativeChanged || capturedChanged) return fail', "if (nativeChanged || capturedChanged || unavailable('native') || unavailable('captured')) return fail"],
  'accept-altered-visited-record': ['membership: hash(JSON.stringify(native.map(row => [row.id, row.revision])))', 'membership: hash(JSON.stringify(native.map(row => row.id)))'],
  'block-partial-live-span': ['return { rows, batch: { index: 0, offset: 0, after: {}, coverage', `
    const failed = coverage.find(source => source.current === 'unavailable')
    if (failed) throw Error(failed.gaps[0]?.message)
    return { rows, batch: { index: 0, offset: 0, after: {}, coverage`],
  'forget-retired-live-position': ['page.records.filter(record => record.sequence === record.firstSequence)', 'page.records.filter(record => record.item !== null && record.sequence === record.firstSequence)'],
  'accept-altered-live-record': ['!record || liveNativeRevision(record) !== revision', '!record'],
  'sweep-through-late-native-version': ['native: { ...receipt, members }', 'native: { ...receipt, through: nativeRange.through, members }'],
  'ignore-retained-head-version': ['!sizes.has(row.id) || records.get(row.id)?.revision !== row.revision', '!sizes.has(row.id)']
}
export default defineConfig({ ...base, cacheDir: '.cache/conversation-window-navigation', plugins: [...base.plugins ?? [], {
  name: 'navigation-source-mutations', enforce: 'pre', transform(source, id) {
    const mutation = process.env.AGENTMUX_NAVIGATION_MUTATION
    if (!id.endsWith('/packages/core/src/conversation-reader.ts')) return
    const change = mutation ? changes[mutation] : undefined
    if (mutation && (!change || source.split(change[0]).length !== 2)) throw Error('Missing unique navigation mutation anchor: ' + mutation)
    const code = change ? source.replace(...change) : source, sha = (value: string) => createHash('sha256').update(value).digest('hex')
    if (process.env.AGENTMUX_NAVIGATION_LOADED) appendFileSync(process.env.AGENTMUX_NAVIGATION_LOADED,
      JSON.stringify({ path: 'packages/core/src/conversation-reader.ts', mutation, originalSHA256: sha(source), sha256: sha(code) }) + '\n')
    return code === source ? undefined : { code, map: null }
  }
}], test: { ...base.test, include: ['packages/core/test/conversation-window-navigation.test.ts', 'packages/core/test/conversation-window-live-history.test.ts',
  'packages/core/test/conversation-window-captured-versions.test.ts',
  'packages/core/test/conversation-window-preservation.test.ts'], passWithNoTests: false, testTimeout: 30000 } })
