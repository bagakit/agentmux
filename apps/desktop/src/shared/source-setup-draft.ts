import { z } from 'zod'

const id = z.string().min(1)
const retention = z.enum(['metadata', 'full'])
const source = z.strictObject({ adapterId: id, accountId: id, channelId: id })

// Private input for the primary Desktop's local Sources pane. No credentials,
// verification result, grant, query history or execution requests belong here.
const schema = z.strictObject({
  revision: id,
  draft: z.strictObject({
    adding: z.strictObject({
      adapterId: id,
      accountId: id,
      fromFile: z.boolean(),
    document: z.literal(true).optional(),
      chats: z.array(z.strictObject({ channelId: id, name: z.string().optional() }).transform(({ channelId, name }) => ({ channelId, ...(name && { name }) }))),
      manual: z.string().optional(),
      policy: z.strictObject({ enabled: z.boolean(), continuous: z.boolean(), retention, initialHistory: z.literal('all').optional() })
    }).nullable(),
    selected: z.array(z.strictObject({ source, retention, displayName: z.string().optional() }).transform(({ source, retention, displayName }) => ({ source, retention, ...(displayName && { displayName }) })))
  })
})

export type SavedSourceSetupDraft = z.infer<typeof schema>
export type SourceSetupDraft = SavedSourceSetupDraft['draft']
export type PendingSourceSetup = NonNullable<SourceSetupDraft['adding']>

export function readSourceSetupDraft(value: unknown): SavedSourceSetupDraft {
  const result = schema.safeParse(value)
  if (!result.success) throw new Error('The original source draft could not be verified. Its saved data is retained.')
  return result.data
}
