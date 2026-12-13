import { expect, it } from 'vitest'
import { checkParts, legacyContextParts, type ContextMessagePart } from '../src/context/message-content.js'

const event = { id:'row', at:7, senderId:'sender', kind:'post' as const, text:'original' }
const table = { kind:'table' as const, header:['A','B'], rows:[['a\tb',''],['1','2']] }

it('projects literal data to clients that did not request formatting, preserving the original version', () => {
  const parts: ContextMessagePart[] = [
    {kind:'text',format:'markdown',text:'**Review**'},
    table, {kind:'text',format:'code',text:'1 < 2'}, {kind:'link',text:'Open',href:'https://example.org'}
  ]
  checkParts(parts, event)
  const plain = legacyContextParts(parts)
  checkParts(plain, event)
  expect(plain).toEqual([
    {kind:'text',text:'**Review**'}, {kind:'text',text:'A\tB\na\tb\t\n1\t2'},
    {kind:'text',text:'1 < 2'}, {kind:'link',text:'Open',href:'https://example.org'}
  ])
  expect(parts[0]).toHaveProperty('format','markdown')
  expect(parts[1]).toEqual(table)
})

it('rejects malformed or actionable formatting and only permits readable current versions', () => {
  for (const part of [
    {kind:'text',format:'html',text:'<img>'}, {kind:'text',format:'code',text:'code',action:'run'},
    {...table,rows:[['narrow']]}, {...table,rows:[['ok',{}]]}, {...table,header:[],rows:[]},
    {...table,rows:Array(1025).fill(['',''])}, {...table,rows:[['x'.repeat(65537),'b']]},
    {...table,hidden:true}, {...table,header:[1,2]}
  ]) expect(() => checkParts([part], event)).toThrow()
  expect(() => checkParts([table], {...event, deleted:true})).toThrow()
  expect(() => checkParts([table], {...event, retained:'metadata'})).toThrow()
})
