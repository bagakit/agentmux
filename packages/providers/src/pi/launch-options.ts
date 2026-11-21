export const PI_RPC_PROTOCOL = 'pi-rpc'

export const PI_LAUNCH_OPTIONS = [{
  id: 'interaction', label: 'Interaction', description: 'Choose Pi’s terminal or native RPC session.',
  choices: [
    { id: 'terminal', label: 'Terminal', argv: [] },
    { id: 'rpc', label: 'RPC', description: 'Open a session with Pi’s native RPC protocol.', argv: [] }
  ]
}] as const

export function buildPiRpcLaunchArgs(args: readonly string[], sessionFile?: string): string[] {
  return [...args, '--mode', 'rpc', ...(sessionFile ? ['--session', sessionFile] : [])]
}
