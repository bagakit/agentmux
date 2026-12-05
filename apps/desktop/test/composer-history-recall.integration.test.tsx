// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { agentInputComposing } from '../src/renderer/src/lib/agent-closeout-input'
const dom=composerDOM()
const editor=()=>dom.container.querySelector<HTMLElement>('[role="textbox"]')!
async function key(key:string,options:KeyboardEventInit={}) {
 const event=new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...options})
 await act(async()=>editor().dispatchEvent(event))
 return event
}
async function draft(value:string){await act(async()=>useAppStore.getState().setAgentComposerDraft('agent-1',value))}
beforeEach(()=>{
 useAppStore.setState({agentComposerHistory:{},agentComposerHistoryNavigation:{}})
 vi.spyOn(api.continuousProgress,'list').mockResolvedValue([])
 vi.spyOn(api.continuousProgress,'pauseForInput').mockResolvedValue(undefined)
 Object.defineProperty(HTMLElement.prototype,'scrollIntoView',{configurable:true,value(){}})
})
it('tracks the exact composition from the actual Agent editor and retains preedit if the original view disappears', async () => {
 await draft('')
 await dom.render(<AgentSessionComposer sessionId="agent-1" />)
 const session = useAppStore.getState().sessions.find(item => item.id === 'agent-1')!
 if (session.kind !== 'agent') throw Error('Expected an actual Agent composer')
 const original = session.control
 const compose = (type: string, data: string) => act(async () => {
  const event = new CompositionEvent(type, { data, bubbles: true })
  // The DOM fixture does not implement CompositionEvent.data yet.
  Object.defineProperty(event, 'data', { value: data })
  editor().dispatchEvent(event)
 })
 await compose('compositionstart', '')
 expect(agentInputComposing(original)).toBe(true)
 expect(agentInputComposing({ ...original, run: { runId: 'another-run' } })).toBe(false)
 await compose('compositionupdate', '本地草稿')
 await dom.render(<></>)
 expect(agentInputComposing(original)).toBe(false)
 expect(dom.draft()).toBe('本地草稿')
})
it('real DOM arrows recall accepted bodies and restore the exact draft without dispatch',async()=>{
 vi.spyOn(useAppStore.getState(),'sendQueuedAgentSteer').mockResolvedValue('submitted')
 const submit=vi.spyOn(api.sessions,'submitPrompt')
 await draft('first accepted');await dom.render(<AgentSessionComposer sessionId="agent-1" />)
 await key('Enter',{metaKey:true})
 expect(useAppStore.getState().agentComposerHistory['agent-1']).toEqual(['first accepted'])
 await draft('second queued');await key('Enter')
 expect(useAppStore.getState().agentComposerHistory['agent-1']).toEqual(['first accepted','second queued'])
 await draft('original unfinished draft')
 const queue=structuredClone(useAppStore.getState().agentSteerQueues),send=vi.spyOn(useAppStore.getState(),'send'),enqueue=vi.spyOn(useAppStore.getState(),'enqueueAgentSteer'),interrupt=vi.spyOn(useAppStore.getState(),'interrupt'),respond=vi.spyOn(useAppStore.getState(),'respondInteraction')
 expect((await key('ArrowUp')).defaultPrevented).toBe(true);expect(dom.editorText()).toBe('second queued')
 await key('ArrowUp');expect(dom.editorText()).toBe('first accepted')
 await key('ArrowDown');expect(dom.editorText()).toBe('second queued')
 await key('ArrowDown');expect(dom.draft()).toBe('original unfinished draft')
 expect(useAppStore.getState().agentSteerQueues).toEqual(queue)
 expect(send).not.toHaveBeenCalled();expect(enqueue).not.toHaveBeenCalled();expect(interrupt).not.toHaveBeenCalled();expect(respond).not.toHaveBeenCalled();expect(submit).not.toHaveBeenCalled()
})
it('rejected Send and queue leave both draft and history unchanged',async()=>{
 vi.spyOn(useAppStore.getState(),'send').mockReturnValue(false)
 vi.spyOn(useAppStore.getState(),'enqueueAgentSteer').mockReturnValue(false)
 await draft('refused original');await dom.render(<AgentSessionComposer sessionId="agent-1" />)
 await key('Enter',{metaKey:true});await key('Enter')
 expect(useAppStore.getState().agentComposerHistory).toEqual({});expect(dom.draft()).toBe('refused original')
})
it('IME stays editor-owned while the first unfiltered arrow preserves the caret and Sessions never share recalled bodies',async()=>{
 useAppStore.getState().recordAgentComposerHistory('agent-2','neighbor only')
 await dom.render(<AgentSessionComposer sessionId="agent-1" />)
 expect((await key('ArrowUp')).defaultPrevented).toBe(true);expect(dom.draft()).toBe('Keep my draft')
 useAppStore.getState().recordAgentComposerHistory('agent-1','own body')
 expect((await key('ArrowUp',{isComposing:true})).defaultPrevented).toBe(false);expect(dom.draft()).toBe('Keep my draft')
 expect((await key('ArrowUp')).defaultPrevented).toBe(true);expect(dom.editorText()).toBe('own body')
 expect(useAppStore.getState().agentComposerHistory['agent-2']).toEqual(['neighbor only'])
})

