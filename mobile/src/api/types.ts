/**
 * Wire types for Æven's Host RPC, multiplexed stream protocol, and auth API.
 * Mirrors `@aeven/api-session-controller`, `@aeven/api-workspace-controller`, and `@aeven/client-ui-auth-aeven`.
 */

/** Deployment facts injected into the Æven web index as `window.__AVN_AEVEN__`. */
export interface DeploymentConfig {
  readonly apiUrl?: string
  readonly googleOAuthUrl?: string
  readonly appleOAuthUrl?: string
  readonly xOAuthUrl?: string
  readonly passkeyOAuthUrl?: string
  readonly mediaUrl?: string
  readonly oauthFlow?: string
}

/** Signed-in Æven account profile (`/get-profile`). */
export interface UserProfile {
  readonly userId: string
  readonly displayName?: string
  readonly displayNameSet?: boolean
  readonly email?: string
  readonly imageUrl?: string
  readonly profile?: {
    readonly avatar?: {
      readonly url?: string
    }
  }
  readonly locale?: string
}

/** Resolve the user's avatar URL from either nested `profile.avatar.url` or top-level `imageUrl`. */
export function resolveAvatarUrl(user: UserProfile | null | undefined): string | undefined {
  const url = user?.profile?.avatar?.url ?? user?.imageUrl
  return typeof url === 'string' && url.length > 0 ? url : undefined
}

/** Persisted session summary from `session/list` and `session/control`. */
export interface SessionSummary {
  readonly sessionId: string
  readonly title?: string
  readonly updatedAt: number
  readonly createdAt?: number
  readonly running?: boolean
  readonly blank?: boolean
  readonly workspaceId?: string
  readonly archived?: boolean
  readonly trashedAt?: string | null
  readonly projections?: {
    readonly asOfSeq: number
    readonly values?: {
      readonly title?: string | null
      readonly schedule?: unknown
      readonly subagentTiming?: unknown
      readonly tokenUsage?: unknown
      readonly sessionListMetadata?: {
        readonly blank?: boolean
        readonly lastPromptAt?: number | null
      }
      readonly modelSelection?: ModelSelectionProjection
    }
  }
  readonly hints?: {
    readonly asOfSeq: number
    readonly values?: {
      readonly title?: string | null
      readonly sessionListMetadata?: {
        readonly blank?: boolean
        readonly lastPromptAt?: number | null
      }
      readonly modelSelection?: ModelSelectionProjection
    }
  }
}

/** Extract the best available human title for a session summary. */
export function resolveSessionTitle(summary: SessionSummary | undefined): string {
  const projected = summary?.projections?.values?.title ?? summary?.hints?.values?.title
  if (typeof projected === 'string' && projected.trim() !== '') return projected.trim()
  if (typeof summary?.title === 'string' && summary.title.trim() !== '') return summary.title.trim()
  return 'New chat'
}

/** Durable workspace projection from `workspace/follow`. */
export interface WorkspaceView {
  readonly workspaceId: string
  readonly isDefault: boolean
  readonly isBuiltIn: boolean
  readonly kind: 'folder' | 'virtual' | 'remote'
  readonly path: string | null
  readonly title: string
  readonly sessionIds: readonly string[]
  readonly shared: boolean
  readonly createdAt: string
  readonly updatedAt: string
  readonly trashedAt: string | null
}

/** Workspace follow stream frame (`workspace/follow`). */
export type WorkspaceFollowFrame =
  | {
    readonly type: 'baseline'
    readonly value: {
      readonly items: readonly WorkspaceView[]
      readonly archivedSessionIds: readonly string[]
      readonly trashedSessions?: readonly unknown[]
    }
  }
  | { readonly type: 'upsert'; readonly workspace: WorkspaceView }
  | { readonly type: 'remove'; readonly workspaceId: string }
  | { readonly type: 'order'; readonly workspaceIds: readonly string[] }
  | { readonly type: 'archived'; readonly archivedSessionIds: readonly string[] }
  | { readonly type: 'trashed'; readonly trashedSessions: readonly unknown[] }

