import { fileURLToPath } from 'node:url'

const protocol = fileURLToPath(new URL('../fixtures/codex-launch-protocol.cjs', import.meta.url))
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"

// Only the generator and the remote parser are available, never a real launch.
export function codexLaunchCli(version = 'codex-cli 1.0.0') {
  return `#!/bin/sh
if [ "$1" = --version ]; then echo ${quote(version)}; exit 0; fi
exec ${quote(process.execPath)} ${quote(protocol)} "$@"
`
}