it('DOM line boundaries and open suggestions retain their original keyboard ownership',async()=>{
 useAppStore.getState().recordAgentComposerHistory('agent-1','older body')
 await draft('first\nmiddle\nlast');await dom.render(<AgentSessionComposer sessionId="agent-1" />)
 const text=editor().querySelectorAll('p')[1]!.firstChild!, range=document.createRange();range.setStart(text,2);range.collapse(true)
 const selection=window.getSelection()!;selection.removeAllRanges();selection.addRange(range)
 // ProseMirror consumes its real DOM selection before the keyboard event.
 document.dispatchEvent(new Event('selectionchange'));await act(async()=>new Promise(resolve=>setTimeout(resolve,0)))
 expect((await key('ArrowUp')).defaultPrevented).toBe(false);expect(dom.draft()).toBe('first\nmiddle\nlast')
 expect((await key('ArrowDown')).defaultPrevented).toBe(false);expect(dom.draft()).toBe('first\nmiddle\nlast')
 await draft('/');await act(async()=>new Promise(resolve=>setTimeout(resolve,0)))
 // This preview catalog may have no commands; install a real configured shortcut for the same consumer.
 await act(async()=>useAppStore.setState(s=>({config:{...s.config!,composerShortcuts:[{id:'own',keyword:'history-action',label:'History action',body:'Action body'}]}})))
 expect(document.querySelectorAll('.composer__suggestions button').length).toBeGreaterThan(0)
 const historyBefore=structuredClone(useAppStore.getState().agentComposerHistoryNavigation)
 await key('ArrowDown');expect(document.activeElement?.closest('.composer__suggestions')).not.toBeNull()
 expect(dom.draft()).toBe('/');expect(useAppStore.getState().agentComposerHistoryNavigation).toEqual(historyBefore)
})
it('history changes reach the persisted fastpath, navigation stays transient, and hydration preserves unknown delivery',async ({ onTestFinished })=>{
 const state=useAppStore.getState(),partialize=useAppStore.persist.getOptions().partialize!
 const original={operationId:'same-op',runId:'run-agent-1',text:'unknown original',promptCondition:{expectedRun:{runId:'run-agent-1'},afterSubmissionId:null},execution:'immediate' as const,status:'deferred' as const,error:'Original outcome unknown',errorCode:'NO_ACK',logId:'original-log'}
 useAppStore.setState({agentSteerQueues:{'agent-1':[original]},agentComposerDrafts:{'agent-1':'private draft','agent-2':'neighbor draft'}})
 const before=partialize(useAppStore.getState())
 state.recordAgentComposerHistory('agent-1','accepted unknown original')
 const saved=partialize(useAppStore.getState()) as any
 expect(saved).not.toBe(before);expect(saved.agentComposerHistory).toEqual({'agent-1':['accepted unknown original']})
 state.recallAgentComposerHistory('agent-1','older','private draft')
 const recalled=partialize(useAppStore.getState()) as any
 expect(recalled).toBe(saved)
 expect(recalled.agentComposerDrafts).toEqual({'agent-1':'private draft','agent-2':'neighbor draft'})
 state.recallAgentComposerHistory('agent-1','older','accepted unknown original')
 expect(partialize(useAppStore.getState())).toBe(recalled)
 expect(saved).not.toHaveProperty('agentComposerHistoryNavigation')
 // Reopen from the bytes captured while still browsing, with a fresh write fence.
 const { name, version } = useAppStore.persist.getOptions()
 const bytes = JSON.stringify({ state: recalled, version })
 localStorage.setItem(name, bytes)
 onTestFinished(() => localStorage.removeItem(name))
 vi.resetModules()
 const { useAppStore: reopened } = await import('../src/renderer/src/store')
 expect(reopened.getState().agentComposerDrafts).toEqual({})
 await reopened.persist.rehydrate()
 expect(reopened.persist.hasHydrated()).toBe(true)
 const restored = reopened.getState()
 expect(restored.agentComposerHistory).toEqual(saved.agentComposerHistory);expect(restored.agentComposerHistoryNavigation).toEqual({})
 expect(restored.agentSteerQueues['agent-1']).toEqual([original]);expect(restored.agentComposerDrafts).toEqual({'agent-1':'private draft','agent-2':'neighbor draft'})
 const merge = reopened.persist.getOptions().merge!
 expect(merge({...saved,agentComposerHistory:{broken:[null],valid:['exact body']}},restored).agentComposerHistory).toEqual({valid:['exact body']})

 // A real overlapping edit before write admission must still protect both copies.
 restored.setAgentComposerDraft('agent-1', 'live edit')
 const unseen = JSON.stringify({ state: { ...saved, agentComposerDrafts: { ...saved.agentComposerDrafts, 'agent-1': 'unseen edit' } }, version })
 localStorage.setItem(name, unseen)
 expect(() => merge(JSON.parse(unseen).state, reopened.getState())).toThrow('differs from an edit')
 await reopened.persist.rehydrate()
 expect(reopened.persist.hasHydrated()).toBe(false)
 expect(localStorage.getItem(name)).toBe(unseen)
 expect(reopened.getState().agentComposerDrafts).toEqual({'agent-1':'live edit','agent-2':'neighbor draft'})
 expect(reopened.getState().agentSteerQueues['agent-1']).toEqual([original])
})

