/** Host-backed model-seat placement preference. */

import { createSnapshotStore, type SnapshotStore } from '@aeven/client-store'
import type { SettingsScope } from '@aeven/client-ui-settings/client'
import {
  DEFAULT_MODEL_SEAT_PLACEMENT, MODEL_SEAT_PLACEMENT_FIELD,
  type ModelSeatPlacement, type ModelSelectionSettings,
} from '../model-selection-settings.ts'

/** Live placement preference consumed by the composer model seat and its Settings row. */
export class ModelSeatPlacementPolicy {
  /** Reactive current placement; defaults to the Options menu before Host settings arrive. */
  readonly placement: SnapshotStore<ModelSeatPlacement> = createSnapshotStore(DEFAULT_MODEL_SEAT_PLACEMENT)

  /**
   * @param host - durable model selection settings scope.
   */
  constructor(private readonly host: SettingsScope<ModelSelectionSettings>) {
    host.subscribe(() => { this.adopt() })
    this.adopt()
  }

  /**
   * Publish and persist one explicit user choice.
   * @param placement - the Options menu or the composer control row.
   */
  setPlacement(placement: ModelSeatPlacement): void {
    if (this.placement.getSnapshot() === placement) return
    this.placement.set(placement)
    void this.host.set(MODEL_SEAT_PLACEMENT_FIELD, placement)
  }

  /** Adopt the latest accepted Host section without writing it back. */
  private adopt(): void {
    const section = this.host.getSnapshot().value
    if (section === undefined || this.placement.getSnapshot() === section.placement) return
    this.placement.set(section.placement)
  }
}
