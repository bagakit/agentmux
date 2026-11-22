// @vitest-environment happy-dom
import { act, Profiler, StrictMode, Suspense, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WorkbenchRegionOwner, WorkbenchRegionOwners } from '../src/renderer/src/components/WorkbenchRegionOwners'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

function Region({ id }: { id: string }) {
  return <WorkbenchRegionOwner regionId={id}><input aria-label={id} defaultValue={`${id} original draft`} /></WorkbenchRegionOwner>
}

function Layout({ firstContent }: { firstContent?: ReactNode }) {
  const [shown, setShown] = useState(false)
  const [first, setFirst] = useState(true)
  const [third, setThird] = useState(false)
  return <>
    <button onClick={() => setShown(true)}>Open original layout</button>
    <button onClick={() => setShown(false)}>Close original layout</button>
    <button onClick={() => setFirst(false)}>Remove first Region</button>
    <button onClick={() => setThird(true)}>Add another Region</button>
    {shown ? <>{first ? firstContent ?? <Region id="first" /> : null}<Region id="second" />{third ? <Region id="third" /> : null}</> : null}
  </>
}

function click(label: string) {
  const button = [...container.querySelectorAll('button')].find(node => node.textContent === label)
  expect(button).toBeDefined()
  flushSync(() => button!.click())
}

const members = () => [...container.querySelectorAll('input')].map(input => input.getAttribute('aria-label'))
const render = async (node: ReactNode) => act(async () => root.render(node))

it.each([false, true])('publishes the first nonempty child layout once (StrictMode=%s)', async strict => {
  const commits: ReturnType<typeof members>[] = []
  const app = <Profiler id="workbench" onRender={() => commits.push(members())}><WorkbenchRegionOwners><Layout /></WorkbenchRegionOwners></Profiler>
  await render(strict ? <StrictMode>{app}</StrictMode> : app)
  expect(members()).toEqual([])

  await act(async () => {
    click('Open original layout')
    expect(members()).toEqual([])
  })

  expect(commits.filter(records => records.length > 0)).toEqual([['first', 'second']])
  expect(container.querySelector<HTMLInputElement>('[aria-label="first"]')?.value).toBe('first original draft')
})

it('never mounts an urgent removal from a sealed first batch when its deferred update replays', async () => {
  const commits: ReturnType<typeof members>[] = []
  await render(<Profiler id="workbench" onRender={() => commits.push(members())}><WorkbenchRegionOwners><Layout /></WorkbenchRegionOwners></Profiler>)
  await act(async () => {
    click('Open original layout')
    await Promise.resolve()
    expect(members()).toEqual([])
    click('Remove first Region')
    click('Add another Region')
  })
  expect(commits.every(records => !records.includes('first'))).toBe(true)
  expect(members()).toEqual(['second', 'third'])
})

it('allows a new first batch after the entire staged layout closed', async () => {
  await render(<WorkbenchRegionOwners><Layout /></WorkbenchRegionOwners>)
  await act(async () => {
    click('Open original layout')
    click('Close original layout')
  })
  expect(members()).toEqual([])
  await act(async () => {
    click('Open original layout')
    expect(members()).toEqual([])
  })
  expect(members()).toEqual(['first', 'second'])
})

it('does not revive a closed Region when a suspended first render resumes', async () => {
  let resolve!: () => void
  let ready = false
  const placement = new Promise<void>(done => { resolve = () => { ready = true; done() } })
  const waiting = vi.fn()
  function DelayedRegion() {
    if (!ready) { waiting(); throw placement }
    return <input aria-label="first" />
  }
  const commits: ReturnType<typeof members>[] = []
  await render(<Suspense fallback={<p>Waiting for Region</p>}><Profiler id="workbench" onRender={() => commits.push(members())}>
    <WorkbenchRegionOwners><Layout firstContent={<WorkbenchRegionOwner regionId="first"><DelayedRegion /></WorkbenchRegionOwner>} /></WorkbenchRegionOwners>
  </Profiler></Suspense>)

  await act(async () => click('Open original layout'))
  expect(waiting).toHaveBeenCalled()
  expect(members()).toEqual([])
  await act(async () => click('Remove first Region'))
  await act(async () => resolve())
  expect(members()).toEqual(['second'])
  expect(commits.every(records => !records.includes('first'))).toBe(true)
})

it('lets two windows hold and remove the same Region id independently', async () => {
  function windows(first: boolean) {
    return <>
      <section aria-label="first window"><WorkbenchRegionOwners>{first ? <Region id="original" /> : null}</WorkbenchRegionOwners></section>
      <section aria-label="another window"><WorkbenchRegionOwners><Region id="original" /></WorkbenchRegionOwners></section>
    </>
  }
  await render(windows(true))
  expect(members()).toEqual(['original', 'original'])
  const other = container.querySelector<HTMLInputElement>('[aria-label="another window"] input')!
  other.value = 'Unsent in another window'
  other.focus()
  await render(windows(false))
  expect(members()).toEqual(['original'])
  expect(container.querySelector('input')).toBe(other)
  expect(other.value).toBe('Unsent in another window')
  expect(document.activeElement).toBe(other)
})

it('keeps an already presented Region through an urgent branch move and removes it at the original owner', async () => {
  function workbench(branch: string | null) {
    return <WorkbenchRegionOwners>{branch ? <section key={branch}><Region id="original" /></section> : null}</WorkbenchRegionOwners>
  }
  await render(workbench('source Tab'))
  const original = container.querySelector<HTMLInputElement>('[aria-label="original"]')!
  original.value = 'A new unsent original draft'
  original.setSelectionRange(2, 8)
  original.focus()

  await act(async () => {
    flushSync(() => root.render(workbench('destination Tab')))
    expect(container.querySelector('[aria-label="original"]')).toBe(original)
    expect(document.activeElement).toBe(original)
    expect([original.value, original.selectionStart, original.selectionEnd]).toEqual(['A new unsent original draft', 2, 8])
  })

  await act(async () => {
    flushSync(() => root.render(workbench(null)))
    expect(original.isConnected).toBe(false)
  })
  expect(members()).toEqual([])
})