it('plain arrows browse consecutive multiline records and return once to the original blank draft', async () => {
 const state=useAppStore.getState()
 state.recordAgentComposerHistory('agent-1','older first\nolder last')
 state.recordAgentComposerHistory('agent-1','newer first\nnewer last')
 await draft('');await dom.render(<AgentSessionComposer sessionId="agent-1" />)
 editor().focus()
 const input=editor() as HTMLElement & { editor: import('@tiptap/core').Editor }
 expect((await key('ArrowUp')).defaultPrevented).toBe(true);expect(dom.editorText()).toBe('newer first\nnewer last')
 expect((await key('ArrowUp')).defaultPrevented).toBe(true);expect(dom.editorText()).toBe('older first\nolder last')
 expect((await key('ArrowDown')).defaultPrevented).toBe(true);expect(dom.editorText()).toBe('newer first\nnewer last')
 expect((await key('ArrowDown')).defaultPrevented).toBe(true);expect(dom.draft()).toBe('')
 expect((await key('ArrowDown')).defaultPrevented).toBe(false)
 // Temporary history navigation did not create a stack of undoable prompt replacements.
 await act(async()=>{expect(input.editor.commands.undo()).toBe(false)})
 expect(dom.draft()).toBe('')
 expect(api.continuousProgress.pauseForInput).not.toHaveBeenCalled()
})

it('modifiers, IME and selected text remain editor-owned before and during browsing', async () => {
 useAppStore.getState().recordAgentComposerHistory('agent-1','history first\nhistory last')
 await dom.render(<AgentSessionComposer sessionId="agent-1" />)
 const input=editor() as HTMLElement & { editor: import('@tiptap/core').Editor }
 input.focus()
 for(const marker of [{shiftKey:true},{metaKey:true},{ctrlKey:true},{altKey:true},{isComposing:true},{keyCode:229}]) {
  const before=dom.draft()
  expect((await key('ArrowUp',marker)).defaultPrevented).toBe(false)
  expect(dom.draft()).toBe(before)
 }
 await act(async()=>{input.editor.commands.setTextSelection({from:1,to:5})})
 expect((await key('ArrowUp')).defaultPrevented).toBe(false);expect(dom.draft()).toBe('Keep my draft')
 await act(async()=>{input.editor.commands.setTextSelection(1)})
 await key('ArrowUp');expect(dom.editorText()).toBe('history first\nhistory last')
 await act(async()=>{input.editor.commands.setTextSelection({from:1,to:5})})
 expect((await key('ArrowDown')).defaultPrevented).toBe(false);expect(dom.editorText()).toBe('history first\nhistory last')
})

