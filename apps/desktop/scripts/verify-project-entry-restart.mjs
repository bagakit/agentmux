import { verifyTopicsLayoutRestart } from './verify-topics-layout-restart.mjs'
await verifyTopicsLayoutRestart({ projectEntry: true, evidencePath: process.argv[2] })
