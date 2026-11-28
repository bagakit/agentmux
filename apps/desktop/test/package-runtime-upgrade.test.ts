import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
import { expect, it } from 'vitest'

it('reports the actual UI and Native results independently to the product caller', async () => {
  const { reportInstallTransaction } = await import('../scripts/package-macos.mjs')
  const chunks: string[] = []
  const original = process.stdout.write
  process.stdout.write = ((chunk: string | Uint8Array) => { chunks.push(String(chunk)); return true }) as typeof process.stdout.write
  try {
    reportInstallTransaction({ intent: 'ui-only', ui: { status: 'committed', path: _hygiene_fixturePath("private/candidate.app") },
      native: { status: 'deferred', reason: 'Original Runtime retained' } })
    expect(chunks).toHaveLength(2)
    const result = JSON.parse(chunks[0]!.trim().slice('install_transaction='.length))
    expect(result).toEqual({ intent: 'ui-only', ui: { status: 'committed', path: _hygiene_fixturePath("private/candidate.app") },
      native: { status: 'deferred', reason: 'Original Runtime retained' } })
    expect(chunks[1]).toContain('Native update deferred: Original Runtime retained')
    expect(() => reportInstallTransaction({ ui: { status: 'committed' } })).toThrow('both component outcomes')
  } finally { process.stdout.write = original }
})
