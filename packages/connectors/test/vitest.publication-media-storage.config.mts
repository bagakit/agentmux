import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import isolation from './vitest.publication-isolation.config.mts'

const root = resolve(import.meta.dirname, '../../..')
const file = 'packages/connectors/src/publication-store.ts'
const mutation = process.env.PUBLICATION_MEDIA_MUTATION
const mutations = {
  tail: ["AND state NOT IN ('cancelled','superseded') ORDER BY fragment_ordinal", 'ORDER BY fragment_ordinal'],
  pending: ["prior.state === 'pending' && prior.sourceRevision === revision", 'false'],
  recover: ["o.sourceRevision === revision && o.state !== 'cancelled' && o.state !== 'superseded'", 'o.sourceRevision === revision'],
  decision: ['WHERE ? AND (reason IS NOT excluded.reason OR decision_json IS NOT excluded.decision_json)', 'WHERE ?'],
  authority: ["original.uploads?.at(-1)?.state === 'unknown' && this.currentMedia(original)", "original.uploads?.at(-1)?.state === 'unknown'"],
  prefix: ['prior.fragment.count <= unchangedMedia', 'false'],
  proof: ["digest({ kind: 'sequence', parts: prefix.map(value => value.payload) }) === operation.sourceRevision", 'false'],
  retained: ['retainedUploads = prior.uploads', 'retainedUploads = undefined'],
  replay: ['return [...prefix, ...frozen]', 'return frozen'],
  frozen: [`const frozen = this.database.prepare(\`SELECT operation_json,state FROM connector_publication_operation WHERE ordinal IN (
      SELECT (SELECT original.ordinal FROM connector_publication_operation original
        WHERE original.projection_id=? AND original.fragment_ordinal=slots.fragment_ordinal AND original.source_revision=?
          AND json_extract(original.operation_json,'$.effect')='upsert' ORDER BY original.ordinal DESC LIMIT 1)
      FROM (SELECT DISTINCT fragment_ordinal FROM connector_publication_operation WHERE projection_id=?) slots
    ) ORDER BY fragment_ordinal\`).all(operation.projectionId, operation.sourceRevision, operation.projectionId).map(row => this.read(row)!)`,
    `const history = this.database.prepare("SELECT operation_json,state FROM connector_publication_operation WHERE projection_id=? AND source_revision=? ORDER BY fragment_ordinal,ordinal")
            .all(operation.projectionId, operation.sourceRevision).map(row => this.read(row)!).filter(value => value.effect === 'upsert')
          const frozen = [...new Map(history.map(value => [value.fragment.ordinal, value])).values()]`],
} as const
const compare = process.env.PUBLICATION_MEDIA_COMPARE
if (mutation && !Object.hasOwn(mutations, mutation)) throw Error('Unknown publication media mutation')
if (compare && (mutation || !['head', 'candidate'].includes(compare))) throw Error('Invalid comparison')

export default defineConfig({
  ...isolation,
  cacheDir: resolve(root, '.cache/publication-media-storage'),
  plugins: [...(compare ? isolation.plugins! : []), {
    name: 'publication-media-storage-candidate',
    enforce: 'pre',
    transform(source, id) {
      if (id.split('?')[0] !== resolve(root, file)) return
      if (compare === 'head') return execFileSync('git', ['show', `HEAD:${file}`], { cwd: root, encoding: 'utf8' })
      if (!mutation) return
      const [before, after] = mutations[mutation as keyof typeof mutations]
      if (source.split(before).length !== 2) throw Error('Mutation must match one publication owner')
      return `console.info('MEDIA_MUTATION_LOADED_${mutation}')\n${source.replace(before, after)}`
    },
  }],
  test: { ...isolation.test, include: compare
    ? ['packages/connectors/test/{recorded-image-publication-consumer,recorded-file-publication-consumer,publication-reply-metadata-consumer,publication-source-retry-consumer,native-content-eligibility-consumer}.test.ts']
    : ['packages/connectors/test/publication-media-storage.test.ts', 'packages/connectors/test/publication-reopened-media.test.ts'] },
})
