# @agentmux/diagnostic-evidence

Run bounded queries against an existing evidence source. This portable TypeScript package has no runtime dependencies. A service supplies a typed reader and shares a single query instance across requests.

```ts
import { DiagnosticEvidenceQuery, type DiagnosticEvidenceReader }
  from '@agentmux/diagnostic-evidence'

type Target = { domain: 'jobs', jobId: string }
type Data = { stage: string }
const query = new DiagnosticEvidenceQuery()

export function inspectJob(reader: DiagnosticEvidenceReader<Target, Data>, jobId: string) {
  return query.inspect({ domain: 'jobs', jobId }, reader, {
    budget: { maxDepth: 0 }
  })
}
```

Implement `reader.read(target, { signal, maxBytes })` against the original store. The reader controls access, safe projection and retention. Return the original record reference when available. Without a record, keep `recordRef` null. Supply `related` and `relations` only when the source supports those links.

Check the report's `completeness` and `issues` alongside `reads`. Cancellation ends the observation. An unresolved read keeps its in-flight slot until the underlying operation settles. The package neither stores records nor starts sampling. See the [public exports](package.json) for the installed declarations.
