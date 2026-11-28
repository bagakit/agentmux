import { standardAcpProvider } from '../acp/standard-provider.js'

export const autohand = standardAcpProvider({
  id: 'autohand', label: 'Autohand', executable: 'autohand', args: ['--acp']
})
