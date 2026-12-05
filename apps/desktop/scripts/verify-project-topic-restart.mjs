import { verifyTopicsLayoutRestart } from './verify-topics-layout-restart.mjs'
await verifyTopicsLayoutRestart({ project: true, evidencePath: process.argv[2] })
