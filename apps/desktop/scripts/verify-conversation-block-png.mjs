import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, mkdir, rm, symlink, readFile, writeFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { aliases, root, desktopRequire } from './fixtures/conversation-style-entry/environment.mjs'
const fixture = join(import.meta.dirname, 'fixtures/conversation-block-png')
const evidence = resolve(process.env.AGENTMUX_PNG_EVIDENCE ?? join(root, '.local/conversation-block-png'))
const temp = await mkdtemp(join(tmpdir(), 'amux-block-png-'))
const { build } = await import(pathToFileURL(desktopRequire.resolve('vite')).href)
const esbuild = createRequire(desktopRequire.resolve('vite/package.json'))('esbuild')
try {
  await mkdir(evidence, {recursive:true})
  await esbuild.build({ entryPoints:[join(fixture,'native.ts')], bundle:true, platform:'node', format:'cjs', external:['electron'], outfile: join(temp,'native.cjs'), logLevel:'error' })
  await mkdir(join(temp, 'node_modules'))
  await symlink(join(root, 'apps/desktop/node_modules/electron'), join(temp,'node_modules/electron'))
  const app = join(temp,'ui')
  await build({configFile:false, root:fixture, base:'./', logLevel:'error', esbuild:{jsx:'automatic'}, worker:{format:'es'},
    define:{'process.env.NODE_ENV':'"production"', __AGENTMUX_WEB_PREVIEW__:'false'}, resolve:{alias:aliases},
    plugins:[{name:'private-native-ports',enforce:'pre',resolveId(id, importer) {
      if (!importer || !id.startsWith('.')) return
      const path = resolve(importer.split('/').slice(0,-1).join('/'),id).replace(/\.(tsx?|js)$/,'')
      if (path === join(root,'apps/desktop/src/renderer/src/lib/api')) return join(fixture,'api.ts')

    }}],build:{outDir:app, emptyOutDir:true,minify:false,rollupOptions:{input:{app:join(fixture,'index.html'),engine:join(fixture,'engine.html')}}}})
  const env = {...process.env}; delete env.ELECTRON_RUN_AS_NODE; delete env.ELECTRON_RENDERER_URL
  function probe(mode) {
    const result = spawnSync(desktopRequire('electron'), [join(fixture,'main.cjs'),temp,app,evidence,mode],{env,encoding:'utf8',timeout:150000})
    if (result.error) throw result.error
    return result
  }
  const assets = join(app,'assets'), entry = (await readdir(assets)).find(file => /^app-.*\.js$/.test(file))
  const path = join(assets,entry), original = await readFile(path,'utf8'), handoff = 'previewMarkdownPng: setPng'
  assert.equal(original.split(handoff).length,2,'one compiled Desktop PNG handoff')
  await writeFile(path,original.replace(handoff,'previewMarkdownPng: undefined'))
  const old = probe('old-path')
  assert.equal(old.status,1,old.stderr)
  assert.match(old.stderr,/Original Conversation table must offer Export as PNG/)
  await writeFile(path,original)
  const current = probe('current')
  assert.equal(current.status,0,current.stderr)
  console.log('Old Desktop path failed the shared block-entry assertion. Restored candidate:',current.stdout.trim())
} finally { await rm(temp,{recursive:true,force:true}) }
