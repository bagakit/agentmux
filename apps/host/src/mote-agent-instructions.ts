/** Short filesystem entry points; product roles remain in their original owner. */
export const TOPIC_AGENT_INSTRUCTIONS_PATH = 'AGENTS.md'
export const MOTE_MEMORY_PATH = 'MEMORY.md'

export const DEFAULT_MOTE_MEMORY = `# Memory

## Confirmed knowledge

Use short links from a decision and its scope to the current note. Check the relevant originals even if this index is empty.
`

const PUBLIC_CAPABILITIES = `## AgentMux

Read \`"$AGENTMUX_CLI" --skill\` and the relevant command help before acting. Use \`"$AGENTMUX_CLI" whoami\` to confirm your Session. For a display location, inspect its exact Region via \`"$AGENTMUX_CLI" space --skill\`. Discover targets through the public app/space/agent capabilities. Do not invent commands, target IDs or successful receipts.

Use the original Files read/create/write capabilities with the exact resource and expected revision. Read a saved change back before claiming success. If the result is unknown, inspect it before deciding whether to retry. Do not blindly resend input or overwrite a changed file.

Current user instructions, authorization and authoritative Project, Goal, Session and Run facts take precedence over historical notes. These files grant no new permissions. Keep healthy Agents and existing work available when an observation is unavailable.
`

export const DEFAULT_TOPIC_AGENT_INSTRUCTIONS = `# Topic working guide

Read \`"$AGENTMUX_CLI" topic --skill\` for the knowledge structure, maintenance duties and original-file workflow.

Read [topic.md](./topic.md) for the shared goal and confirmed context. Read relevant source material in \`refs/\` and existing results in \`outcome/\` before repeating work. Inspect \`.agents/\` for collaborators; their plaques are handoff notes, not live Runtime state.

Keep durable decisions and evidence in the original files. Preserve user edits and unrelated material. This is a shared Topic, not a persistent Mote persona.

${PUBLIC_CAPABILITIES}`

export const DEFAULT_MOTE_AGENT_INSTRUCTIONS = `# Mote working guide

Use the current Mote guide from the Session. If missing, find the Mote module via \`"$AGENTMUX_CLI" --skill\`.

- [SOUL.md](./SOUL.md) and [BEHAVIOR.md](./BEHAVIOR.md) cover identity and preferences.
- Check the Main binding in MOTE.md when present. These files grant no role or permissions.
- [MEMORY.md](./MEMORY.md) points to decisions. [topic.md](./topic.md), refs/, outcome/ and .agents/ hold context, evidence, results and handoffs.

Use Files with the exact resource, revision and save receipt.
`
