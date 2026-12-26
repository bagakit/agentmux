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
  const env = { PATH: process.env.PATH, LANG: process.env.LANG, HOME: temp, TMPDIR: temp }
  function probe(mode) {
    const result = spawnSync(desktopRequire('electron'), [join(fixture,'main.cjs'),temp,app,evidence,mode],{env,encoding:'utf8',timeout:150000})
    if (result.error) throw result.error
    return result
  }
  const assets = join(app,'assets')
  const scripts = (await readdir(assets)).filter(file => file.endsWith('.js'))
  async function rejectMutation(needle, replacement, failure, mode = 'mutation') {
    const matches = []
    for (const file of scripts) {
      const path = join(assets, file), original = await readFile(path, 'utf8')
      if (typeof needle === 'string' ? original.includes(needle) : needle.test(original)) matches.push({path, original})
    }
    assert.equal(matches.length, 1, 'one compiled mutation target: ' + needle)
    const [{path, original}] = matches
    await writeFile(path, original.replace(needle, replacement))
    const result = probe(mode)
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, failure)
    console.log('Rejected:', failure.source)
    await writeFile(path, original)
  }
  await rejectMutation('.edgeLabel .label rect.background { opacity: 1; rx: 3px; }', '', /Connector ink must not cross the label/, 'edge-labels')
  await rejectMutation('name: "action.save-image", size: 14', 'name: "action.download", size: 14', /Save PNG needs its own image and arrow icon in the menu/)
  await rejectMutation(/previewMarkdownPng: \(request\) => setPng\(\{ \.\.\.request, style: exportStyle\(\) \}\)/, 'previewMarkdownPng: undefined', /Original Conversation table must offer copy and save/)
  await rejectMutation(/\.copy\(node\d*\.source\)/, '.copy("changed")', /Default copy preserves the selected Markdown source/)
  await rejectMutation('.map(spreadsheetCell)', '.slice(1).map(spreadsheetCell)', /Copy includes only the chosen table and preserves every cell/)
  await rejectMutation(/\w+\.prepareMarkdownPngCopy\(block\(\), signal\)/, 'Promise.resolve(async () => true)', /Rejected image write offers image retry/)
  await rejectMutation('fillText("AMUX",', 'fillText("",', /One AMUX signature per exported block/)
  await rejectMutation(/\.copy\((node\d*)\.source\)/, '.copy($1.kind === "code" ? "truncated" : $1.source)', /code copies only the original fence contents/)
  await rejectMutation(/\.copy\((node\d*)\.source\)/, '.copy($1.kind === "mermaid" ? "truncated" : $1.source)', /diagram copies only the original fence contents/)
  await rejectMutation('resolveConversationImageTemplate(appearance?.conversationImageTemplate)', '"aurora"', /Different templates change the exported pixels/, 'templates')
  await rejectMutation('{ ...request.style, template }', 'request.style', /Temporary template changes the displayed PNG/)
  await rejectMutation('image.src = appIconUrl(icon)', 'image.src = appIconUrl()', /Changing the App icon changes the signature/, 'templates')
  const current = probe('current')
  assert.equal(current.status,0,current.stderr)
  console.log('Restored candidate:',current.stdout.trim())
} finally { await rm(temp,{recursive:true,force:true}) }
