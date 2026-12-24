/**
 * The account's choice to publish the question with a shared reply. `@aeven/host-message-share` registers the
 * section and reads it when it builds a snapshot; Settings › Appearance writes it here.
 */

import { createSnapshotStore, type SnapshotStore } from '@aeven/client-store'
import type { SettingsScope } from '@aeven/client-ui-settings/client'
import type { MessageShareSettings, MessageShareSettingsNamespace } from '@aeven/host-message-share/types'

/** Settings namespace of the account's share preferences, as `@aeven/host-message-share` registers it. */
export const MESSAGE_SHARE_SETTINGS_NAMESPACE: MessageShareSettingsNamespace = 'message-share'

export type { MessageShareSettings }

/** Live state of the question choice, read by the Settings row and the share dialog. */
export class IncludePromptPolicy {
  /** Reactive current choice; on before Host settings arrive, as the section's default is. */
  readonly enabled: SnapshotStore<boolean> = createSnapshotStore(true)

  /**
   * @param host - the account's durable share scope.
   */
  constructor(private readonly host: SettingsScope<MessageShareSettings>) {
    host.subscribe(() => { this.adopt() })
    this.adopt()
  }

  /**
   * Publish and persist one explicit choice.
   * @param enabled - whether shared links show the question.
   */
  setEnabled(enabled: boolean): void {
    if (this.enabled.getSnapshot() === enabled) return
    this.enabled.set(enabled)
    void this.host.set('includePrompt', enabled)
  }

  /** Adopt the latest accepted Host section without writing it back. */
  private adopt(): void {
    const value = this.host.getSnapshot().value?.includePrompt
    if (value === undefined || this.enabled.getSnapshot() === value) return
    this.enabled.set(value)
  }
}
