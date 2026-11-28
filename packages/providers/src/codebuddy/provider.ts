import { standardAcpProvider } from '../acp/standard-provider.js'

export const codebuddy = standardAcpProvider({
  id: 'codebuddy', label: 'CodeBuddy Code', executable: 'codebuddy', args: ['--acp']
})
