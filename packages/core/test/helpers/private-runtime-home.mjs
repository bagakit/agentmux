// The OS account home is deliberately independent of HOME in production.
// Keep the peer ownership locks of a private child in its disposable home too.
import os from 'node:os'
import { syncBuiltinESMExports } from 'node:module'
import { isAbsolute } from 'node:path'

const home = process.env.HOME
const info = os.userInfo
if (!home || !isAbsolute(home) || home === info().homedir) throw new Error('A private Runtime requires an isolated account home')
os.userInfo = options => ({ ...info(options), homedir: options?.encoding === 'buffer' ? Buffer.from(home) : home })
syncBuiltinESMExports()
