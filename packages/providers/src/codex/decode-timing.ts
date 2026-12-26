import { createHash } from 'node:crypto'
import { Transform } from 'node:stream'
import { parse } from 'smol-toml'
import { codexConfigValue } from './launch-options.js'

export const codexTimingConfig = { 'features.runtime_metrics': true } as const

const target = 'codex_api::responses_websocket_timing'
const message = 'responses websocket timing'
const maxLine = 64 * 1024
const objectStart = '{'.charCodeAt(0)

/** Match the native receipt without exporting any of its identifiers. */
export function codexTimingKey(threadId: unknown, turnId: unknown, responseId: unknown): string | undefined {
  const identity = [threadId, turnId, responseId]
  if (!identity.every(value => typeof value === 'string' && value.length > 0 && value.length <= 512 &&
    /^[!-~]+$/u.test(value))) return
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex')
}

/** Respect an explicit opt-out without treating unrelated features as one. */
function allowsTiming(config: string) {
  const key = config.split('=', 1)[0]?.replace(/[\s'"]/gu, '')
  if (key !== 'features' && key !== 'features.runtime_metrics') return true
  try {
    const { features } = parse(config)
    if (!features || typeof features !== 'object' || Array.isArray(features) || features instanceof Date) return false
    return features.runtime_metrics === true || features.runtime_metrics === undefined
  } catch { return false }
}

/** Add defaults only for the private backend. Leave caller-owned filters intact. */
export function codexTimingOptions(args: readonly string[], env: NodeJS.ProcessEnv) {
  if (env.LOG_FORMAT !== undefined && env.LOG_FORMAT !== 'json') return
  if (env.RUST_LOG !== undefined && env.LOG_FORMAT === undefined) return
  for (const [index, arg] of args.entries()) {
    if (arg === '--disable=runtime_metrics' || arg === '--disable' && args[index + 1] === 'runtime_metrics') return
    const config = codexConfigValue(arg, args[index + 1])
    if (config !== undefined && !allowsTiming(config)) return
  }
  return {
    env: { ...env, LOG_FORMAT: 'json', RUST_LOG: env.RUST_LOG ?? 'error,codex_app_server::legacy_cli=warn,' + target + '=trace' },
    config: codexTimingConfig
  }
}

type Report = (key: string, generationMs: number, engineMs: number) => void

function consume(line: Buffer, report: Report): boolean {
  if (!line.includes(target) && !line.includes(message)) return false
  try {
    const log = JSON.parse(line.toString('utf8'))
    if (log?.target !== target) return false
    const fields = log.fields
    if (fields?.warmup !== false || typeof fields.payload !== 'string') return true
    const event = JSON.parse(fields.payload)
    if (event?.type !== 'responsesapi.websocket_timing') return true
    const metrics = event.timing_metrics
    const path = metrics?.critical_path
    if (path?.scope !== 'response' || path.num_engine_calls !== 1) return true
    const generation = path.sampling_and_stream_total_ms, total = path.engine_iapi_total_ms
    const key = codexTimingKey(fields.thread_id, fields.turn_id, metrics.response_id)
    if (key && Number.isFinite(generation) && Number.isFinite(total) && generation > 0 && generation <= total && total <= Number.MAX_SAFE_INTEGER) {
      report(key, generation, total)
    }
  } catch { /* A damaged envelope or failed observer must not reach the PTY. */ }
  return true
}

/** Native JSON traces put fields.message before the variable payload and
 * target after it. Bound only that candidate line, never unrelated diagnostics. */
export function codexTimingStream(report: Report) {
  const pending = Buffer.allocUnsafe(maxLine)
  let length = 0, mode: 'buffer' | 'pass' | 'discard' = 'buffer'
  function finish(stream: Transform) {
    const line = pending.subarray(0, length)
    if (length && !consume(line, report)) stream.push(Buffer.from(line))
    length = 0
  }
  const stream = new Transform({
    transform(bytes: Buffer, _encoding, done) {
      for (let start = 0; start < bytes.length;) {
        const newline = bytes.indexOf(10, start)
        const end = newline < 0 ? bytes.length : newline + 1
        if (!length && mode === 'buffer' && bytes[start] !== objectStart) mode = 'pass'
        if (mode === 'buffer') {
          const count = bytes.copy(pending, length, start, end)
          length += count
          if (count < end - start) {
            mode = pending.includes(message) || pending.includes(target) ? 'discard' : 'pass'
            if (mode === 'pass') this.push(Buffer.from(pending))
            length = 0
            start += count
          }
        }
        if (mode === 'pass' && start < end) this.push(bytes.subarray(start, end))
        if (newline >= 0) { finish(this); mode = 'buffer' }
        start = end
      }
      done()
    },
    flush(done) { finish(this); done() }
  })
  // A native startup diagnostic may end without a newline. Preserve its bytes
  // before the terminal stops receiving background server diagnostics.
  return Object.assign(stream, { finishPreparation: () => finish(stream) })
}
