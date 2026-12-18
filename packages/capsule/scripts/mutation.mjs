import { runIsolatedCapsuleMutations } from './isolated-mutation.mjs'
const mutations = [
  {
    name: 'stable loopback origin',
    needle: "this.server.listen(this.record.port, '127.0.0.1')",
    replacement: "this.server.listen(0, '127.0.0.1')",
    test: 'real process death',
  },
  {
    name: 'loaded HTTP instance provenance',
    needle: "res.setHeader('X-AgentMux-Capsule-Instance', this.instanceId)",
    replacement: "res.setHeader('X-AgentMux-Capsule-Instance', 'foreign-instance')",
    test: 'actual successful HTTP responses',
  },
]
await runIsolatedCapsuleMutations('src/http.ts', 'test/owner.node-test.mjs', mutations)

if (process.platform === 'darwin') {
  await runIsolatedCapsuleMutations('src/managed-clones.ts', 'test/managed-clones.node-test.mjs', [
    {
      name: 'restore full writes on each managed update',
      needle: 'paths.set(name, clone)',
      replacement: 'paths.delete(name)',
      test: 'managed disk budget across 35',
      assertion: 'only the changed page is written',
    },
    {
      name: 'replace shared blocks with a full private copy',
      needle: "['-cn', ...originals, directory]",
      replacement: "['-n', ...originals, directory]",
      test: 'managed disk budget across 1',
      assertion: 'shared assets must have no private data blocks',
    },
    {
      name: 'leave scratch copies in published content',
      needle: 'if (directory) await rm(directory, { recursive: true })',
      replacement: 'void directory',
      test: 'managed disk budget across 1',
      assertion: 'scratch entries must be reclaimed',
    },
    {
      name: 'accept a same-length asset without comparing its bytes',
      needle: '!source.subarray(0, length).equals(candidate.subarray(0, length))',
      replacement: 'false',
      test: 'same-length replacement',
      assertion: 'last unequal byte must come from the new source',
    },
    {
      name: 'admit wider access from the previous version',
      needle: '(info.mode & 0o7777n) !== 0o600n',
      replacement: 'false',
      test: 'untrusted previous paths',
      assertion: 'wider permissions must not be inherited',
    },
  ])
}