/** Session control stream frame (`session/control`). */
export type SessionControlFrame =
  | {
    readonly type: 'baseline'
    readonly runningSessionIds?: readonly string[]
    readonly items?: readonly SessionSummary[]
    readonly projections?: Readonly<Record<string, { readonly asOfSeq: number; readonly values?: Readonly<Record<string, unknown>> }>>
  }
  | { readonly type: 'status'; readonly sessionId: string; readonly running: boolean }
  | { readonly type: 'added'; readonly summary: SessionSummary }
  | { readonly type: 'removed'; readonly sessionId: string }
  | { readonly type: 'activity'; readonly sessionId: string; readonly updatedAt: number }
  | { readonly type: 'projection'; readonly sessionId: string; readonly key: string; readonly value: unknown }

/** One content block in a user or assistant message. */
export type ContentBlock =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'reasoning'; readonly text: string }
  | { readonly type: 'tool-call'; readonly id: string; readonly name: string; readonly arguments: string }
  | { readonly type: 'tool-result'; readonly toolCallId: string; readonly content: readonly ContentBlock[]; readonly isError?: boolean }
  | { readonly type: 'image'; readonly attachment: { readonly attachmentId: string; readonly mediaType: string; readonly name?: string } }
  | { readonly type: 'file'; readonly attachment: { readonly attachmentId: string; readonly mediaType: string; readonly name: string } }

/** Streaming delta chunk emitted in `assistant/chunk` events. */
export type StreamChunk =
  | { readonly type: 'text-delta'; readonly text: string }
  | { readonly type: 'reasoning-delta'; readonly text: string }
  | { readonly type: 'tool-call-start'; readonly id: string; readonly name: string }
  | { readonly type: 'tool-call-delta'; readonly id: string; readonly argumentsDelta: string }
  | { readonly type: 'tool-call-end'; readonly id: string }

/** Raw session log event entry (matching `SessionWireEvent`). */
export interface SessionLogEntry {
  readonly seq: number
  readonly timestamp?: number
  readonly event: {
    readonly type: string
    readonly seq?: number
    readonly time?: number
    readonly data: Record<string, unknown>
  }
}

/** History record inside `session/follow` opening snapshot or `session/page`. */
export type SessionHistoryRecord =
  | { readonly type: 'event'; readonly event: SessionLogEntry['event'] }
  | { readonly type: 'chunks'; readonly event: SessionLogEntry['event'] }

/** Frame emitted by `session/follow`. */
export type SessionFollowFrame =
  | {
    readonly type: 'snapshot'
    readonly records: readonly SessionHistoryRecord[]
    readonly hasMore: boolean
  }
  | {
    readonly type: 'event'
    readonly event: SessionLogEntry['event']
  }

/** Normalized native chat message rendered by `MessageList`. */
export interface ChatMessage {
  readonly id: string
  readonly role: 'user' | 'assistant' | 'system'
  readonly text: string
  readonly reasoning?: string
  readonly tools?: readonly ToolCallView[]
  readonly streaming?: boolean
  readonly error?: string
  readonly timestamp?: number
}

/** Compact representation of a tool call inside an assistant turn. */
export interface ToolCallView {
  readonly id: string
  readonly name: string
  readonly done: boolean
  readonly isError?: boolean
  readonly outputPreview?: string
}

/** Model catalog entry from `session/modelCatalog`. */
export interface ModelCatalogEntry {
  readonly providerId: string
  readonly modelId: string
  readonly label?: string
  readonly providerLabel?: string
}

export interface ModelSelectionProjection {
  readonly active?: { readonly providerId?: string; readonly modelId?: string }
  readonly pending?: { readonly providerId?: string; readonly modelId?: string }
}

/** Host settings namespace view from `settings/describe`. */
export interface SettingsNamespaceSummary {
  readonly ns: string
  readonly applies?: string
  readonly value?: unknown
}
