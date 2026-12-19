import { appendFileSync } from 'node:fs'

const [witness, native, ...prompts] = process.argv.slice(2)
appendFileSync(witness + '.starts', JSON.stringify({ pid: process.pid, native, prompts }) + '\n')
process.env.AGENTMUX_TEST_INPUT_WITNESS = witness
await import('./prompt-carrier-terminal.mjs')
