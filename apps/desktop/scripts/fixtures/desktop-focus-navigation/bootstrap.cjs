const { app } = require('electron')
const path = require('node:path')
const root = process.argv[3]
if (!root || !path.isAbsolute(root)) throw new Error('Missing private Focus profile')
for (const key of ['home', 'appData', 'userData', 'sessionData', 'cache']) {
  app.setPath(key, path.join(root, key))
  require('node:assert/strict').equal(app.getPath(key), path.join(root, key))
}
void import('./main.mjs').catch(error => { console.error(error); app.exit(1) })
