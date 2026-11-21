export const ACP_INTERACTION_OPTION = {
  id: 'interaction', label: 'Interaction', description: 'Choose the terminal or a structured ACP session.',
  choices: [
    { id: 'terminal', label: 'Terminal', argv: [] },
    { id: 'acp', label: 'ACP', description: 'Open a structured session.', argv: [] }
  ]
} as const
