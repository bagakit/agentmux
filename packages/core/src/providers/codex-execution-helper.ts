import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocketServer } from 'ws'
import { buildCodexNativeExecutorLaunchSpec, parseCodexExecutionMessage } from '@agentmux/providers/codex/execution-protocol'
import { fileURLToPath } from 'node:url'
import type { AgentExecutionHelperContext, AgentExecutionHelperLaunchPlan } from '../agent-execution-helper.js'
import { resolveHostExecutable } from '../executable-probe.js'
import { runProcess } from '../process-runner.js'
import { validateCodexExecutionRunConfiguration } from './codex-execution-run.js'

type ProbeContext = { workspacePath?: string; env: Readonly<NodeJS.ProcessEnv> }

// The Agent must actually select the requested remote transport. A local
// executor fallback would run tools on the wrong Host. No live bridge, user
// configuration, thread, tool request or permission is used by this check.
async function observesEnvironmentSelector(executable: string, options: ProbeContext): Promise<boolean> {
  const home = await mkdtemp(join(tmpdir(), 'amux-execution-'))
  const path = '/' + randomUUID()
  const endpoint = new WebSocketServer({ host: '127.0.0.1', port: 0, path, maxPayload: 65536 })
  const controller = new AbortController()
  let selected = false
  try {
    await once(endpoint, 'listening')
    const address = endpoint.address()
    if (!address || typeof address === 'string') return false
    endpoint.on('connection', socket => {
      socket.on('error', () => socket.terminate())
      socket.once('message', data => {
        try {
          const packet = parseCodexExecutionMessage(JSON.parse(data.toString()))
          selected = packet.kind === 'request' && packet.intent.initialize === true && !packet.intent.resumeSessionId
        } catch { /* No native handshake. */ }
        controller.abort()
      })
    })
    await runProcess(executable, ['--no-daemon', 'app-server', '--listen', 'stdio://'], {
      env: { ...options.env, HOME: home, CODEX_HOME: home, CODEX_EXEC_SERVER_URL: 'ws://127.0.0.1:' + address.port + path,
        AGENTMUX_AGENT_CAPABILITY: undefined, AGENTMUX_AGENT_SESSION_ID: undefined },
      cwd: home, signal: controller.signal, timeoutMs: 5000, maxOutputBytes: 65536
    }).catch(error => { if (!controller.signal.aborted) throw error })
    return selected
  } finally {
    for (const socket of endpoint.clients) socket.terminate()
    await new Promise<void>(resolve => endpoint.close(() => resolve()))
    await rm(home, { recursive: true, force: true })
  }
}

export async function qualifyCodexExecutionExecutable(command: string, options: ProbeContext): Promise<string> {
  const executable = await resolveHostExecutable(command, options)
  if (!await observesEnvironmentSelector(executable, options)) throw new Error('The selected Agent did not confirm the native execution transport')
  return executable
}

async function executorCommand(context: AgentExecutionHelperContext): Promise<string> {
  const env = process.env
  const executable = await resolveHostExecutable(context.executable, { workspacePath: context.workspacePath, env })
  // Validate the flags without starting another executor. Only the original
  // helper owns the grant, live initialization and execution binding.
  const spec = buildCodexNativeExecutorLaunchSpec({ executable, cwd: context.workspacePath, concurrentRequests: 32 })
  const result = await runProcess(spec.program, [...spec.args, '--help'], { cwd: spec.cwd, env, timeoutMs: 2000, maxOutputBytes: 65536 })
  if (result.exitCode !== 0) throw new Error('The selected native executable does not accept the required exec-server invocation')
  return executable
}

/** Qualifies only this new helper operation; never restarts or replaces an Agent. */
export async function prepareCodexExecutionHelper(context: AgentExecutionHelperContext): Promise<AgentExecutionHelperLaunchPlan> {
  // The frontend is a Node relay; native CLI qualification belongs to its executor.
  const executable = context.role === 'executor'
    ? await executorCommand(context)
    : context.executable
  const configuration = { ...context, executable }
  validateCodexExecutionRunConfiguration(configuration)
  return {
    command: process.execPath,
    args: ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('./codex-execution-run.js', import.meta.url)), '--agentmux-execution-helper', JSON.stringify(configuration)],
    env: { ELECTRON_RUN_AS_NODE: '1' },
    notices: context.role === 'frontend' ? [
      { providerId: 'codex', role: 'frontend', capability: 'hooks', state: 'unqualified', code: 'CODEX_EXECUTION_HOOKS_UNQUALIFIED',
        message: 'Hooks have not been qualified for cross-Host native tool execution.', action: 'Qualify original Agent Host hook delivery before relying on hook observations.' },
      { providerId: 'codex', role: 'frontend', capability: 'skills', state: 'unverified', code: 'CODEX_EXECUTION_SKILLS_UNVERIFIED',
        message: 'Skill discovery across the Agent and resource Hosts has not been verified.', action: 'Verify the intended skill sources on their original Hosts.' },
    ] : [
      { providerId: 'codex', role: 'executor', capability: 'mcp', state: 'unsupported', code: 'CODEX_EXECUTION_MCP_UNSUPPORTED',
        message: 'MCP calls are not supported by this native tool execution transport.', action: 'Use a separately qualified Provider MCP capability for MCP calls.' },
      { providerId: 'codex', role: 'executor', capability: 'agent-control', state: 'unconfigured', code: 'AGENT_TOOL_CONTEXT_UNAVAILABLE',
        message: 'amux has no configured original Agent Host route or current credentials in native tool children.', action: 'Use the original Agent Host control endpoint until tool-side Agent control is configured.' },
    ],
  }
}