it('an actual edit and its undo exit old browsing without resurrecting the old stash', async () => {
 useAppStore.getState().recordAgentComposerHistory('agent-1','recalled body')
 await dom.render(<AgentSessionComposer sessionId="agent-1" />)
 const input=editor() as HTMLElement & { editor: import('@tiptap/core').Editor };input.focus()
 await key('ArrowUp')
 await act(async()=>{input.editor.commands.insertContent(' edited')})
 const edited=dom.draft()
 expect(edited).toContain(' edited')
 expect(useAppStore.getState().agentComposerHistoryNavigation['agent-1']).toBeUndefined()
 expect((await key('ArrowDown')).defaultPrevented).toBe(false);expect(dom.draft()).toBe(edited)
 await act(async()=>{expect(input.editor.commands.undo()).toBe(true)})
 expect(dom.draft()).toBe('recalled body')
 expect(useAppStore.getState().agentComposerHistoryNavigation['agent-1']).toBeUndefined()
 expect((await key('ArrowDown')).defaultPrevented).toBe(false);expect(dom.draft()).toBe('recalled body')
})

it('an external same-Session draft replacement survives remount and a different Agent never shares its stash', async () => {
 await act(async()=>useAppStore.setState({sessions:[composerSession(),composerSession('agent-2')]}))
 const state=useAppStore.getState();state.recordAgentComposerHistory('agent-1','A history');state.recordAgentComposerHistory('agent-2','B history')
 await dom.render(<AgentSessionComposer key="A" sessionId="agent-1" />);await key('ArrowUp')
 await act(async()=>state.setAgentComposerDraft('agent-2','B unfinished'))
 await dom.render(<AgentSessionComposer key="B" sessionId="agent-2" />)
 const event=new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true,cancelable:true})
 await act(async()=>editor().dispatchEvent(event));expect(dom.editorText()).toBe('B history')
 await draft('A new draft from another surface')
 await dom.render(<AgentSessionComposer key="A" sessionId="agent-1" />)
 expect((await key('ArrowDown')).defaultPrevented).toBe(false)
 expect(dom.draft()).toBe('A new draft from another surface')
 expect(dom.draft('agent-2')).toBe('B unfinished')
 const neighbor = useAppStore.getState().agentComposerHistoryNavigation['agent-2']!
 expect(neighbor.entries?.[neighbor.cursor]).toBe('B history')
})

it('suggestions keep arrows and Enter at their real focused button, and Escape returns to editing', async () => {
 await act(async()=>useAppStore.setState(s=>({config:{...s.config!,composerShortcuts:[
  {id:'a',keyword:'alpha',label:'Alpha',body:'body A'}, {id:'b',keyword:'beta',label:'Beta',body:'body B'}
 ]}})))
 await draft('/');await dom.render(<AgentSessionComposer sessionId="agent-1" />);editor().focus()
 const send=vi.spyOn(useAppStore.getState(),'send'),enqueue=vi.spyOn(useAppStore.getState(),'enqueueAgentSteer')
 const buttons=()=>[...document.querySelectorAll<HTMLButtonElement>('.composer__suggestions button')]
 async function focusedKey(name:string){const event=new KeyboardEvent('keydown',{key:name,bubbles:true,cancelable:true});await act(async()=>document.activeElement!.dispatchEvent(event));return event}
 await focusedKey('ArrowDown');expect(document.activeElement).toBe(buttons()[0])
 await focusedKey('ArrowDown');expect(document.activeElement).toBe(buttons()[1])
 await focusedKey('ArrowUp');expect(document.activeElement).toBe(buttons()[0])
 expect((await focusedKey('Escape')).defaultPrevented).toBe(true)
 expect(document.activeElement).toBe(editor());expect(buttons()).toHaveLength(0);expect(dom.draft()).toBe('/')
 await draft('/b');expect(buttons()).toHaveLength(1)
 await focusedKey('ArrowDown');expect(document.activeElement).toBe(buttons()[0])
 expect((await focusedKey('Enter')).defaultPrevented).toBe(true)
 expect(dom.draft()).toContain('agentmux-subcommand:body%20B');expect(document.activeElement).toBe(editor())
 expect(send).not.toHaveBeenCalled();expect(enqueue).not.toHaveBeenCalled()
})


