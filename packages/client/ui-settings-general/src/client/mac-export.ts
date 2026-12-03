/** Host-backed preference whether this Mac makes Pages and Keynote files for the account's other devices. */

import { createSnapshotStore, type SnapshotStore } from '@aeven/client-store'
import type { SettingsScope } from '@aeven/client-ui-settings/client'
import { MAC_EXPORT_ALLOW_FIELD, type MacExportSettings } from '../mac-export-settings.ts'

/** Live Mac-export preference consumed by its Settings row. */
export class MacExportPolicy {
  /**
   * Reactive current preference; undefined while the Host offers no section, which is every Host but a Mac desktop
   * one, so the row stays hidden there.
   */
  readonly allowed: SnapshotStore<boolean | undefined> = createSnapshotStore<boolean | undefined>(undefined)

  /**
   * @param host - this Host's Mac-export scope.
   */
  constructor(private readonly host: SettingsScope<MacExportSettings>) {
    host.subscribe(() => { this.adopt() })
    this.adopt()
  }

  /**
   * Publish and persist one explicit user choice.
   * @param allowed - whether other devices of the account may ask this Mac for files.
   */
  setAllowed(allowed: boolean): void {
    if (this.allowed.getSnapshot() === allowed) return
    this.allowed.set(allowed)
    void this.host.set(MAC_EXPORT_ALLOW_FIELD, allowed)
  }

  /** Adopt the latest accepted Host section without writing it back. */
  private adopt(): void {
    const section = this.host.getSnapshot().value
    if (section === undefined || this.allowed.getSnapshot() === section.allowRequests) return
    this.allowed.set(section.allowRequests)
  }
}
