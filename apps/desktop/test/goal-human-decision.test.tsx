// @vitest-environment happy-dom
import { bridge, demands, root, container, session } from './helpers/current-demand-product'
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { goalClosureBasis } from '@agentmux/demand/goal-grounding'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { GlobalBoardSurface } from '../src/renderer/src/components/GlobalBoardSurface'

const question = 'Who should review the remaining evidence?'
async function mount() {
  const goal = (await demands.get('goal'))!
  await demands.decideGoal('goal', 'original-question', {
    kind: 'ask', basis: goalClosureBasis(goal), question, context: 'The original repair is complete.',
    options: [{ id: 'first', label: 'Keep working', consequence: 'The repair Agent checks.' },
      { id: 'second', label: 'Transfer', consequence: 'The reviewer checks.' }], recommendedId: 'second'
  }, { kind: 'agent', id: session.agentSessionId, hostId: session.hostId, runtimeId: 'private-goal-runtime' }, goal.updatedAt)
  await act(async () => {
    await useAppStore.getState().refreshDemand('goal')
    useAppStore.setState({ selectedDemandId: null })
    root.render(<GlobalBoardSurface />)
  })
  const entry = container.querySelector<HTMLButtonElement>('[data-goal-next-entry="goal"]')!
  expect(entry.textContent).toContain('Decide')
  expect(container.querySelector('[data-demand-id="goal"]')?.textContent).toContain(question)
  await act(async () => entry.click())
  expect(container.querySelector('.goal-decision h3')?.textContent).toBe(question)
}
function button() { return container.querySelector<HTMLButtonElement>('.goal-decision__send button')! }
function pick() { return act(async () => container.querySelector<HTMLInputElement>('.goal-decision input[value="first"]')!.click()) }
const requests = () => bridge.invoke.mock.calls.flatMap(([channel, request]) =>
  channel === 'goals:execute' && (request as { operation?: string }).operation === 'demand.decision' ? [request] : [])

function recipientDescription() {
  return document.getElementById(button().getAttribute('aria-describedby')!)!.textContent
}

it('names the original Supervisor by Session and Host beside Send, even without a matching view', async () => {
  await mount()
  const { sessions, agentNames } = useAppStore.getState()
  const original = sessions.find(item => item.kind === 'agent' && item.control.agentSessionId === session.agentSessionId)
  if (original?.kind !== 'agent') throw new Error('Expected the original Supervisor view')
  const other = { ...original, id: 'other-view', hostId: 'other-host', control: { ...original.control, hostId: 'other-host' } }
  try {
    await act(async () => useAppStore.setState({ sessions: [other, original],
      agentNames: { ...agentNames, [original.id]: 'Review lead', [other.id]: 'Unrelated lead' } }))
    const footer = container.querySelector('.goal-decision__send')!
    expect(footer.querySelector('strong')?.textContent).toBe('Review lead')
    expect(recipientDescription()).toMatch(/Reply to the Supervisor who asked.*Review lead/)
    const identity = footer.querySelector<HTMLDetailsElement>('details')!
    expect(identity.open).toBe(false)
    await act(async () => identity.querySelector('summary')!.click())
    expect(identity.open).toBe(true)
    expect(identity.querySelector('p')?.textContent).toBe(`Session ${session.agentSessionId} · Host ${session.hostId}`)
    expect(recipientDescription()).not.toContain('Unrelated lead')
    expect(button().disabled).toBe(true)
    await pick()
    await act(async () => useAppStore.setState({ sessions: [other] }))
    expect(identity.querySelector('summary')?.textContent).toContain(`Session ${session.agentSessionId} · Host ${session.hostId}`)
    expect(recipientDescription()).not.toContain('Unrelated lead')
    expect(button().disabled).toBe(false)
    expect(requests()).toEqual([])
  } finally {
    await act(async () => useAppStore.setState({ sessions, agentNames }))
  }
})

it('compares the original consequences and keeps the recommendation separate from the selected row', async () => {
  await mount()
  const group = container.querySelector<HTMLElement>('.goal-decision [role="radiogroup"]')!
  const rows = [...group.querySelectorAll<HTMLInputElement>('input[type="radio"]')]
  const namedBy = (node: HTMLElement, attr: string) => document.getElementById(node.getAttribute(attr)!)?.textContent
  expect(namedBy(group, 'aria-labelledby')).toBe(question)
  expect(namedBy(group, 'aria-describedby')).toBe('The original repair is complete.')
  expect(rows.map(row => namedBy(row, 'aria-describedby'))).toEqual(['The repair Agent checks.', 'The reviewer checks.'])
  expect(rows.map(row => namedBy(row, 'aria-labelledby'))).toEqual(['Keep working', expect.stringContaining('Recommended')])
  const selection = () => rows.filter(row => row.checked).map(row => row.value)
  expect(selection()).toEqual([])
  for (const index of [1, 0]) {
    await act(async () => rows[index]!.closest('label')!.click())
    expect(selection()).toEqual([rows[index]!.value])
    expect(namedBy(rows[1]!, 'aria-labelledby')).toContain('Recommended')
    expect(button().disabled).toBe(false)
    expect(requests()).toEqual([])
  }
})