it('a browsing snapshot keeps its original records when a query page changes, then releases at the live draft', () => {
 const state=useAppStore.getState()
 state.recordAgentComposerHistory('agent-1','saved local body')
 const candidates=['query older','query newest']
 expect(state.recallAgentComposerHistory('agent-1','older','private unfinished',candidates)).toBe('query newest')
 candidates.reverse()
 expect(state.recallAgentComposerHistory('agent-1','older','query newest',['different newest'])).toBe('query older')
 expect(state.recallAgentComposerHistory('agent-1','newer','query older',[])).toBe('query newest')
 expect(state.recallAgentComposerHistory('agent-1','newer','query newest',[])).toBe('private unfinished')
 expect(useAppStore.getState().agentComposerHistoryNavigation['agent-1']).not.toHaveProperty('entries')
 expect(state.recallAgentComposerHistory('agent-1','older','private unfinished',['different newest'])).toBe('different newest')
 expect(useAppStore.getState().agentComposerHistory['agent-1']).toEqual(['saved local body'])
})


it('returning from temporary history browsing preserves the original typed-draft undo', async () => {
 useAppStore.getState().recordAgentComposerHistory('agent-1','history first\nhistory last')
 await draft('');await dom.render(<AgentSessionComposer sessionId="agent-1" />)
 const input=editor() as HTMLElement & { editor: import('@tiptap/core').Editor };input.focus()
 await act(async()=>{input.editor.commands.insertContent('typed live draft')})
 await key('ArrowUp');await key('ArrowDown')
 expect(dom.draft()).toBe('typed live draft')
 await act(async()=>{expect(input.editor.commands.undo()).toBe(true)})
 expect(dom.draft()).toBe('')
 await act(async()=>{expect(input.editor.commands.redo()).toBe(true)})
 expect(dom.draft()).toBe('typed live draft')
})


it('an external edit with the same original body is not a history restoration', async () => {
 useAppStore.getState().recordAgentComposerHistory('agent-1','preview body')
 await draft('');await dom.render(<AgentSessionComposer sessionId="agent-1" />)
 const input=editor() as HTMLElement & { editor: import('@tiptap/core').Editor };input.focus()
 await act(async()=>{input.editor.commands.insertContent('original typed body')})
 await key('ArrowUp')
 await draft('original typed body')
 expect(useAppStore.getState().agentComposerHistoryNavigation['agent-1']).toBeUndefined()
 await act(async()=>{expect(input.editor.commands.undo()).toBe(false)})
 expect(dom.draft()).toBe('original typed body')
})


it.each(['send', 'queue'])('only submits the visible history entry on explicit %s and retains the unfinished draft', async mode => {
 const body = 'history to repeat via ' + mode
 useAppStore.setState({ sessions: [{ ...composerSession(), status: { state: 'working', source: 'native-hook', observedAt: 1 } }] })
 useAppStore.getState().recordAgentComposerHistory('agent-1', body)
 const state = useAppStore.getState()
 const accept = vi.spyOn(state, mode === 'send' ? 'send' : 'enqueueAgentSteer').mockReturnValueOnce(false).mockReturnValue(true)
 vi.spyOn(state, 'flushAgentSteerQueue').mockResolvedValue(undefined)
 await dom.render(<AgentSessionComposer sessionId="agent-1" />)
 await key('ArrowUp')
 const submit = () => key('Enter', { metaKey: mode === 'send' })
 await submit()
 expect(dom.editorText()).toBe(body)
 expect(dom.draft()).toBe('Keep my draft')
 await submit()
 expect(dom.editorText()).toBe('Keep my draft')
 await key('Enter', { metaKey: mode === 'send', repeat: true })
 expect(accept.mock.calls.map(call => call[1])).toEqual([body, body])
 expect(dom.editorText()).toBe('Keep my draft')
 expect(dom.draft()).toBe('Keep my draft')
})

it('renders the original draft and writes edits from the maintained editor to the same owner', async () => {
 await dom.render(<AgentSessionComposer sessionId="agent-1" />)
 expect(dom.editorText()).toBe('Keep my draft')
 await draft('前文后文')
 expect(dom.editorText()).toBe('前文后文')
 const input = editor() as HTMLElement & { editor: import('@tiptap/core').Editor }
 await act(async () => { input.editor.commands.setTextSelection(3) })
 await key('Enter', { shiftKey: true })
 await act(async () => { input.editor.commands.insertContent('中间') })
 expect(dom.editorText()).toBe('前文\n中间后文')
 expect(dom.draft()).toBe('前文\n中间后文')
})
