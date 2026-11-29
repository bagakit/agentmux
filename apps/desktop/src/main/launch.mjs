import { app } from 'electron'
import { realpathSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

// ConfigStore captures scratch at module evaluation. No product import, including
// a static shared chunk, may precede the private resource fixture's path checks.
if (process.env.AGENTMUX_DESKTOP_RESOURCE_REPORT) {
  const userData = process.env.AGENTMUX_DESKTOP_USER_DATA
  const runtime = process.env.AGENTMUX_RUNTIME_DIRECTORY
  if (app.isReady() || !userData || !isAbsolute(userData) || process.env.HOME !== join(userData, 'home') ||
      !runtime || !isAbsolute(runtime) || process.env.AGENTMUX_STATE_DIRECTORY !== join(runtime, 'state') ||
      process.env.AGENTMUX_AGENT_SESSION_STORE !== join(userData, 'agent-sessions.json')) {
    throw new Error('Private Desktop resource launch requires its original profile, Runtime and Store before app ready.')
  }
  const paths = { home: process.env.HOME, appData: join(userData, 'appData'), userData, sessionData: join(userData, 'sessionData') }
  for (const [name, path] of Object.entries(paths)) {
    if (realpathSync(path) !== path) throw new Error('Private Electron path was redirected: ' + name)
    app.setPath(name, path)
  }
  for (const [name, path] of Object.entries(paths)) {
    if (app.getPath(name) !== path) throw new Error('Private Electron path mismatch: ' + name)
  }
}

// Electron waits for the entry module. Keep startup handlers ahead of ready.
await import('./index.js')
