// @vitest-environment happy-dom
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createClientUiRoot } from './helpers/client-ui-render'
import { WorkflowComponentGallery } from '../src/renderer/src/components/WorkflowComponentGallery'
let host: HTMLDivElement, root: Root
const examples = () => host.querySelector<HTMLElement>('.wf-gallery__examples')!
const width = () => host.querySelector<HTMLSelectElement>('[aria-label="Preview width"]')!
const bounds = () => host.querySelector<HTMLInputElement>('.wf-gallery__inspect input')!
async function change(value: string) { await act(async () => { width().value = value; width().dispatchEvent(new Event('change', { bubbles: true })) }) }
beforeEach(async () => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); host = document.createElement('div'); document.body.append(host); root = createClientUiRoot(host); await act(async () => root.render(<WorkflowComponentGallery />)) })
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

it('the original Gallery scopes all Workflow and Observation examples inside the same inspection container', async () => {
  expect(width().value).toBe('fit'); expect(bounds().checked).toBe(false); expect(examples().dataset.inspectBounds).toBe('false')
  expect(examples().contains(host.querySelector('#workflow-context'))).toBe(true)
  expect(examples().contains(host.querySelector('.observation-gallery'))).toBe(true)
  expect(examples().contains(host.querySelector('#inline-rename'))).toBe(true)
  await change('320'); expect(examples().style.width).toBe('320px')
  await act(async () => bounds().click()); expect(examples().dataset.inspectBounds).toBe('true')
})

it('changing width and resetting inspection retain original component nodes and expanded state', async () => {
  const original = examples(), button = host.querySelector<HTMLButtonElement>('.wf-card button[aria-expanded]')!
  expect(button).not.toBeNull(); const before = button.getAttribute('aria-expanded')
  await act(async () => button.click()); expect(button.getAttribute('aria-expanded')).not.toBe(before)
  await change('390'); await act(async () => bounds().click())
  const reset = host.querySelector<HTMLButtonElement>('.wf-gallery__inspect button')!
  await act(async () => reset.click())
  expect(examples()).toBe(original); expect(host.contains(button)).toBe(true); expect(button.getAttribute('aria-expanded')).not.toBe(before)
  expect(width().value).toBe('fit'); expect(examples().style.width).toBe(''); expect(bounds().checked).toBe(false)
})

it('the Gallery recreates the mixed process regression and lets readers reach each original', async () => {
  const example = host.querySelector('#mixed-conversation-process')!
  expect(example).not.toBeNull()
  const outline = '[data-conversation-process-index] button'
  const record = (id: string) => example.querySelector(`[data-native-record-id="${id}"]`)!
  const originalGroup = example.querySelector('[data-conversation-process-group="record-inspection"]')!
  const toggle = example.querySelector<HTMLButtonElement>('.conversation-detail-summary button')!
  const reply = record('process-reply')
  expect(example.querySelector(outline)?.textContent).toContain('4 段 · 5 条记录')
  expect(record('system-notice').closest('[hidden]')).not.toBeNull()
  expect(reply.closest('[hidden]')).toBeNull()
  expect(originalGroup.closest('[hidden]')).not.toBeNull()
  expect(record('inspect-original')).toBeNull()

  await act(async () => example.querySelector<HTMLButtonElement>(outline)!.click())
  expect(originalGroup.closest('[hidden]')).toBeNull()
  expect(record('inspect-original')).toBeNull()
  const usage = [...example.querySelectorAll<HTMLButtonElement>('.wf-head')].find(button => button.textContent?.includes('输出 13 tokens'))!
  expect(usage).toBeDefined()
  await act(async () => usage.click())
  expect(example.querySelector('.native-process-observation__metrics')?.textContent).toContain('60 tokens')
  expect(record('inspect-original')).toBeNull()
  await act(async () => originalGroup.querySelector<HTMLButtonElement>('.wf-head')!.click())
  expect(record('inspect-original')).not.toBeNull()
  expect(record('review-order')).toBeNull()
  await act(async () => toggle.click())
  expect(record('system-notice').closest('[hidden]')).toBeNull()
  expect(example.querySelector(outline)?.textContent).toContain('3 段 · 4 条记录')
  expect(record('system-notice').compareDocumentPosition(example.querySelector(outline)!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(record('process-reply')).toBe(reply)
})

it('the Gallery keeps one collapsed reply observation entry and can read both originals', async () => {
  const example = host.querySelector('#mixed-conversation-process')!
  const summary = example.querySelector<HTMLButtonElement>('[data-conversation-reply-snapshot-summary]')!
  expect(example.querySelector('[data-captured-reply-observation]')).toBeNull()
  const reply = example.querySelector('[data-native-record-id="process-reply"]')!
  expect(summary?.textContent).toContain('回复快照2 条')
  expect(summary.getAttribute('aria-expanded')).toBe('false')
  expect(reply.closest('[hidden]')).toBeNull()

  await act(async () => summary.click())
  const originals = [...example.querySelectorAll<HTMLElement>('[data-captured-reply-observation]')]
  expect(originals.map(original => original.dataset.capturedReplyObservation)).toEqual(['reply-snapshot-first', 'reply-snapshot-second'])
  expect(originals.every(original => !original.closest('[hidden]'))).toBe(true)
  expect(example.querySelector('.conversation-reply-observation__preview')).toBeNull()
  expect(originals.map(original => original.querySelector('button')?.getAttribute('aria-label')))
    .toEqual(['展开第 1 条快照', '展开第 2 条快照'])
  await act(async () => originals[1]!.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click())
  const originalBody = originals[1]!.querySelector('.conversation-reply-observation__body')!
  expect(originalBody.textContent).toContain('原记录和用量已核对')
  expect(originals[0]!.querySelector('button[aria-expanded]')?.getAttribute('aria-expanded')).toBe('false')
  await act(async () => summary.click())
  await act(async () => summary.click())
  expect(example.querySelector('[data-captured-reply-observation="reply-snapshot-second"] .conversation-reply-observation__body')).toBe(originalBody)
  expect(originalBody.closest('[hidden]')).toBeNull()
  expect(example.querySelector('[data-native-record-id="process-reply"]')).toBe(reply)
})
