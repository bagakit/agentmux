import type { ConnectionApiDescription, ConnectionApiImageBody, ConnectionApiImageInput, ConnectionApiRequest, ConnectionApiResponseBody, ConnectionConfig } from '@agentmux/core/connections'

/** Private original Host boundary. Authentication material never becomes a public DTO. */
export interface ConnectionApiAdapter {
  readonly meetings?: import('./meeting.js').MeetingAdapter
  readonly description: ConnectionApiDescription
  /** Pure native path/format eligibility check before resolving credentials. */
  validate(request: ConnectionApiRequest): void
  /** Confirm the platform subject before admitting an operation that will use it. */
  authenticate?(config: ConnectionConfig, credential: string): Promise<void>
  request(config: ConnectionConfig, credential: string, request: ConnectionApiRequest, context: {
    /** Register actual SDK authentication values for the one central Host outcome redactor. */
    protect(value: string): void
  }): Promise<{ status: number; body: ConnectionApiResponseBody }>
  readMessageImage?(config: ConnectionConfig, credential: string, externalConversationId: string, input: ConnectionApiImageInput,
    context: { assertCurrent(): Promise<void>; signal?: AbortSignal }): Promise<ConnectionApiImageBody>
}
