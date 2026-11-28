import { defineConfig } from 'vitest/config'
import { relative, resolve } from 'node:path'
import original from './mote-initialization.config.mts'
import { transformMoteSettingsSource } from './mote-settings-save-mutations.mjs'
const root=resolve(import.meta.dirname,'../../..')
const nativeDraft = process.env.MOTE_SETTINGS_NATIVE === '1'
export default defineConfig({...original,resolve:{...original.resolve,alias:[
  {find:/^@agentmux\/terminal-semantics\/headless$/,replacement:resolve(root,'packages/terminal-semantics/dist/headless.js')},
  ...original.resolve.alias
]},plugins:[...(original.plugins??[]),{name:'original-settings-source',enforce:'pre',transform(source,id){
  const file = relative(root,id.split('?')[0]!)
  const code = nativeDraft && file.startsWith('apps/desktop/src/renderer/') && !file.endsWith('/api.ts')
    ? source.replaceAll('__AGENTMUX_WEB_PREVIEW__', 'false') : source
  const loaded = transformMoteSettingsSource(code,file,'vitest')
  return loaded===source?null:{code:loaded,map:null}
}}],test:{...original.test,include:process.env.MOTE_SETTINGS_REGRESSION?['packages/core/test/mote-dialogue.test.ts','apps/desktop/test/mote-main-rotation.test.tsx']:['packages/core/test/mote-preferences-placement.test.ts','apps/desktop/test/mote-settings-save.test.tsx',...(process.env.MOTE_SETTINGS_BINDING?['apps/desktop/test/mote-main-rotation.test.tsx']:[])],maxWorkers:1,fileParallelism:false,testTimeout:45000,passWithNoTests:false,...(process.env.MOTE_SETTINGS_REGRESSION?{testNamePattern:'actual original Files CAS preserves A and B main sources|independent actual CLI preferences save settles only its complete original binding|matching bind operation ID alone cannot certify'}:{}),...(process.env.MOTE_SETTINGS_BINDING?{testNamePattern:'a preference-only request with no placement'}:{}),...(nativeDraft?{include:['apps/desktop/test/mote-settings-save.test.tsx'],testNamePattern:'native Launcher'}:{})}})
