/**
 * The account's choice to see a suggested next message. `@aeven/session-next-prompt` registers the section and reads
 * it after each turn; Settings › Appearance writes it here.
 */

import { createSnapshotStore, type SnapshotStore } from '@aeven/client-store'
import type { SettingsScope } from '@aeven/client-ui-settings/client'
import type { NextPromptSettings, NextPromptSettingsNamespace } from '@aeven/session-next-prompt/client'

/** Settings namespace of the choice, as `@aeven/session-next-prompt` registers it. */
export const NEXT_PROMPT_SETTINGS_NAMESPACE: NextPromptSettingsNamespace = 'next-prompt'

export type { NextPromptSettings }

/** Live state of the choice, read by the Settings row and the composer. */
export class NextPromptPolicy {
  /** Reactive current choice; on before Host settings arrive, as the section's default is. */
  readonly enabled: SnapshotStore<boolean> = createSnapshotStore(true)

  /* jscpd:ignore-start -- mirrors IncludePromptPolicy: one boolean preference per Host settings namespace. */
  /**
   * @param host - the account's durable scope.
   */
  constructor(private readonly host: SettingsScope<NextPromptSettings>) {
    host.subscribe(() => { this.adopt() })
    this.adopt()
  }

  /**
   * Publish and persist one explicit choice.
   * @param enabled - whether the composer suggests the next message.
   */
  setEnabled(enabled: boolean): void {
    if (this.enabled.getSnapshot() === enabled) return
    this.enabled.set(enabled)
    void this.host.set('enabled', enabled)
  }

  /** Adopt the latest accepted Host section without writing it back. */
  private adopt(): void {
    const value = this.host.getSnapshot().value?.enabled
    if (value === undefined || this.enabled.getSnapshot() === value) return
    this.enabled.set(value)
  }
  /* jscpd:ignore-end */
}
