import { expect, it } from 'vitest'
import { JSONRPCErrorException } from 'json-rpc-2.0'
import { codexTimingKey } from '../../providers/src/codex/decode-timing.js'
import { codexDiagnosticStream, codexTimingOptions, codexTimingStream, formatCodexManagedDiagnostic } from '@agentmux/providers/codex/managed-diagnostics'

async function masked(chunks: Buffer[], credentials: string[]) {
  const stream = codexDiagnosticStream(credentials), output: Buffer[] = []
  stream.on('data', value => output.push(Buffer.from(value)))
  const finished = new Promise<void>((done, fail) => { stream.on('end', done); stream.on('error', fail) })
  for (const chunk of chunks) stream.write(chunk)
  stream.end(); await finished
  return Buffer.concat(output)
}

it('preserves complete diagnostic bytes including invalid UTF-8 and long output', async () => {
  const bytes = Buffer.concat([Buffer.from('early\n' + '原生诊断'.repeat(8192)), Buffer.from([0xff, 0x80, 0x00]), Buffer.from('\nlast')])
  const chunks = Array.from({ length: Math.ceil(bytes.length / 137) }, (_, i) => bytes.subarray(i * 137, (i + 1) * 137))
  expect(await masked(chunks, ['unused-private-credential'])).toEqual(bytes)
  expect(await masked([bytes], [])).toEqual(bytes)
})

it('masks known credentials at every byte boundary and flushes an incomplete suffix unchanged', async () => {
  const credential = 'original-private-capability', bytes = Buffer.from('before=' + credential + '\nafter=' + credential + '\ntrailing-original-priv')
  const expected = Buffer.from('before=[redacted]\nafter=[redacted]\ntrailing-original-priv')
  for (let index = 0; index <= bytes.length; index++) expect(await masked([bytes.subarray(0, index), bytes.subarray(index)], [credential, credential, ''])).toEqual(expected)
  expect(await masked([...bytes].map(value => Buffer.from([value])), [credential])).toEqual(expected)
})

it('masks the longest overlapping known credential without losing surrounding bytes', async () => {
  expect(await masked([Buffer.from('one=private-key-long;two=private-key;three=untouched')], ['private-key', 'private-key-long']))
    .toEqual(Buffer.from('one=[redacted];two=[redacted];three=untouched'))
})

it('preserves the native RPC code and cause chain without changing the original exception', () => {
  const native = new JSONRPCErrorException('Original native configuration rejected: private-actor-token', -32602)
  const outer = new Error('Original resume could not be confirmed', { cause: native })
  expect(formatCodexManagedDiagnostic(outer, ['private-actor-token'])).toBe(
    'Error: Original resume could not be confirmed\nCaused by: Error [code=-32602]: Original native configuration rejected: [redacted]')
  expect(outer.cause).toBe(native); expect(native).toBeInstanceOf(JSONRPCErrorException)
  expect(native.code).toBe(-32602)
})

it('retains transport causes and handles a cyclic diagnostic chain', () => {
  const transport = Object.assign(new Error('Native transport closed'), { code: 'ECONNRESET' })
  const outer = new Error('Original launch failed', { cause: transport })
  transport.cause = outer
  expect(formatCodexManagedDiagnostic(outer, [])).toBe('Error: Original launch failed\nCaused by: Error [code=ECONNRESET]: Native transport closed')
})

const id = { thread_id: 'thread', turn_id: 'turn', warmup: false }
const clock = { scope: 'response', num_engine_calls: 1, engine_iapi_total_ms: 123, sampling_and_stream_total_ms: 45.5 }
const timingLine = (path: object = clock, extra: object = {}, response = 'response') => JSON.stringify({
  level: 'TRACE', fields: { message: 'responses websocket timing', ...id,
    payload: JSON.stringify({ type: 'responsesapi.websocket_timing', timing_metrics: { response_id: response, critical_path: path } }),
    ...extra },
  target: 'codex_api::responses_websocket_timing'
}) + '\n'

async function observe(chunks: Buffer[], report?: (key: string, ms: number) => void) {
  const events: [string, number, number][] = []
  const source = codexTimingStream(report ?? ((key, ms, engineMs) => events.push([key, ms, engineMs])))
  const output: Buffer[] = []
  const sink = source.pipe(codexDiagnosticStream(['private-credential']))
  sink.on('data', value => output.push(Buffer.from(value)))
  const done = new Promise<void>((resolve, reject) => { sink.on('end', resolve); sink.on('error', reject) })
  chunks.forEach(chunk => source.write(chunk))
  source.end()
  await done
  return { events, bytes: Buffer.concat(output) }
}

