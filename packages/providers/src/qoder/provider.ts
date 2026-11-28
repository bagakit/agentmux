import { standardAcpProvider } from '../acp/standard-provider.js'

export const qoder = standardAcpProvider({
  id: 'qoder', label: 'Qoder CLI', executable: 'qodercli', args: ['--acp']
})
