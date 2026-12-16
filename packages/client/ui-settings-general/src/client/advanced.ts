/** Host-backed Advanced switch of Settings › General. */

import { createSnapshotStore, type SnapshotStore } from '@aeven/client-store'
import type { SettingsScope } from '@aeven/client-ui-settings/client'
import { ADVANCED_OPEN_FIELD, type AdvancedSettings } from '../advanced-settings.ts'

/** Live Advanced switch consumed by its heading. */
export class AdvancedPolicy {
  /** Reactive current choice; closed before Host settings arrive. */
  readonly open: SnapshotStore<boolean> = createSnapshotStore(false)

  /* jscpd:ignore-start -- mirrors DeveloperModePolicy: one boolean preference per Host settings namespace. */
  /**
   * @param host - durable Advanced scope.
   */
  constructor(private readonly host: SettingsScope<AdvancedSettings>) {
    host.subscribe(() => { this.adopt() })
    this.adopt()
  }

  /**
   * Publish and persist one explicit user choice.
   * @param open - whether the Advanced rows show.
   */
  setOpen(open: boolean): void {
    if (this.open.getSnapshot() === open) return
    this.open.set(open)
    void this.host.set(ADVANCED_OPEN_FIELD, open)
  }

  /** Adopt the latest accepted Host section without writing it back. */
  private adopt(): void {
    const section = this.host.getSnapshot().value
    if (section === undefined || this.open.getSnapshot() === section.open) return
    this.open.set(section.open)
  }
  /* jscpd:ignore-end */
}