it('routes an explicit choice through the original Goals UI, preload, Main and Host without lifecycle or acceptance side effects', async () => {
  const stop = vi.spyOn(api.sessions, 'stop'), accept = vi.spyOn(useAppStore.getState(), 'acceptDemandResult')
  await mount()
  expect(container.querySelector('.goal-decision :checked')).toBeNull()
  expect(button().disabled).toBe(true)
  expect(container.querySelector('.goal-decision small')?.closest('label')?.textContent).toContain('The reviewer checks.')
  await pick()
  expect(requests()).toEqual([])
  const send = button()
  await act(async () => { send.click(); send.click() })
  await vi.waitFor(() => expect(container.querySelector('.goal-decision__receipt')?.textContent,
    container.querySelector('[role="alert"]')?.textContent ?? '').toContain('Decision saved · Keep working'))
  expect(requests()).toMatchObject([{ demandId: 'goal', action: { kind: 'answer', decisionId: 'original-question', optionId: 'first' } }])
  expect((await demands.get('goal'))!.decisionRequests?.at(-1)?.resolution).toMatchObject({ kind: 'answer', optionId: 'first' })
  expect(container.querySelector('.goal-decision input')).toBeNull()
  expect(stop).not.toHaveBeenCalled()
  expect(accept).not.toHaveBeenCalled()
})

it('keeps a selection on mismatched receipt, retries the original operation and never guesses delivery', async () => {
  await mount()
  await pick()
  const execute = vi.spyOn(api.goals, 'execute')
  const goal = (await demands.get('goal'))!
  const resolution = { kind: 'answer', at: goal.updatedAt, optionId: 'first', by: { kind: 'user', id: 'reader' } }
  const ids: string[] = []
  execute.mockImplementation(async request => {
    if (request.operation !== 'demand.decision') throw new Error('Unexpected operation')
    ids.push(request.requestId)
    return { operation: 'demand.decision', receipt: { demandId: 'goal', requestId: request.requestId,
      decisionId: ids.length === 1 ? 'another-question' : 'original-question' },
      demand: { ...goal, decisionRequests: [{ ...goal.decisionRequests![0], resolution: { ...resolution, operationId: request.requestId } }] } } as never
  })
  const recipient = recipientDescription()
  await act(async () => button().click())
  const alert = container.querySelector('.goal-decision [role="alert"]')
  expect(alert).not.toBeNull()
  expect(recipientDescription()).toBe(recipient)
  expect(recipient).toContain('Reply to the Supervisor who asked')
  expect(alert!.textContent).toContain('couldn’t confirm your decision was saved')
  expect(alert!.textContent).toContain('Checking won’t send it again')
  expect(alert!.querySelector('button')?.textContent).toBe('Check saved decision')
  expect(button().textContent).toBe('Retry decision')
  expect(container.querySelector<HTMLInputElement>('.goal-decision :checked')?.value).toBe('first')
  await act(async () => button().click())
  expect(ids).toEqual([expect.any(String), ids[0]])
  expect(container.querySelector('.goal-decision__receipt')?.textContent).toContain('Delivery unconfirmed')
  const receipt = container.querySelector('.goal-decision__receipt')!
  expect(receipt.textContent).toContain('This won’t send it again')
  expect(receipt.querySelector('button')?.textContent).toBe('Check delivery')
  await act(async () => receipt.querySelector('button')!.click())
  expect(ids).toHaveLength(2)
  execute.mockRestore()
})

it('checks a lost acknowledgement against the saved Goal without sending the choice twice', async () => {
  await mount()
  await pick()
  // Lose both the direct reply and the background change event. Only the
  // user's explicit read can discover the original Host's successful write.
  const deliver = bridge.deliver
  bridge.deliver = (channel, ...args) => { if (channel !== 'demands:changed') deliver(channel, ...args) }
  const execute = api.goals.execute
  const lost = vi.spyOn(api.goals, 'execute').mockImplementationOnce(async request => {
    await execute(request)
    throw new Error('Connection lost after saving')
  })
  try {
    await act(async () => {
      button().click()
      await expect(lost.mock.results[0]!.value).rejects.toThrow('Connection lost after saving')
    })
    expect(container.querySelector('.goal-decision [role="alert"]')?.textContent).toContain('Connection lost')
    expect((await demands.get('goal'))!.decisionRequests?.at(-1)?.resolution).toMatchObject({ optionId: 'first' })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('.goal-decision [role="alert"] button')!.click()
      expect(lost.mock.calls[1]![0]).toMatchObject({ operation: 'demand.show', demandId: 'goal' })
      await lost.mock.results[1]!.value
    })
    expect(container.querySelector('.goal-decision__receipt')?.textContent).toContain('Decision saved · Keep working')
    expect(requests()).toHaveLength(1)
  } finally {
    bridge.deliver = deliver
    lost.mockRestore()
  }
})
