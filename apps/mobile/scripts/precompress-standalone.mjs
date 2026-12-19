// Only the immutable, content-named scripts and styles get alternate encodings.
// Keep paths, decoded bytes, manifest and the revalidated entry document unchanged.
import { deepStrictEqual } from 'node:assert'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { brotliCompressSync, brotliDecompressSync, constants, gzipSync, gunzipSync } from 'node:zlib'

const dist = join(import.meta.dirname, '../dist-web')
const release = JSON.parse(await readFile(join(dist, 'mobile-release.json'), 'utf8'))
const totals = { files: 0, raw: 0, gzip: 0, br: 0 }
for (const { path } of release.files) {
  if (!/^assets\/[\w.-]+\.(?:js|css)$/u.test(path)) continue
  const source = join(dist, path)
  const bytes = await readFile(source)
  const br = brotliCompressSync(bytes, { params: {
    [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
    [constants.BROTLI_PARAM_QUALITY]: 11
  } })
  const gzip = gzipSync(bytes, { level: 9 })
  deepStrictEqual(brotliDecompressSync(br), bytes)
  deepStrictEqual(gunzipSync(gzip), bytes)
  await writeFile(source + '.br', br, { flag: 'wx' })
  await writeFile(source + '.gz', gzip, { flag: 'wx' })
  totals.files++
  totals.raw += bytes.length
  totals.br += br.length
  totals.gzip += gzip.length
}
if (!totals.files) throw Error('Missing standalone JS and CSS')
console.log('Standalone static assets', totals)
