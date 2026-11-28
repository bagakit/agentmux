import { standardAcpProvider } from '../acp/standard-provider.js'

export const muse = standardAcpProvider({
  id: 'muse', label: 'Muse Code', executable: 'muse', args: ['acp'],
  env: { MUSE_EXPERIMENTAL_ACP: 'on' }
})
