import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PROTOCOL_VERSION } from '@ctxmux/sdk'
import { expect, it } from 'vitest'
import ctxmuxArtifacts from '../src/ctxmux-artifact-contract.json' with { type: 'json' }
import { CTXMUX_VERSION } from '../src/ctxmux-run-adapter.js'
import { ctxmuxArtifactSource, ctxmuxManifestSha256, supportedCtxmuxArtifactPlatform } from '../src/runtime-paths.js'

const platforms = Object.keys(ctxmuxArtifacts.sources).sort()

it('declares bundled platforms and the protocol of the installed SDK', () => {
  expect(platforms.length).toBeGreaterThan(0)
  expect(platforms).toEqual(Object.keys(ctxmuxArtifacts.manifests).sort())
  expect(Number.isSafeInteger(ctxmuxArtifacts.protocol)).toBe(true)
  expect(ctxmuxArtifacts.protocol).toBeGreaterThan(0)
  expect(ctxmuxArtifacts.protocol).toBe(PROTOCOL_VERSION)
})

it.each(platforms)('binds the actual %s artifact through its production platform consumer', selected => {
  const bytes = readFileSync(fileURLToPath(new URL(`../vendor/ctxmux/${selected}/manifest.json`, import.meta.url)))
  const manifest = JSON.parse(bytes.toString())
  const { platform, architecture } = manifest.support
  expect(`${platform}-${architecture}`).toBe(selected)
  expect(supportedCtxmuxArtifactPlatform(platform, architecture)).toBe(selected)
  expect(ctxmuxManifestSha256(platform, architecture)).toBe(createHash('sha256').update(bytes).digest('hex'))
  expect(manifest.source.commit).toMatch(/^[0-9a-f]{40}$/)
  expect(ctxmuxArtifactSource(platform, architecture)).toEqual({ commit: manifest.source.commit, tree: manifest.source.tree })
  expect(CTXMUX_VERSION).toBe(manifest.product.version)
  expect(manifest.product.protocol).toBe(ctxmuxArtifacts.protocol)
  expect(manifest.sdk.protocol).toBe(ctxmuxArtifacts.protocol)
})
