import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { ObjectCliProbe } from './helpers/object-cli-rpc.js'
import { runSourceObjectCli } from './helpers/source-object-cli.js'
import { parseAgentMuxCliInvocation } from '../src/agentmux-cli-commands.js'
import { browserCaptureCliMetadata, writeBrowserCaptureFile, resolveBrowserCaptureReport } from '../src/browser-capture-cli.js'

const directories: string[] = []
afterEach(async () => { for (const dir of directories.splice(0)) await rm(dir, { recursive: true }) })
const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aCq8AAAAASUVORK5CYII='
const capture = { browserId: 'original-page', navigationId: 'original-navigation', source: { hostOverlays: 'excluded' },
  image: { mimeType: 'image/png', dataUrl: 'data:image/png;base64,' + data, width: 1, height: 1, byteLength: Buffer.from(data, 'base64').length } }
const target = { browserId: capture.browserId, operationId: 'original-operation' }
const report = { outcome: { kind: 'completed' }, result: capture, runOperation: { id: target.operationId, browserId: target.browserId } }

function retained(payload: unknown) {
  const bytes = Buffer.from(JSON.stringify(payload))
  const reference = { kind: 'browser-result-artifact', id: 'original-result', ...target,
    workspaceId: 'original-workspace', navigationId: 'navigation-at-start',
    format: 'json', byteLength: bytes.length, maxReadBytes: 65536, capturedAt: 1 }
  const read = vi.fn(async ({ code, browserId, operationId }: typeof target & { code: string | import('../src/browser-screenshot.js').BrowserScreenshot }) => {
    const readResult = (requested: unknown, { offset, maxBytes }: { offset: number; maxBytes: number }) => {
      expect(requested).toEqual(reference)
      expect(maxBytes).toBe(reference.maxReadBytes)
      const part = bytes.subarray(offset, offset + maxBytes)
      const next = offset + part.length
      return { reference, encoding: 'base64', data: part.toString('base64'), offset, returnedBytes: part.length,
        totalBytes: bytes.length, nextOffset: next === bytes.length ? null : next }
    }
    const result = typeof code === 'object' && code.kind === 'capture-read' ? readResult(code.reference, {offset:code.offset,maxBytes:65536}) : await runInNewContext('(async () => {' + code + '})()', { readResult })
    return { outcome: report.outcome, runOperation: { id: operationId, browserId }, result }
  })
  return { original: { ...report, result: reference }, read }
}

it('routes capture flags through the original Browser program and retains an explicit export path', async () => {
  const invocation = await parseAgentMuxCliInvocation(['browser', 'capture', '--browser', 'original-page', '--operation-id', 'original-operation',
    '--within', '#report > section', '--pixel-ratio', '2', '--output', 'report.png'])
  expect(invocation.command.method).toBe('browser.run')
  expect(invocation.params).toEqual({ browserId: 'original-page', operationId: 'original-operation',
    code: { kind: 'capture', within:'#report > section', pixelRatio:2 } })
  expect(invocation.output).toBe('report.png')
  await expect(parseAgentMuxCliInvocation(['browser', 'capture', '--browser', 'B', '--output', 'a.png', '--within', 'main', '--clip', '{}'])).rejects.toThrow('Choose one')
  await expect(parseAgentMuxCliInvocation(['browser', 'capture', '--browser', 'B', '--output', 'a.png', '--pixel-ratio', '0'])).rejects.toThrow('pixel-ratio')
})

it('exports the original PNG once and never overwrites a file or symlink', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'amux-capture-')); directories.push(dir)
  const path = join(dir, 'capture.png'), out = await writeBrowserCaptureFile(path, report)
  expect(out.bytes).toBe(capture.image.byteLength)
  expect(await readFile(path)).toEqual(Buffer.from(data, 'base64'))
  await expect(writeBrowserCaptureFile(path, report)).rejects.toMatchObject({ code: 'EEXIST' })
  const alias = join(dir, 'alias.png'); await symlink(path, alias)
  await expect(writeBrowserCaptureFile(alias, report)).rejects.toMatchObject({ code: 'EEXIST' })
  expect(await readFile(path)).toEqual(Buffer.from(data, 'base64'))
  expect(browserCaptureCliMetadata(report)).toMatchObject({ result: { image: { width: 1 }, source: { hostOverlays: 'excluded' } }, runOperation: report.runOperation })
  expect(JSON.stringify(browserCaptureCliMetadata(report))).not.toContain(data)
})

