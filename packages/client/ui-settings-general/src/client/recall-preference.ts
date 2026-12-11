/** Host-backed recall preferences: the relevance judgment, and the account's own memory in shared projects. */

import { createSnapshotStore, type SnapshotStore } from '@aeven/client-store'
import type { SettingsScope } from '@aeven/client-ui-settings/client'
import type { MemoryRecallSettings } from '../recall-settings.ts'

/** Live state of one boolean recall preference, consumed by its Settings row. */
export class RecallPreferencePolicy {
  /** Reactive current preference; off before Host settings arrive. */
  readonly enabled: SnapshotStore<boolean> = createSnapshotStore(false)

  /* jscpd:ignore-start -- mirrors DeveloperModePolicy: one boolean preference per Host settings namespace. */
  /**
   * @param host - the account's durable recall scope.
   * @param field - the preference this policy holds.
   */
  constructor(private readonly host: SettingsScope<MemoryRecallSettings>, private readonly field: keyof MemoryRecallSettings) {
    host.subscribe(() => { this.adopt() })
    this.adopt()
  }

  /**
   * Publish and persist one explicit user choice.
   * @param enabled - the preference's new value.
   */
  setEnabled(enabled: boolean): void {
    if (this.enabled.getSnapshot() === enabled) return
    this.enabled.set(enabled)
    void this.host.set(this.field, enabled)
  }

  /** Adopt the latest accepted Host section without writing it back. */
  private adopt(): void {
    const value = this.host.getSnapshot().value?.[this.field]
    if (value === undefined || this.enabled.getSnapshot() === value) return
    this.enabled.set(value)
  }
  /* jscpd:ignore-end */
}