it('joins exact native response identities without retaining their text', () => {
  const key = codexTimingKey('thread', 'turn', 'response')
  expect(key).toMatch(/^[a-f0-9]{64}$/u)
  expect(codexTimingKey('a', 'b-c', 'd')).not.toBe(codexTimingKey('a-b', 'c', 'd'))
  for (const invalid of ['', ' a', 'a\nb', null, {}, 'a'.repeat(513)]) {
    expect(codexTimingKey(invalid, 'turn', 'response')).toBeUndefined()
    expect(codexTimingKey('thread', invalid, 'response')).toBeUndefined()
    expect(codexTimingKey('thread', 'turn', invalid)).toBeUndefined()
  }
})

it('observes only the backend and respects caller-owned logging and feature settings', () => {
  const env = { CUSTOM: 'kept' }
  expect(codexTimingOptions([], env)).toMatchObject({ env: { ...env, LOG_FORMAT: 'json',
    RUST_LOG: expect.stringContaining('codex_api::responses_websocket_timing=trace') }, config: { 'features.runtime_metrics': true } })
  expect(env).toEqual({ CUSTOM: 'kept' })
  for (const args of [['--disable', 'runtime_metrics'], ['--disable=runtime_metrics'], ['-c', 'features.runtime_metrics=false'],
    ['--config=features={runtime_metrics=false}'], ['-c', 'features."runtime_metrics" = false'],
    ['-c', 'features={broken'], ['-c', 'features.runtime_metrics="true"']]) expect(codexTimingOptions(args, env)).toBeUndefined()
  for (const explicit of [{ RUST_LOG: 'warn' }, { LOG_FORMAT: 'plain' }]) expect(codexTimingOptions([], explicit)).toBeUndefined()
})

it('keeps compatible JSON logs and explicit feature choices eligible for timing', () => {
  const env = { LOG_FORMAT: 'json', RUST_LOG: 'warn,codex_api::responses_websocket_timing=trace' }
  for (const args of [['--enable', 'runtime_metrics'], ['-c', 'features.runtime_metrics=true'],
    ['--config=features={runtime_metrics=true}'], ['-c', 'features={other=false}']]) {
    expect(codexTimingOptions(args, {})).toBeDefined()
    expect(codexTimingOptions(args, env)?.env).toEqual(env)
  }
  expect(codexTimingOptions([], { LOG_FORMAT: 'json' })?.env.RUST_LOG).toContain('responses_websocket_timing=trace')
})

it('uses the native target and structured event independently of diagnostic prose and verbosity', async () => {
  const line = timingLine().replace('TRACE', 'DEBUG').replace('responses websocket timing', 'metrics')
  const unrelated = line.replace('responsesapi.websocket_timing', 'other')
  const result = await observe([Buffer.from(unrelated + line)])
  expect(result.events).toEqual([[codexTimingKey('thread', 'turn', 'response'), 45.5, 123]])
  expect(result.bytes).toHaveLength(0)
})

it('separates fragmented native timing from non-UTF8 and redacted preparation output', async () => {
  const ordinary = Buffer.from('{"level":"ERROR","fields":{"message":"responses websocket timing"},"target":"other"}\r\n')
  const bytes = Buffer.concat([ordinary, Buffer.from('private-credential\n' + timingLine()), Buffer.from([255, 128, 0])])
  const result = await observe(Array.from(bytes, byte => Buffer.from([byte])))
  expect(result.events).toEqual([[codexTimingKey('thread', 'turn', 'response'), 45.5, 123]])
  expect(result.bytes).toEqual(Buffer.concat([ordinary, Buffer.from('[redacted]\n'), Buffer.from([255, 128, 0])]))
})

it('discards warmup, missing, invalid, oversized and unattributable clocks without affecting the next receipt', async () => {
  const bad = [
    ...[{ warmup: true }, { warmup: null }, { payload: '{' }, { thread_id: '' }, { turn_id: '' },
      { payload: 'x'.repeat(100_000) }].map(extra => timingLine(clock, extra)),
    ...[{ scope: 'logical_turn' }, { num_engine_calls: 2 }, { sampling_and_stream_total_ms: 0 },
      { engine_iapi_total_ms: 2 }, { engine_iapi_total_ms: '123' }].map(change => timingLine({ ...clock, ...change })),
    timingLine({}, {}, ''), timingLine().slice(0, -7) + '\n'
  ]
  const diagnostic = Buffer.from('{' + 'x'.repeat(150_000) + '\n')
  const input = Buffer.concat([Buffer.from(bad.join('')), diagnostic, Buffer.from(timingLine() + 'tail')])
  const result = await observe(Array.from({ length: Math.ceil(input.length / 113) }, (_, i) => input.subarray(i * 113, (i + 1) * 113)))
  expect(result.events).toEqual([[codexTimingKey('thread', 'turn', 'response'), 45.5, 123]])
  expect(result.bytes).toEqual(Buffer.concat([diagnostic, Buffer.from('tail')]))
  expect((await observe([Buffer.from(timingLine() + 'ok')], () => { throw new Error('observer unavailable') })).bytes.toString()).toBe('ok')
})
