import { fixturePath as _reshape_fixturePath } from "../../../test/fixture-values.mjs"
// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GRAPHITE_THEME, mountThemeRuntime, previewTheme } from '@agentmux/client-ui/theme'
import { semanticIconHref, type SemanticIconName } from '@agentmux/client-ui/icons'
import { TestWorkbenchTabMenu } from './helpers/workbench-tab-menu'
import { FileTreeContextMenu } from '../src/renderer/src/components/file-tree/FileTreeContextMenu'
import { WorkspaceRowContextMenu } from '../src/renderer/src/components/WorkspaceRowContextMenu'
import { revealInFileManagerLabel } from '../src/renderer/src/lib/host-platform'
import { composerDOM } from './helpers/composer-dom-fixture'
const dom=composerDOM();let cleanup:()=>void
beforeEach(()=>{cleanup=mountThemeRuntime(window)})
afterEach(()=>cleanup())
async function open(){await act(async()=>dom.container.querySelector('button')!.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:160,clientY:120})));expect(document.querySelector('[role="menu"]'),'actual Radix portal opened').not.toBeNull()}
function item(label:string){const found=[...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(n=>n.querySelector('span')?.textContent===label);expect(found,`actual nonempty item ${label}`).not.toBeUndefined();return found!}
function drawing(label:string,name:SemanticIconName){const svg=item(label).querySelector('svg')!,href=semanticIconHref(name);expect(svg.querySelector('use')?.getAttribute('href')).toBe(href);expect(svg.getAttribute('width')).toBe('14');expect(document.getElementById(href.slice(1))?.children.length).toBeGreaterThan(0);return svg}
async function custom(names:SemanticIconName[]){const theme=structuredClone(GRAPHITE_THEME);theme.id='custom.context-menus';theme.name='Context menu shapes';theme.icons=Object.fromEntries(names.map(name=>[name,{kind:'paths',paths:[{d:'M4 4H20V20H4Z'}]}]));await act(async()=>{expect(previewTheme(theme).applied).toBe(true)})}
it('the actual tab portal consumes independent copy meanings, keeps disabled actions and executes the original relative-path callback',async()=>{
 const write=vi.fn(async(_text:string)=>{}),close=vi.fn(),rename=vi.fn()
 await dom.render(<TestWorkbenchTabMenu canCloseOthers={false} canCloseLeft={false} canCloseRight canMoveToNewGroup tabId="original-tab" onOpenWindow={()=>{}} copyableAgentSessionId="original-agent" fileActions={{path:'src/main.ts',absolutePath:()=>_reshape_fixturePath("project/src/main.ts"),home:_reshape_fixturePath("home/user"),revealLabel:'Reveal original file',onReveal:async()=>{},copyPathsAsAbsolute:true}} writeClipboardText={write} onRenameTab={rename} onClose={close} onCloseOthers={()=>{}} onCloseLeft={()=>{}} onCloseRight={()=>{}} onMoveToNewGroup={()=>{}} regionCount={2} onArrange={()=>{}} displayTargets={[]} bindingPending={false} onDisplayBindingChange={()=>{}}><button>Original file Tab</button></TestWorkbenchTabMenu>)
 await open();drawing('Copy Agent Link','action.copy-address');drawing('Copy Tab Link','action.copy-address');drawing('Copy Path','action.copy');drawing('Reveal original file','action.reveal-file');drawing('Open original Tab in window','action.open-external');const relative=drawing('Copy Relative Path','action.copy-relative-path');drawing('Close','action.close');expect(item('Close Others').getAttribute('data-disabled')).toBe('')
 await custom(['action.copy-relative-path','action.copy-address']);expect(item('Copy Relative Path').querySelector('svg')).toBe(relative);expect(document.getElementById(semanticIconHref('action.copy-relative-path').slice(1))?.querySelector('path')?.getAttribute('d')).toBe('M4 4H20V20H4Z');expect(close).not.toHaveBeenCalled();expect(rename).not.toHaveBeenCalled()
 await act(async()=>item('Copy Relative Path').click());expect(write).toHaveBeenCalledExactlyOnceWith('src/main.ts');expect(dom.container.textContent).toBe('Original file Tab')
})
it('the actual project row portal reveals its folder with the shared file-manager meaning',async()=>{
 await dom.render(<WorkspaceRowContextMenu path={_reshape_fixturePath("project")} branch="main" isLocal workspaceId="original-project"><button>Original project row</button></WorkspaceRowContextMenu>)
 await open();drawing(revealInFileManagerLabel(),'action.reveal-file');expect(document.querySelector('[role="menu"] [data-semantic-icon="action.open-external"]')).toBeNull()
})
it('the actual file portal distinguishes create, open-existing and move meanings without changing original file operations',async()=>{
 const create=vi.fn(),copy=vi.fn(),project=vi.fn(),move=vi.fn(),remove=vi.fn()
 await dom.render(<FileTreeContextMenu canRename canOpenTerminal isDirectory isExpanded isLocal selectionSize={1} getMoveTargets={()=>[{path:'destination',label:'Original destination'}]} onCollapse={()=>{}} onCopyPaths={copy} onCreate={create} onDelete={remove} onOpenChange={()=>{}} onOpenTerminal={()=>{}} onOpenAsProject={project} onMove={move} onRename={()=>{}} onReveal={()=>{}} onViewFile={()=>{}}><button>Original source directory</button></FileTreeContextMenu>)
 await open();drawing('New Folder','action.create-folder');const projectIcon=drawing('Open as Project','action.open-project');drawing('Copy Relative Path','action.copy-relative-path');drawing('Move This Item to','action.move-to-folder');drawing('Delete','action.remove');drawing('Collapse Folder','action.collapse');const revealItem=[...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(n=>n.querySelector('svg')?.getAttribute('data-semantic-icon')==='action.reveal-file');expect(revealItem,'actual platform reveal caller').not.toBeUndefined();expect(item('Move This Item to').querySelectorAll('use')[1]?.getAttribute('href')).toBe(semanticIconHref('navigation.submenu'))
 await custom(['action.open-project','action.move-to-folder']);expect(item('Open as Project').querySelector('svg')).toBe(projectIcon);expect(document.getElementById(semanticIconHref('action.open-project').slice(1))?.querySelector('path')?.getAttribute('d')).toBe('M4 4H20V20H4Z');expect(create).not.toHaveBeenCalled();expect(move).not.toHaveBeenCalled();expect(remove).not.toHaveBeenCalled()
 const originalProjectItem=item('Open as Project');await act(async()=>originalProjectItem.click());expect(project).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({type:'menu.itemSelect',target:originalProjectItem}));expect(create).not.toHaveBeenCalled();await open();await act(async()=>item('Copy Relative Path').click());expect(copy).toHaveBeenCalledExactlyOnceWith('relative');await open();await act(async()=>item('New Folder').click());expect(create).toHaveBeenCalledExactlyOnceWith('directory');await open();await act(async()=>{const target=item('Move This Item to');target.focus();target.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))});drawing('Original destination','action.move-to-folder');await act(async()=>item('Original destination').click());expect(move).toHaveBeenCalledExactlyOnceWith('destination')
})