it('keeps the original failed program and refuses malformed pixels without publishing a new file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'amux-capture-')); directories.push(dir)
  const indeterminate = { ...report, outcome: { kind: 'indeterminate' } }
  const read = vi.fn()
  await expect(resolveBrowserCaptureReport(indeterminate, target, read)).rejects.toMatchObject({
    code: 'BROWSER_CAPTURE_UNAVAILABLE', message: expect.stringContaining('no confirmed result')
  })
  expect(read).not.toHaveBeenCalled()
  await expect(writeBrowserCaptureFile(join(dir, 'bad.png'), indeterminate)).rejects.toMatchObject({ code: 'BROWSER_CAPTURE_UNAVAILABLE' })
  await expect(writeBrowserCaptureFile(join(dir, 'bad.png'), { ...report, result: { ...capture, image: { ...capture.image, width: 2 } } })).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
  await expect(readFile(join(dir, 'bad.png'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('exports a retained large screenshot through bounded reads of its original result without recapture', async () => {
  const largeCapture = { ...capture, source: { ...capture.source, fixtureText: '界🙂'.repeat(20000) } }
  const { original, read } = retained(largeCapture)
  const reference = original.result
  const resolved = await resolveBrowserCaptureReport({ ...original, result: { ...reference, captureProof: 'test-proof' } }, target, read)
  expect(resolved).toEqual({ ...report, result: largeCapture, resultArtifact: reference })
  expect(original.result).toBe(reference)
  expect(read).toHaveBeenCalledTimes(3)
  const requests = read.mock.calls.map(([params]) => params)
  expect(requests.every(params => params.browserId === target.browserId && typeof params.code === 'object' && params.code.kind === 'capture-read')).toBe(true)
  expect(new Set([target.operationId, ...requests.map(params => params.operationId)]).size).toBe(requests.length + 1)
  const dir = await mkdtemp(join(tmpdir(), 'amux-capture-')); directories.push(dir)
  const path = join(dir, 'large.png'); await writeBrowserCaptureFile(path, resolved)
  expect(await readFile(path)).toEqual(Buffer.from(data, 'base64'))
  expect(browserCaptureCliMetadata(resolved)).toMatchObject({ resultArtifact: reference, result: { image: { width: 1 } } })
})

it('leaves inline results alone and never reads a different Browser or operation', async () => {
  const { original, read } = retained(capture)
  expect(await resolveBrowserCaptureReport(report, target, read)).toBe(report)
  await expect(resolveBrowserCaptureReport({ ...report, runOperation: { ...report.runOperation, browserId: 'other-page' } },
    target, read)).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
  for (const change of [{ browserId: 'other-page' }, { operationId: 'other-operation' }]) {
    const result = { ...original.result, ...change }
    await expect(resolveBrowserCaptureReport({ ...original, result }, target, read)).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
  }
  expect(read).not.toHaveBeenCalled()
})

it.each(['read operation', 'read Browser', 'empty chunk', 'invalid JSON', 'decoded page'])('rejects an incorrect %s without a second read', async fault => {
  const { original, read } = retained(fault === 'decoded page' ? { ...capture, browserId: 'other-page' } : capture)
  await expect(resolveBrowserCaptureReport(original, target, async params => {
    const response = await read(params)
    if (fault === 'read operation') response.runOperation.id = target.operationId
    if (fault === 'read Browser') response.runOperation.browserId = 'other-page'
    if (fault === 'invalid JSON') response.result.data = Buffer.alloc(response.result.returnedBytes).toString('base64')
    if (fault === 'empty chunk') Object.assign(response.result, { data: '', returnedBytes: 0, nextOffset: 0 })
    return response
  })).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
  expect(read).toHaveBeenCalledTimes(1)
})

it('preserves the requested read identity and outcome when continuation is unavailable', async () => {
  const { original } = retained(capture)
  const outcome = { kind: 'script-failed', message: 'Original result was evicted' }
  const read = vi.fn(async ({ browserId, operationId }: typeof target) => ({ outcome, runOperation: { browserId, id: operationId } }))
  const failed = resolveBrowserCaptureReport(original, target, read)
  const readOperationId = read.mock.calls[0]![0].operationId
  await expect(failed).rejects.toMatchObject({
    code: 'BROWSER_CAPTURE_RESULT_READ_FAILED', message: expect.stringContaining(readOperationId),
    detail: JSON.stringify({ readOperationId, outcome })
  })
  expect(read).toHaveBeenCalledTimes(1)
})

it('reports an unconfirmed read with its own ID without recapturing the page', async () => {
  const { original } = retained(capture)
  const read = vi.fn(async (_request: typeof target) => { throw new Error('connection closed') })
  const failed = resolveBrowserCaptureReport(original, target, read)
  const { operationId } = read.mock.calls[0]![0]
  await expect(failed).rejects.toMatchObject({
    code: 'BROWSER_CAPTURE_RESULT_READ_FAILED', message: expect.stringContaining(operationId + ' is unconfirmed')
  })
  expect(read).toHaveBeenCalledTimes(1)
})

it.each(['wrong operation', 'wrong page', 'valid PNG', 'valid HAR', 'retained HAR'])('checks the Browser export through the CLI and RPC: %s', async scenario => {
  const isHar = scenario === 'valid HAR' || scenario === 'retained HAR'
  const har = { log: { version: '1.2', entries: [], _capture: { content: 'metadata-only' } } }
  const png = scenario === 'wrong page' ? { ...capture, browserId: 'other-page' } : capture
  const { original, read } = retained(har)
  const probe = new ObjectCliProbe(async ({ params }) => {
    const request = params as typeof target & { code: string | import('../src/browser-screenshot.js').BrowserScreenshot }
    const result = request.operationId !== target.operationId ? (await read(request)).result
      : scenario === 'retained HAR' ? original.result : isHar ? har : png
    return {
      outcome: report.outcome, logs: [], result,
      runOperation: { id: scenario === 'wrong operation' ? 'other-operation' : request.operationId,
        browserId: capture.browserId, operator: { id: 'caller', name: 'Operator' }, startedAt: 1, finishedAt: 2,
        phase: 'completed', summary: 'Capture complete', url: 'about:blank', steps: [] }
    }
  })
  await probe.start()
  try {
    const path = join(probe.root, isHar ? 'page.har' : 'page.png')
    const result = await runSourceObjectCli(['--endpoint', 'unix:' + probe.socketPath, 'browser', isHar ? 'run' : 'capture',
      '--browser', target.browserId, '--operation-id', target.operationId, '--output', path], probe.environment(),
      isHar ? 'return await finishHarCapture()' : '', undefined, new URL('./helpers/prompt-receipt-source-loader.mjs', import.meta.url))
    expect(probe.requests[0], result.stderr).toMatchObject({ method: 'browser.run', params: target })
    expect(probe.requests).toHaveLength(scenario === 'retained HAR' ? 2 : 1)
    expect(result.stdout).not.toContain(data)
    const receipt = JSON.parse(result.stdout)
    if (scenario === 'wrong operation' || scenario === 'wrong page') {
      expect(receipt).toMatchObject({ ok: false, operationId: target.operationId, outputError: { code: 'CONTROL_PROTOCOL_ERROR' } })
      expect(result.code).toBe(1)
      await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
    } else {
      expect(receipt).toMatchObject({ ok: true, operationId: target.operationId, output: { path } })
      expect(result.code).toBe(0)
      if (isHar) expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(har)
      else expect(await readFile(path)).toEqual(Buffer.from(data, 'base64'))
    }
  } finally { await probe.stop() }
}, 30_000)
