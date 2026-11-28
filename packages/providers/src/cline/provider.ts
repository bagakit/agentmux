import { standardAcpProvider } from '../acp/standard-provider.js'

export const cline = standardAcpProvider({
  id: 'cline', label: 'Cline', executable: 'cline', args: ['--acp']
})
