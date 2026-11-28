// Keep the CLI parser and its Node dependencies out of startup and the Renderer.
// These reads accept no argv, endpoint or data carrier and never run a command.
export async function readCliCatalog() {
  const { agentMuxCliHelpCatalog } = await import('@agentmux/core/cli-help')
  return agentMuxCliHelpCatalog()
}

export async function readCliHelp(path: string, full: boolean): Promise<string | undefined> {
  const cli = await import('@agentmux/core/cli-help')
  return full ? cli.agentMuxCommandHelp(path, 'full') ?? undefined : cli.agentMuxCliHelpDetails(path)
}
