import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import original from './vitest.conversation-resilience.config.mts'
import { conversationSourceAliases } from '../../../vitest.config.ts'

const root = resolve(import.meta.dirname, '../../..')
const fragmentEncoding = "Buffer.from(JSON.stringify('kind' in unit ? { ...unit.group, read: undefined } : unit))"
const mutations: Record<string, [string, string]> = {
  'repeat-prefix': ['Buffer.byteLength(JSON.stringify(result(index, offset, []))) + itemsBytes + entrySize',
    'Buffer.byteLength(JSON.stringify(result(index, offset, items))) + entrySize'],
  'repeat-entry-size': ['itemsBytes += entrySize;', 'itemsBytes += entryBytes(entry);'],
  'eager-fragment-work': ['let itemsBytes = 0',
    'for (const unit of units) observedFragmentHash(observedFragmentBuffer(Buffer.from(JSON.stringify(unit))));\n    let itemsBytes = 0'],
  'reserialize-fragment-trials': ['headerBytes + 4 * Math.ceil(length / 3)',
    "entryBytes({ ...fragment, dataBase64: buffer.subarray(offset, offset + length).toString('base64') })"],
  'rehash-fragment-replay': ['wireDigests.get(unit) ?? hash(buffer)', 'hash(buffer)'],
  'reencode-each-fragment': [`pending?.bytes ?? ${fragmentEncoding}`, fragmentEncoding]
}
export default defineConfig({ ...original, cacheDir: '.cache/conversation-page-budget',
  resolve: { ...original.resolve, alias: { ...original.resolve.alias, ...conversationSourceAliases } }, plugins: [...original.plugins ?? [], {
  name: 'original-reader-page-budget-work', enforce: 'pre', transform(source, id) {
    const path = relative(root, id.split('?')[0]!)
    if (path !== 'packages/core/src/conversation-reader.ts') return
    let code = source
    const mutation = process.env.AGENTMUX_PAGE_BUDGET_MUTATION
    if (mutation) {
      const change = mutations[mutation]
      if (!change || code.split(change[0]).length !== 2) throw Error('Missing unique actual page budget mutation: ' + mutation)
      code = code.replace(...change)
    }
    const trials = 'JSON.stringify(result('
    if (code.split(trials).length !== 4) throw Error('Expected all three original Reader trial encodings')
    code = code.replaceAll(trials, 'observedBudgetStringify(false, result(')
    const counters = [
      ['if (Buffer.byteLength(JSON.stringify(page)) > budgetBytes',
        'if (Buffer.byteLength(observedBudgetStringify(true, page)) > budgetBytes'],
      ['Buffer.byteLength(JSON.stringify(entry))', 'observedWireEntryBytes(entry)'],
      [fragmentEncoding, `observedFragmentBuffer(${fragmentEncoding})`],
      ['hash(buffer)', 'observedFragmentHash(buffer)']
    ] as const
    for (const [target, observation] of counters) {
      if (code.split(target).length !== 2) throw Error('Missing unique original Reader budget check: ' + target)
      code = code.replace(target, observation)
    }
    const measureEntry = 'const entryBytes = (entry: ConversationUnitEntry) => {'
    if (code.split(measureEntry).length !== 2) throw Error('Missing unique original entry accounting')
    code = code.replace(measureEntry, measureEntry + '\n      observeBudgetEntry(entry)')
    code = `function observedBudgetStringify(final: boolean, value: { items: readonly ConversationUnitEntry[] }) {
      const probe = Reflect.get(globalThis, '__amuxPageBudgetCost')
      if (probe) {
        if (final) {
          probe.finalEntries += value.items.length; probe.finalChecks++
          probe.finalWholeEntries += value.items.filter(entry => entry.kind === 'item').length
        }
        else { probe.trialEntries += value.items.length; probe.trials++ }
      }
      return JSON.stringify(value)
    }
    function observeBudgetEntry(entry: ConversationUnitEntry) {
      const probe = Reflect.get(globalThis, '__amuxPageBudgetCost')
      if (probe && entry.kind === 'item') probe.wholeMeasurements++
    }
    function observedWireEntryBytes(entry: ConversationUnitEntry) {
      const probe = Reflect.get(globalThis, '__amuxPageBudgetCost')
      if (probe) {
        if (entry.kind === 'item') probe.wholeSerializations++
        else if (entry.kind === 'fragment' && entry.dataBase64.length) probe.fragmentPayloadMeasurements++
      }
      return Buffer.byteLength(JSON.stringify(entry))
    }
    function observedFragmentBuffer(buffer: Buffer) {
      const probe = Reflect.get(globalThis, '__amuxPageBudgetCost')
      if (probe) probe.fragmentBuffers++
      return buffer
    }
    function observedFragmentHash(buffer: Buffer) {
      const probe = Reflect.get(globalThis, '__amuxPageBudgetCost')
      if (probe) probe.fragmentDigests++
      return hash(buffer)
    }\n` + code
    if (process.env.AGENTMUX_PAGE_BUDGET_LOADED) {
      const hash = (value: string) => createHash('sha256').update(value).digest('hex')
      appendFileSync(process.env.AGENTMUX_PAGE_BUDGET_LOADED, JSON.stringify({ path,
        originalSHA256: hash(source), loadedSHA256: hash(code), mutation: mutation ?? null }) + '\n')
    }
    return { code, map: null }
  }
}], test: { ...original.test, include: ['packages/core/test/conversation-page-budget.test.ts'], passWithNoTests: false, fileParallelism: false } })
